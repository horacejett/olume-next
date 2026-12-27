import { sendTextChunks } from "../sendTextChunks.js";
import { randomUUID } from "node:crypto";

import {
  WSClient,
  type BaseMessage,
  type FileMessage,
  type ImageMessage,
  type MixedMessage,
  type TextMessage,
  type VideoMessage,
  type VoiceMessage,
  type WSClientOptions,
  type WsFrame,
} from "@wecom/aibot-node-sdk";

import { classifyInboundAttachment, UnsupportedInboundMediaError } from "../inboundKind.js";
import { socketClosed, TransportDrain, type DrainableClient } from "../createIM.js";
import { pollWecomAppRegistration, requestWecomAppRegistration } from "./appRegistration.js";
import { BaseIM } from "../BaseIM.js";
import type { ImFinalOutput, TextChannelIM } from "../channelIM.js";
import type { Logger } from "../logger.js";
import { normalizeImPdfReferences } from "../pdfReferences.js";
import type {
  IMAttachment,
  IMHost,
  IMMessageEvent,
  IMStatus,
  IMUnsupportedEntry,
  SendFileResult,
} from "../types.js";
import {
  collectXdtFileLinks,
  collectXdtImageUrls,
  stripXdtFileLinks,
  stripXdtImageLinks,
} from "../xdtRefs.js";
import {
  chunkWecomMarkdown,
  decodeWecomLane,
  encodeWecomGroupLane,
  escapeWecomMarkdown,
} from "./codec.js";
import {
  MAX_MEDIA_BYTES,
  mimeTypeForFilename,
  stageWecomDownload,
  readWecomOutboundFile,
  resolveAllowedWecomOutboundFile,
  safeWecomFilename,
} from "./media.js";

const BOT_ID_SECRET_KEY = "wecom-bot-id";
const BOT_SECRET_SECRET_KEY = "wecom-bot-secret";
const OWNER_USER_ID_SECRET_KEY = "wecom-owner-user-id";
const LIFECYCLE_ANNOUNCEMENT_SECRET_KEY = "wecom-lifecycle-announcement";
const CALLBACK_TTL_MS = 4 * 60_000;
const CALLBACK_QUEUE_CAPACITY = 64;
const STREAM_SAFE_TIMEOUT_MS = 2 * 60_000 + 45_000;
const LONG_TURN_NOTICE = "任务仍在处理，完成后会发送结果。";
const DEDUPE_CAPACITY = 2_048;
const MAX_TERMINAL_ATTACHMENTS = 4;
const SECRET_WRITE_FAILED_REASON = "无法使用系统安全存储保存企业微信机器人凭证";
const NO_ACCOUNT_SCOPE = Symbol("no-account-scope");

type StagedImage = {
  attachment: IMAttachment;
  discard?: () => Promise<void>;
};
type InboundImage = StagedImage | { unsupported: IMUnsupportedEntry };

type MessageHandler = (event: IMMessageEvent) => void;
type StatusHandler = (status: IMStatus) => void;
type TextInterceptor = (event: IMMessageEvent) => boolean;
type WecomFrame = WsFrame<BaseMessage>;

interface PendingFrame {
  current: () => boolean;
  frame: WecomFrame;
  receivedAt: number;
}

interface PendingResponse {
  frame: WecomFrame | null;
  streamId: string;
  passiveStarted: boolean;
  finishTimer?: ReturnType<typeof setTimeout>;
  timeoutFinish?: Promise<boolean>;
}

type WecomRuntimeLease = {
  signal: AbortSignal;
  assertCurrent(): void;
  reserveCredential?(identity: string | null): () => void;
};
export interface WecomIMOptions {
  captureOwnership?(botId: string): WecomRuntimeLease;
  serializeRegistrationCommit?<T>(commit: () => Promise<T>): Promise<T>;
  shouldAnnounceLifecycle?: () => boolean;
  clientFactory?: (options: WSClientOptions) => WSClient;
  now?: () => number;
  /**
   * 凭证在 host.secrets 里的键名前缀。缺省为空 = 设置页那份个人 bot 的历史键名;
   * 伙伴自有连接各给一个前缀, 同一进程里多份实例互不读写对方的凭证。
   */
  secretKeyPrefix?: string;
  /**
   * 是否注册 `wecomBot:*` 设置卡 IPC 并广播状态(缺省 true)。通道名固定, 同进程
   * 第二份实例必须关掉, 由宿主自己的 IPC 按实例分发。
   */
  ipc?: boolean;
  /** 宿主逐群授权，仅限已绑定用户的群聊，默认只接受绑定用户。 */
  admitMember?: (chatId: string) => boolean;
}

export interface WecomConfigState {
  status: IMStatus;
  botId: string | null;
  ownerUserId: string | null;
  saveErrorStatus?: IMStatus;
}

export function createDefaultWecomWSClient(options: WSClientOptions): WSClient {
  return new WSClient(options);
}

function createDrainableClient(factory: (options: WSClientOptions) => WSClient, options: WSClientOptions) {
  type Socket = Parameters<NonNullable<NonNullable<WSClientOptions["wsOptions"]>["finishRequest"]>>[1];
  const sockets = new Set<Socket>();
  let observed = false;
  let stopping = false;
  const client: WSClient & DrainableClient = factory({ ...options, wsOptions: { ...options.wsOptions,
    finishRequest(request, socket) {
      observed = true;
      sockets.add(socket);
      socket.once("close", () => sockets.delete(socket));
      if (stopping) request.destroy();
      else if (options.wsOptions?.finishRequest) options.wsOptions.finishRequest(request, socket);
      else request.end();
    },
  } });
  if (client instanceof WSClient && !client.disconnectAndWait) client.disconnectAndWait = async () => {
    stopping = true;
    const proofs = Array.from(sockets, socketClosed);
    await Promise.all([...proofs, (async () => client.disconnect())()]);
    if (!observed) throw new Error("IM_TRANSPORT_CLOSE_UNCONFIRMED");
  };
  return client;
}

/** 原生图片/视频消息的 MIME: 共用判据认出同类就用它, 否则按消息类型的默认容器。 */
function nativeMediaMime(fileName: string, kind: "image" | "av", fallback: string): string {
  const classified = classifyInboundAttachment(mimeTypeForFilename(fileName), fileName);
  return classified.kind === kind ? classified.mimeType : fallback;
}

export class WecomIM extends BaseIM implements TextChannelIM {
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly inboundFileSendScopes = new WeakMap<IMMessageEvent, () => boolean>();
  private readonly statusHandlers = new Set<StatusHandler>();
  private readonly textInterceptors = new Set<TextInterceptor>();
  private readonly pendingFrames = new Map<string, PendingFrame[]>();
  private readonly pendingResponses = new Map<string, PendingResponse[]>();
  private readonly inboundTails = new Map<string, Promise<void>>();
  private readonly seenMessageIds = new Set<string>();
  private readonly now: () => number;
  private readonly drain = new TransportDrain();
  private cancelStartup?: () => void;
  private client: WSClient | null = null;
  private connectionOwnership?: { botId: string; lease: WecomRuntimeLease };
  private releaseLeaseListener?: () => void;
  private status: IMStatus = { kind: "idle" };
  private botId = "";
  private ownerUserId = "";
  private lifecycleAnnouncement = true;
  private announceNextOnline = false;
  private announcedOnline = false;
  private lastAuthFailureReason = "";
  private generation = 0;
  // SDK 在同一 client 上自动重连，不能沿用断开前的回调与在途归档。
  private authenticatedSession?: symbol;
  private registrationRunId = 0;
  private pendingRegistration?: AbortController;
  private registrationLease?: WecomRuntimeLease;
  private accountToken: unknown = NO_ACCOUNT_SCOPE;

  constructor(
    host: IMHost,
    private readonly options: WecomIMOptions = {},
  ) {
    super("wecom", host);
    this.now = options.now ?? Date.now;
  }

  initStrict() { return this.init(true); }

  async init(strict = false): Promise<void> {
    this.drain.start(strict);
    this.botId = this.host.secrets.read(this.key(BOT_ID_SECRET_KEY))?.trim() ?? "";
    this.ownerUserId =
      this.host.secrets.read(this.key(OWNER_USER_ID_SECRET_KEY))?.trim() ?? "";
    this.lifecycleAnnouncement = this.readLifecycleAnnouncementPref();
    const secret = this.host.secrets.read(this.key(BOT_SECRET_SECRET_KEY))?.trim() ?? "";
    if (!this.botId || !secret) {
      if (strict) await this.drain.waitForPrevious(this.client);
      this.setStatus({ kind: "idle" });
      return;
    }
    await this.drain.track(this.connect(this.botId, secret, { announceOnline: !strict, requireReady: strict }));
  }

  async dispose(strict = false): Promise<void> {
    if (strict) return this.drain.finish(() => {
      this.cancelRegistrationInternal();
      this.stopTransport();
    });
    this.cancelRegistrationInternal();
    if (this.announcedOnline) await this.maybeAnnounceOffline();
    this.stopTransport();
  }

  private stopTransport() {
    this.generation += 1;
    this.announcedOnline = false;
    this.announceNextOnline = false;
    this.closeConnection();
    this.setStatus({ kind: "idle" });
  }

  /** 本实例的 secret 键名(见 WecomIMOptions.secretKeyPrefix)。 */
  private key(base: string): string {
    return `${this.options.secretKeyPrefix ?? ""}${base}`;
  }

  private readLifecycleAnnouncementPref(): boolean {
    const raw = this.host.secrets.read(this.key(LIFECYCLE_ANNOUNCEMENT_SECRET_KEY))?.trim();
    if (raw === "0" || raw === "false") return false;
    return true;
  }

  getConfigState(saveErrorStatus?: IMStatus): WecomConfigState {
    return {
      status: this.status,
      botId: this.botId || null,
      ownerUserId: this.ownerUserId || null,
      ...(saveErrorStatus ? { saveErrorStatus } : {}),
    };
  }

  /** TOFU 认定的用户(首个私聊发言人); 还没人私聊过时为空串。 */
  getOwnerUserId(): string {
    return this.ownerUserId;
  }

  getInboundFileSendScope(event: IMMessageEvent): (() => boolean) | undefined {
    return this.inboundFileSendScopes.get(event);
  }

  /**
   * 直接认定用户(不等首个私聊): 宿主把设置页那份个人 bot 移给伙伴时带上原用户,
   * 避免 TOFU 在迁移后换人。写不进安全存储时返回 false, 内存态不变。
   */
  presetOwnerUserId(ownerUserId: string): boolean {
    const next = ownerUserId.trim();
    if (!next) return false;
    if (!this.host.secrets.write(this.key(OWNER_USER_ID_SECRET_KEY), next)) return false;
    this.ownerUserId = next;
    return true;
  }

  /**
   * 保存凭证并建连(设置卡与伙伴连接共用)。凭证写不进安全存储时回滚并返回
   * saveErrorStatus; 建连是异步的, 返回时 status 通常还是 connecting, 调用方按
   * onStatusChange 等终态。
   */
  async setConfig(payload: unknown, registrationLease?: WecomRuntimeLease): Promise<WecomConfigState> {
    this.drain.assertActive();
    const record = isRecord(payload) ? payload : {};
    const botId = typeof record.botId === "string" ? record.botId.trim() : "";
    const secret = typeof record.secret === "string" ? record.secret.trim() : "";
    if (!botId || !secret) {
      const failed: IMStatus = {
        kind: "error",
        reason: "Bot ID 和 Secret 不能为空",
      };
      this.setStatus(failed);
      return this.getConfigState(failed);
    }
    if (!this.host.secrets.isAvailable()) {
      const failed: IMStatus = {
        kind: "error",
        reason: SECRET_WRITE_FAILED_REASON,
      };
      this.setStatus(failed);
      return this.getConfigState(failed);
    }

    registrationLease?.assertCurrent();
    const lease = this.options.captureOwnership?.(botId);
    lease?.assertCurrent();
    const previousBotId = this.host.secrets.read(this.key(BOT_ID_SECRET_KEY));
    const previousSecret = this.host.secrets.read(this.key(BOT_SECRET_SECRET_KEY));
    const previousLease = this.client && this.connectionOwnership?.botId === previousBotId?.trim()
      ? this.connectionOwnership?.lease : undefined;
    const accountScope = this.host.accountScope;
    const accountToken = accountScope?.capture();
    const isSameAccount = () => !accountScope || (accountToken !== null && accountScope.isCurrent(accountToken));
    const attemptGeneration = this.generation + 1;
    const canRollback = () => isSameAccount() && (!lease || this.generation === attemptGeneration);
    const assertSaveCurrent = () => {
      registrationLease?.assertCurrent();
      lease?.assertCurrent();
      if (lease && !canRollback()) throw new Error("WECOM_CONNECTION_REPLACED");
    };
    const restoreConnection = async () => {
      if (!lease || this.generation !== attemptGeneration) return;
      this.closeConnection();
      try {
        if (isSameAccount() && previousLease && previousBotId?.trim() && previousSecret?.trim()) {
          await this.connect(previousBotId.trim(), previousSecret.trim(), { announceOnline: false }, previousLease);
          return;
        }
      } catch (error) {
        this.log.warn("previous WeCom connection could not be restored", safeError(error));
      }
      this.setStatus({ kind: "idle" });
    };
    const botChanged = Boolean(
      previousBotId?.trim() && previousBotId.trim() !== botId,
    );
    const botIdKey = this.key(BOT_ID_SECRET_KEY);
    const botSecretKey = this.key(BOT_SECRET_SECRET_KEY);
    let writingCredentials = false;
    let writingSecret = false;
    let saved = false;
    try {
      if (lease) {
        const opened = await this.drain.track(this.openForSave(botId, secret, lease, registrationLease?.signal));
        assertSaveCurrent();
        if (this.client !== opened) throw new Error("WECOM_CONNECTION_REPLACED");
      }
      writingCredentials = true;
      const wroteBotId = this.host.secrets.write(botIdKey, botId);
      assertSaveCurrent();
      if (wroteBotId) {
        writingSecret = true;
        const wroteSecret = this.host.secrets.write(botSecretKey, secret);
        assertSaveCurrent();
        saved = wroteSecret;
      }
    } finally {
      if (!saved) {
        try {
          if (writingCredentials && canRollback()) this.restoreSecret(botIdKey, botId, previousBotId);
          if (writingSecret && canRollback()) this.restoreSecret(botSecretKey, secret, previousSecret);
        } finally {
          await restoreConnection();
        }
      }
    }
    if (!saved) {
      const failed: IMStatus = {
        kind: "error",
        reason: SECRET_WRITE_FAILED_REASON,
      };
      if (!this.client || !lease) this.setStatus(failed);
      return this.getConfigState(failed);
    }
    if (botChanged) {
      this.host.secrets.remove(this.key(OWNER_USER_ID_SECRET_KEY));
      this.ownerUserId = "";
    }
    this.botId = botId;
    if (!lease) await this.connect(botId, secret, { announceOnline: false });
    return this.getConfigState();
  }

  async clearCredentials(): Promise<WecomConfigState> {
    const lease = this.options.captureOwnership?.(this.botId);
    lease?.assertCurrent();
    this.cancelRegistrationInternal();
    this.generation += 1;
    this.announcedOnline = false;
    this.announceNextOnline = false;
    this.closeConnection();
    const confirmClosed = lease?.reserveCredential?.(null);
    if (confirmClosed) {
      const generation = this.generation;
      await this.drain.waitForPrevious();
      if (generation !== this.generation || !this.accountCurrent()) throw new Error("WECOM_CONNECTION_REPLACED");
      this.drain.start(true);
      confirmClosed();
    }
    lease?.assertCurrent();
    this.host.secrets.remove(this.key(BOT_ID_SECRET_KEY));
    lease?.assertCurrent();
    this.host.secrets.remove(this.key(BOT_SECRET_SECRET_KEY));
    lease?.assertCurrent();
    this.host.secrets.remove(this.key(OWNER_USER_ID_SECRET_KEY));
    this.botId = "";
    this.ownerUserId = "";
    this.setStatus({ kind: "idle" });
    return this.getConfigState();
  }

  registerIpc(): void {
    // 伙伴自有连接不注册设置卡 IPC: 通道名固定, 第二份实例会重复注册;
    // 它们由宿主的伙伴连接 IPC 按连接 id 分发到实例方法。
    if (this.options.ipc === false) return;
    const runAccountScoped = <T>(operation: () => Promise<T>): Promise<T> => {
      const accountScope = this.host.accountScope;
      if (!accountScope) return operation();
      const token = accountScope.capture();
      if (token === null) {
        return Promise.reject(
          new Error("[IM_NOT_READY] IM account is not active"),
        );
      }
      return accountScope.run(token, operation);
    };

    this.host.ipc.handle("wecomBot:get-status", () => this.getConfigState());
    this.host.ipc.handle("wecomBot:set-config", (payload) =>
      runAccountScoped(() => this.setConfig(payload)),
    );
    this.host.ipc.handle("wecomBot:reconnect", () =>
      runAccountScoped(async () => {
        const botId = this.host.secrets.read(this.key(BOT_ID_SECRET_KEY))?.trim() ?? "";
        const secret =
          this.host.secrets.read(this.key(BOT_SECRET_SECRET_KEY))?.trim() ?? "";
        if (botId && secret) await this.connect(botId, secret, { announceOnline: false });
        return this.getConfigState();
      }),
    );
    this.host.ipc.handle("wecomBot:disconnect", () =>
      runAccountScoped(() => this.clearCredentials()),
    );
    // 仅启用宿主已接入的登记通道，未接入时保持现有设置页的 IPC 集合。
    if (!this.host.httpGetJson) return;
    this.host.ipc.handle("wecomBot:registration-begin", () =>
      this.drain.track(this.beginAppRegistration()),
    );
    this.host.ipc.handle("wecomBot:registration-cancel", (payload) => {
      const record = isRecord(payload) ? payload : {};
      const requestedRunId =
        typeof record.runId === "number" ? record.runId : undefined;
      this.cancelAppRegistration(requestedRunId);
      return { ok: true };
    });
  }

  private cancelRegistrationInternal(): void {
    this.registrationRunId += 1;
    this.pendingRegistration?.abort();
    this.pendingRegistration = undefined;
  }

  private cancelAppRegistration(requestedRunId?: number): void {
    if (!this.leaseCurrent(this.registrationLease)) return;
    const currentRunId = this.registrationRunId;
    if (requestedRunId !== undefined && requestedRunId !== currentRunId) return;
    this.cancelRegistrationInternal();
    if (this.options.ipc !== false) {
      this.host.ipc.broadcast("wecomBot:registration-status", {
        status: "cancelled",
        runId: currentRunId,
      });
    }
  }

  private async beginAppRegistration(): Promise<{
    ok: boolean;
    scode?: string;
    verificationUrl?: string;
    qrPageUrl?: string;
    expiresIn?: number;
    runId?: number;
    error?: string;
  }> {
    this.drain.assertActive();
    const lease = this.options.captureOwnership?.(this.botId);
    lease?.assertCurrent();
    this.cancelRegistrationInternal();
    const runId = this.registrationRunId;
    const pending = new AbortController();
    this.pendingRegistration = pending;
    this.registrationLease = lease;
    const accountScope = this.host.accountScope;
    const token = accountScope ? accountScope.capture() : NO_ACCOUNT_SCOPE;
    const isScopeCurrent = () =>
      (!accountScope || (token !== null && accountScope.isCurrent(token))) && this.leaseCurrent(lease);
    if (!isScopeCurrent()) {
      return { ok: false, error: "[IM_NOT_READY] IM account is not active" };
    }

    const httpGetJson = this.host.httpGetJson;
    if (!httpGetJson) return { ok: false, error: "WECOM_REGISTRATION_UNAVAILABLE" };
    try {
      const begin = await requestWecomAppRegistration(httpGetJson);
      if (runId !== this.registrationRunId || !isScopeCurrent()) {
        return { ok: false, error: "CANCELLED" };
      }
      void this.drain.track(this.pollRegistrationInBackground(
        runId,
        begin.scode,
        begin.interval,
        begin.expiresIn,
        token,
        pending,
        lease,
      ));
      return {
        ok: true,
        scode: begin.scode,
        verificationUrl: begin.verificationUrl,
        qrPageUrl: begin.qrPageUrl,
        expiresIn: begin.expiresIn,
        runId,
      };
    } catch (error) {
      const message = sanitizeReason(
        error instanceof Error ? error.message : String(error),
      );
      this.log.warn("wecom registration begin failed", safeError(error));
      return { ok: false, error: message };
    }
  }

  private async pollRegistrationInBackground(
    runId: number,
    scode: string,
    intervalSeconds: number,
    expiresInSeconds: number,
    accountToken: unknown,
    pending: AbortController,
    lease?: WecomRuntimeLease,
  ): Promise<void> {
    const accountScope = this.host.accountScope;
    const isCurrent = () =>
      runId === this.registrationRunId && this.leaseCurrent(lease) &&
      (!accountScope ||
        (accountToken !== NO_ACCOUNT_SCOPE &&
          accountToken !== null &&
          accountScope.isCurrent(accountToken)));
    const broadcast = (payload: Record<string, unknown>) => {
      if (this.options.ipc !== false) {
        this.host.ipc.broadcast("wecomBot:registration-status", {
          ...payload,
          runId,
        });
      }
    };
    const httpGetJson = this.host.httpGetJson;
    if (!httpGetJson) return;
    const deadline = this.now() + expiresInSeconds * 1_000;
    const intervalMs = Math.max(intervalSeconds, 1) * 1_000;
    const pollSignal = lease ? AbortSignal.any([pending.signal, lease.signal]) : pending.signal;

    while (this.now() < deadline && isCurrent()) {
      await delay(intervalMs, pollSignal);
      if (!isCurrent()) return;

      let poll;
      try {
        poll = await pollWecomAppRegistration(httpGetJson, scode);
      } catch (error) {
        if (!isCurrent()) return;
        broadcast({
          status: "error",
          error: sanitizeReason(
            error instanceof Error ? error.message : String(error),
          ),
        });
        return;
      }
      if (!isCurrent()) return;

      if (poll.status === "pending") {
        broadcast({ status: "pending" });
        continue;
      }
      if (poll.status === "scanned") {
        broadcast({ status: "scanned" });
        continue;
      }
      if (poll.status === "success") {
        try {
          const registration = {
            signal: pollSignal,
            assertCurrent() {
              if (!isCurrent()) throw new Error("WECOM_REGISTRATION_CANCELLED");
            },
          };
          const apply = () =>
            this.setConfig({
              botId: poll.result.botId,
              secret: poll.result.secret,
            }, registration);
          const commit = () => {
            if (!isCurrent()) throw new Error("WECOM_REGISTRATION_CANCELLED");
            return accountScope ? accountScope.run(accountToken, apply) : apply();
          };
          const serialize = this.options.serializeRegistrationCommit;
          const state = serialize ? await serialize(commit) : await commit();
          if (!isCurrent()) return;
          if (state.saveErrorStatus?.kind === "error") {
            broadcast({
              status: "error",
              error: state.saveErrorStatus.reason,
            });
            return;
          }
          broadcast({ status: "success" });
        } catch (error) {
          if (!isCurrent()) return;
          broadcast({
            status: "error",
            error: sanitizeReason(
              error instanceof Error ? error.message : String(error),
            ),
          });
        }
        return;
      }
      if (poll.status === "expired") {
        broadcast({ status: "expired", error: poll.message });
        return;
      }
      broadcast({ status: "error", error: poll.message });
      return;
    }

    if (isCurrent()) {
      broadcast({ status: "expired" });
    }
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onTextMessageIntercept(handler: TextInterceptor): () => void {
    this.textInterceptors.add(handler);
    return () => this.textInterceptors.delete(handler);
  }

  getStatus(): IMStatus {
    return this.status;
  }

  async sendText(
    userId: string,
    text: string,
    opts?: NonNullable<Parameters<TextChannelIM["sendText"]>[2]> & { assertCurrent?: () => void },
  ): Promise<{ messageId: string }> {
    const chunks = chunkWecomMarkdown(escapeWecomMarkdown(text));
    return this.sendChunks(userId, chunks, opts?.assertCurrent ? "none" : "newest", opts?.assertCurrent);
  }

  async sendMarkdownText(
    userId: string,
    markdown: string,
    opts?: Parameters<WecomIM["sendText"]>[2],
  ): Promise<{ messageId: string }> {
    return this.sendChunks(userId, chunkWecomMarkdown(markdown), opts?.assertCurrent ? "none" : "newest", opts?.assertCurrent);
  }

  async sendFile(
    userId: string,
    absPath: string,
    displayName?: string,
    opts?: {
      threadTs?: string;
      usePendingFrame?: boolean;
      canSend?: () => boolean;
      deliveryCurrent?: () => boolean;
      pdf?: { roots: readonly string[]; canonicalPath: string };
    },
  ): Promise<SendFileResult> {
    let uploaded = false;
    try {
      const client = this.requireConnectedClient();
      const generation = this.generation;
      const assertCanSend = () => {
        if (opts?.deliveryCurrent?.() === false) throw new Error("WECOM_NOT_CONNECTED");
        if (!client.isConnected || !this.isCurrent(client, generation) || opts?.canSend?.() === false)
          throw new Error("WECOM_FILE_SCOPE_EXPIRED");
      };
      assertCanSend();
      const lane = decodeWecomLane(userId);
      const local = await readWecomOutboundFile(absPath, displayName, opts?.pdf);
      assertCanSend();
      const result = await client.uploadMedia(local.buffer, {
        type: local.mediaType,
        filename: local.filename,
      });
      uploaded = true;
      assertCanSend();
      const frame =
        opts?.usePendingFrame === false ? null : this.claimNewestFrame(userId);
      if (frame) {
        try {
          await client.replyMedia(frame, local.mediaType, result.media_id);
          return { ok: true, messageId: randomUUID() };
        } catch (error) {
          this.log.warn(
            "passive media reply failed; using active send",
            safeError(error),
          );
        }
      }
      assertCanSend();
      await client.sendMediaMessage(
        lane.targetId,
        local.mediaType,
        result.media_id,
      );
      return { ok: true, messageId: randomUUID() };
    } catch (error) {
      const code = errorCode(error) || (error instanceof Error ? error.message : "");
      if (code === "ENOENT" || code === "WECOM_FILE_NOT_FOUND") {
        return { ok: false, reason: "NOT_FOUND" };
      }
      if (code === "WECOM_FILE_SCOPE_EXPIRED") return { ok: false, reason: "SCOPE_EXPIRED" };
      if (code === "WECOM_FILE_INVALID_PDF") return { ok: false, reason: "INVALID_PDF" };
      if (code === "WECOM_FILE_EMPTY") return { ok: false, reason: "EMPTY" };
      if (code === "WECOM_FILE_TOO_LARGE")
        return { ok: false, reason: "TOO_LARGE" };
      if (error instanceof Error && error.message === "WECOM_NOT_CONNECTED") {
        return { ok: false, reason: "SEND_FAIL" };
      }
      this.log.warn("failed to send media", safeError(error));
      return { ok: false, reason: uploaded ? "SEND_FAIL" : "UPLOAD_FAIL" };
    }
  }

  /**
   * Preserve the callback reply window before the Agent starts. The final
   * response reuses this stream id. Longer turns close the placeholder before
   * the stream can expire, then deliver the result as an active message.
   */
  async beginReply(userId: string): Promise<void> {
    const client = this.requireConnectedClient();
    const generation = this.generation;
    const startedAt = this.now();
    const response: PendingResponse = {
      frame: this.claimOldestFrame(userId),
      streamId: randomUUID(),
      passiveStarted: false,
    };
    this.enqueueResponse(userId, response);
    if (!response.frame) return;
    try {
      await client.replyStream(response.frame, response.streamId, " ", false);
      response.passiveStarted = true;
      if (this.isCurrent(client, generation) && this.pendingResponses.get(userId)?.includes(response)) {
        response.finishTimer = setTimeout(() => {
          response.timeoutFinish = this.finishPassiveStream(client, generation, response, LONG_TURN_NOTICE);
        }, Math.max(0, STREAM_SAFE_TIMEOUT_MS - (this.now() - startedAt)));
        response.finishTimer.unref();
      }
    } catch (error) {
      this.log.warn(
        "failed to start passive stream; final reply will use active send",
        safeError(error),
      );
    }
  }

  async commitFinal(output: ImFinalOutput): Promise<void> {
    if (output.isConnectionCurrent?.() === false) return;
    const text = normalizeImPdfReferences(output.text, output.allowedFileRoots?.[0]);
    const fileLinks = collectXdtFileLinks(text);
    const imageUrls = collectXdtImageUrls(text);
    const attachments: Array<{ absPath: string; displayName?: string }> = [];
    const seenPaths = new Set(output.handledFilePaths);
    const addAttachment = (absPath: string, displayName?: string) => {
      if (seenPaths.has(absPath)) return;
      seenPaths.add(absPath);
      attachments.push({
        absPath,
        ...(displayName ? { displayName } : {}),
      });
    };
    let rejectedFileCount = 0;
    let unresolvedImageCount = 0;
    for (const link of fileLinks) {
      if (seenPaths.has(link.absPath)) continue;
      const resolved = await resolveAllowedWecomOutboundFile(
        link.absPath,
        output.allowedFileRoots ?? [],
      );
      if (!resolved) {
        rejectedFileCount += 1;
        this.log.warn("skipped terminal file attachment outside allowed roots");
        continue;
      }
      addAttachment(resolved, link.alt || undefined);
    }
    for (const url of imageUrls) {
      const absPath = this.host.media?.resolveMediaUrl(url) ?? null;
      if (absPath) {
        addAttachment(absPath);
      } else {
        unresolvedImageCount += 1;
        this.log.warn("failed to resolve terminal managed image", { url });
      }
    }
    for (const absPath of output.mediaAbsPaths ?? []) addAttachment(absPath);

    const remainingAttachmentSlots = Math.max(0, MAX_TERMINAL_ATTACHMENTS - (output.handledFilePaths?.length ?? 0));
    const omittedAttachmentCount = Math.max(0, attachments.length - remainingAttachmentSlots);
    const attachmentNotice = omittedAttachmentCount
      ? `⚠️ 另有 ${omittedAttachmentCount} 个附件未发送（企业微信单次最多发送 ${MAX_TERMINAL_ATTACHMENTS} 个）。`
      : "";
    const rejectedFileNotice = rejectedFileCount
      ? `⚠️ 有 ${rejectedFileCount} 个文件附件未发送（不在当前工作目录内或无法验证）。`
      : "";
    const unresolvedImageNotice = unresolvedImageCount
      ? `⚠️ 有 ${unresolvedImageCount} 张图片未发送（图片已不存在或无法读取）。`
      : "";
    const visibleText = [
      stripXdtFileLinks(stripXdtImageLinks(text)).trim(),
      attachmentNotice,
      rejectedFileNotice,
      unresolvedImageNotice,
    ]
      .filter(Boolean)
      .join("\n\n");
    const chunks = chunkWecomMarkdown(
      visibleText || (attachments.length > 0 ? "📎 附件如下" : ""),
    );
    if (output.isConnectionCurrent?.() === false) return;
    await this.sendFinalChunks(output.userId, chunks, output.isConnectionCurrent);
    let failedAttachmentCount = 0;
    for (const attachment of attachments.slice(0, remainingAttachmentSlots)) {
      const result = await this.sendFile(
        output.userId,
        attachment.absPath,
        attachment.displayName,
        { usePendingFrame: false, canSend: output.isConnectionCurrent },
      );
      if (!result.ok) {
        failedAttachmentCount += 1;
        this.log.warn("failed to send terminal attachment", {
          reason: result.reason,
        });
      }
    }
    if (failedAttachmentCount > 0 && output.isConnectionCurrent?.() !== false) {
      try {
        await this.sendChunks(
          output.userId,
          chunkWecomMarkdown(
            `⚠️ 有 ${failedAttachmentCount} 个附件发送失败，请稍后重试。`,
          ),
          "none",
        );
      } catch (error) {
        this.log.warn(
          "failed to report terminal attachment delivery failure",
          safeError(error),
        );
      }
    }
  }

  private openForSave(botId: string, secret: string, lease: WecomRuntimeLease, cancellation?: AbortSignal): Promise<WSClient> {
    const signal = cancellation ? AbortSignal.any([lease.signal, cancellation]) : lease.signal;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      let client: WSClient | undefined;
      const finish = (error?: Error) => {
        clearTimeout(timeout);
        if (this.cancelStartup === revoked) this.cancelStartup = undefined;
        signal.removeEventListener("abort", revoked);
        client?.off("connected", connected);
        client?.off("error", failed);
        if (error || !client) reject(error ?? new Error("WECOM_CONNECTION_REPLACED"));
        else resolve(client);
      };
      const connected = () => finish();
      const failed = () => finish(new Error("WECOM_CONNECTION_FAILED"));
      const revoked = () => finish(new Error("WECOM_OWNERSHIP_CHANGED"));
      const timeout = setTimeout(failed, 15_000);
      timeout.unref();
      signal.addEventListener("abort", revoked, { once: true });
      try {
        void this.connect(botId, secret, { announceOnline: false }, lease, candidate => {
          client = candidate;
          this.cancelStartup = revoked;
          candidate.once("connected", connected);
          candidate.once("error", failed);
        }).catch(failed);
      } catch { failed(); }
    });
  }

  private closeConnection(): void {
    this.cancelStartup?.();
    this.cancelStartup = undefined;
    this.releaseLeaseListener?.();
    this.releaseLeaseListener = undefined;
    this.connectionOwnership = undefined;
    const client = this.client;
    this.client = null;
    this.authenticatedSession = undefined;
    if (client) this.drain.retire(client);
    this.pendingFrames.clear();
    this.clearPendingResponses();
    this.inboundTails.clear();
    this.seenMessageIds.clear();
  }

  private async connect(
    botId: string,
    secret: string,
    opts?: { announceOnline?: boolean; requireReady?: boolean },
    lease = this.options.captureOwnership?.(botId),
    beforeConnect?: (client: WSClient) => void,
  ): Promise<void> {
    this.drain.assertActive();
    lease?.assertCurrent();
    const confirmClosed = lease?.reserveCredential?.(botId);
    const generation = (this.generation += 1);
    this.accountToken = this.host.accountScope
      ? this.host.accountScope.capture()
      : NO_ACCOUNT_SCOPE;
    this.closeConnection();
    if (this.drain.strict || confirmClosed) {
      await this.drain.waitForPrevious();
      this.drain.assertActive();
      if (this.generation !== generation || !this.accountCurrent()) throw new Error("WECOM_CONNECTION_REPLACED");
      lease?.assertCurrent();
      confirmClosed?.();
    }
    this.lastAuthFailureReason = "";
    this.announceNextOnline = opts?.announceOnline === true;
    this.announcedOnline = false;
    this.setStatus({ kind: "connecting" });

    const clientFactory = this.options.clientFactory ?? createDefaultWecomWSClient;
    const client = createDrainableClient(clientFactory, {
      botId,
      secret,
      ...(lease ? { wsOptions: { finishRequest(request: import("node:http").ClientRequest) {
        try { lease.assertCurrent(); } catch { request.destroy(); return; }
        request.end();
      } } } : {}),
      maxReconnectAttempts: -1,
      maxAuthFailureAttempts: 3,
      logger: createSdkLogger(this.log, botId, secret),
    });
    this.client = client;
    this.connectionOwnership = lease ? { botId, lease } : undefined;
    const closeRevoked = () => {
      if (this.client !== client) return;
      this.closeConnection();
      this.setStatus({ kind: "idle" });
    };
    lease?.signal.addEventListener("abort", closeRevoked, { once: true });
    this.releaseLeaseListener = () => lease?.signal.removeEventListener("abort", closeRevoked);
    let serverConflict = false;
    const ready = opts?.requireReady ? Promise.withResolvers<void>() : undefined;
    const readyTimeout = ready && setTimeout(() => ready.reject(new Error("WECOM_CONNECTION_FAILED")), 15_000);
    readyTimeout?.unref();
    if (ready) this.cancelStartup = () => ready.reject(new Error("WECOM_CONNECTION_REPLACED"));

    client.on("connected", () => {
      if (client.isConnected && (this.client !== client || this.generation !== generation)) {
        this.drain.retire(client);
        if (client.isConnected) client.disconnect();
      }
    });
    client.on("authenticated", () => {
      if (!this.isCurrent(client, generation)) return;
      serverConflict = false;
      this.authenticatedSession = Symbol();
      this.lastAuthFailureReason = "";
      ready?.resolve();
      this.setStatus({ kind: "connected", appId: botId });
      if (this.announceNextOnline && !this.announcedOnline) {
        this.announceNextOnline = false;
        void this.drain.track(this.maybeAnnounceOnline(client, generation));
      }
    });
    client.on("reconnecting", () => {
      if (!this.isCurrent(client, generation)) return;
      this.authenticatedSession = undefined;
      this.setStatus({ kind: "connecting" });
    });
    client.on("disconnected", (reason) => {
      if (!this.isCurrent(client, generation)) return;
      this.authenticatedSession = undefined;
      ready?.reject(new Error("WECOM_CONNECTION_FAILED"));
      this.log.warn("connection disconnected", sanitizeReason(reason));
      if (serverConflict) return;
      this.setStatus({ kind: "connecting" });
    });
    client.on("error", (error) => {
      if (!this.isCurrent(client, generation)) return;
      ready?.reject(new Error("WECOM_CONNECTION_FAILED"));
      this.log.warn("connection error", safeError(error));
      const code = errorCode(error);
      if (/^Authentication failed:/iu.test(error.message)) {
        this.lastAuthFailureReason = formatAuthFailureReason(error.message);
      }
      this.setStatus({
        kind: "error",
        reason:
          code === "WS_AUTH_FAILURE_EXHAUSTED"
            ? this.lastAuthFailureReason || "企业微信鉴权失败，请检查 Bot ID、Secret 和长连接模式"
            : this.lastAuthFailureReason || sanitizeReason(error.message),
      });
    });
    client.on("event.disconnected_event", () => {
      if (!this.isCurrent(client, generation)) return;
      this.authenticatedSession = undefined;
      serverConflict = true;
      this.setStatus({ kind: "conflict", appId: botId });
    });
    client.on("message.text", (frame) =>
      this.isCurrent(client, generation) && this.queueInbound(frame, () =>
        this.processText(frame, client, generation),
      ),
    );
    client.on("message.image", (frame) =>
      this.isCurrent(client, generation) && this.queueInbound(frame, () =>
        this.processImage(frame, client, generation),
      ),
    );
    client.on("message.mixed", (frame) =>
      this.isCurrent(client, generation) && this.queueInbound(frame, () =>
        this.processMixed(frame, client, generation),
      ),
    );
    client.on("message.voice", (frame) =>
      this.isCurrent(client, generation) && this.queueInbound(frame, () =>
        this.processVoice(frame, client, generation),
      ),
    );
    client.on("message.file", (frame) =>
      this.isCurrent(client, generation) && this.queueInbound(frame, () =>
        this.processFile(frame, client, generation),
      ),
    );
    client.on("message.video", (frame) =>
      this.isCurrent(client, generation) && this.queueInbound(frame, () =>
        this.processVideo(frame, client, generation),
      ),
    );
    try {
      beforeConnect?.(client);
      lease?.assertCurrent();
      client.connect();
      if (ready) await ready.promise;
      if (ready && !this.isCurrent(client, generation)) throw new Error("WECOM_CONNECTION_REPLACED");
    } catch (error) {
      if (ready) void ready.promise.catch(() => {});
      if (this.client === client && this.generation === generation) {
        if (this.isCurrent(client, generation)) {
          this.closeConnection();
          const reason = sanitizeReason(
            error instanceof Error ? error.message : String(error),
          );
          this.log.warn("connection start failed", safeError(error));
          this.setStatus({ kind: "error", reason });
        } else {
          closeRevoked();
        }
      }
      if (beforeConnect || ready) throw error;
    } finally {
      clearTimeout(readyTimeout);
      if (this.generation === generation && ready) this.cancelStartup = undefined;
    }
  }

  private async maybeAnnounceOnline(
    client: WSClient,
    generation: number,
  ): Promise<void> {
    if (
      !this.lifecycleAnnouncement ||
      !this.ownerUserId ||
      this.options.shouldAnnounceLifecycle?.() !== true ||
      !this.isCurrent(client, generation)
    ) {
      return;
    }
    this.announcedOnline = true;
    try {
      await client.sendMessage(this.ownerUserId, {
        msgtype: "markdown",
        markdown: {
          content: "🟢 OLUME 企业微信机器人已上线，发消息即可开始对话。",
        },
      });
    } catch (error) {
      this.log.warn("failed to send online lifecycle notice", safeError(error));
    }
  }

  private async maybeAnnounceOffline(): Promise<void> {
    if (
      !this.announcedOnline ||
      !this.lifecycleAnnouncement ||
      !this.ownerUserId ||
      this.options.shouldAnnounceLifecycle?.() !== true ||
      !this.client ||
      !this.client.isConnected ||
      !this.isCurrent(this.client, this.generation)
    ) {
      return;
    }
    try {
      await Promise.race([
        this.client.sendMessage(this.ownerUserId, {
          msgtype: "markdown",
          markdown: {
            content: "⚪ OLUME 企业微信机器人已下线。",
          },
        }),
        delay(1_500),
      ]);
    } catch (error) {
      this.log.warn("failed to send offline lifecycle notice", safeError(error));
    }
  }

  private async processText(
    frame: WsFrame<TextMessage>,
    client: WSClient,
    generation: number,
  ): Promise<void> {
    await this.emitInbound(frame, client, generation, async () => ({
      text: frame.body?.text.content ?? "",
      attachments: [],
      unsupported: [],
    }));
  }

  private async processImage(
    frame: WsFrame<ImageMessage>,
    client: WSClient,
    generation: number,
  ): Promise<void> {
    await this.emitInbound(frame, client, generation, async (current) => {
      const image = frame.body?.image;
      if (!image) return unsupportedPayload("image", "图片内容缺失");
      const staged = await this.downloadImage(
        client,
        current,
        frame.body!.msgid,
        0,
        image,
      );
      return "attachment" in staged
        ? {
            text: "",
            attachments: [staged.attachment],
            unsupported: [],
            discard: staged.discard,
          }
        : { text: "", attachments: [], unsupported: [staged.unsupported] };
    });
  }

  private async processMixed(
    frame: WsFrame<MixedMessage>,
    client: WSClient,
    generation: number,
  ): Promise<void> {
    await this.emitInbound(frame, client, generation, async (current) => {
      const text: string[] = [];
      const attachments: IMAttachment[] = [];
      const unsupported: IMUnsupportedEntry[] = [];
      const discards: Array<() => Promise<void>> = [];
      for (const [index, item] of (
        frame.body?.mixed?.msg_item ?? []
      ).entries()) {
        if (!current()) break;
        if (item.msgtype === "text") {
          if (item.text?.content) text.push(item.text.content);
          continue;
        }
        if (item.msgtype === "image" && item.image) {
          const staged = await this.downloadImage(
            client,
            current,
            frame.body!.msgid,
            index,
            item.image,
          );
          if ("attachment" in staged) {
            attachments.push(staged.attachment);
            if (staged.discard) discards.push(staged.discard);
          } else {
            unsupported.push(staged.unsupported);
          }
        }
      }
      return {
        text: text.join("\n"),
        attachments,
        unsupported,
        discard: combineDiscards(discards),
      };
    });
  }

  private async processVoice(
    frame: WsFrame<VoiceMessage>,
    client: WSClient,
    generation: number,
  ): Promise<void> {
    await this.emitInbound(frame, client, generation, async () => ({
      text: frame.body?.voice.content ?? "",
      attachments: [],
      unsupported: frame.body?.voice.content
        ? []
        : [{ type: "voice:empty", label: "语音未能识别为文字" }],
    }));
  }

  private async processFile(
    frame: WsFrame<FileMessage>,
    client: WSClient,
    generation: number,
  ): Promise<void> {
    await this.emitInbound(frame, client, generation, async (current) => {
      const file = frame.body?.file;
      if (!file) return unsupportedPayload("file", "文件内容缺失");
      // 文件名要下载后才知道, 三类去处都不可用时才免下载。
      if (!this.host.files && !this.host.media) {
        return unsupportedPayload("file:unsupported", "文件暂不支持");
      }
      try {
        const downloaded = await client.downloadFile(file.url, file.aeskey);
        if (!current()) {
          return unsupportedPayload("file:stale", "文件下载已取消");
        }
        // 去处只由共用判据决定: 以文件消息发来的图片/音视频同样只进媒体总仓, 总仓
        // 不可用或拒收格式时标不支持, 不回落文件暂存(媒体统一由 cindy-media 记账与回收)。
        const declaredName = safeWecomFilename(downloaded.filename);
        // 企微有时将原图作为文件发送，不带 Content-Disposition 或文件扩展名。
        const imageMime = this.host.media?.sniffImageMime?.(downloaded.buffer);
        const classified = classifyInboundAttachment(imageMime ?? mimeTypeForFilename(declaredName), declaredName);
        const originalName = imageMime
          ? safeWecomFilename(downloaded.filename, extensionForMime(imageMime))
          : declaredName;
        if (classified.kind !== "file") {
          // 与文件暂存同一入站上限(stageWecomDownload 的 MAX_MEDIA_BYTES), 媒体分支不得绕过。
          if (downloaded.buffer.length > MAX_MEDIA_BYTES) {
            return unsupportedPayload("file:oversize", `文件超过大小上限：${originalName}`);
          }
          const media = this.host.media;
          const store =
            classified.kind === "image"
              ? media && ((params: Parameters<typeof media.cacheImage>[0]) => media.cacheImage({ ...params, staging: true }))
              : media?.cacheMedia?.bind(media);
          if (!store) {
            return unsupportedPayload("file:unsupported-media", `媒体文件暂不支持：${originalName}`);
          }
          let stored: { absPath: string; url: string; mimeType?: string; discard?: () => Promise<void> };
          try {
            stored = await store({
              integration: "wecom",
              token: `${frame.body!.msgid}:file`,
              buffer: downloaded.buffer,
              mimeType: classified.mimeType,
            });
          } catch (error) {
            if (error instanceof UnsupportedInboundMediaError) {
              return unsupportedPayload("file:unsupported-media", `媒体格式暂不支持：${originalName}`);
            }
            this.log.warn("failed to cache inbound media file", { code: errorCode(error), kind: classified.kind });
            return unsupportedPayload("file:cache-failed", "无法保存媒体文件");
          }
          if (!current()) {
            await this.discardStagedMedia(stored.discard);
            return unsupportedPayload("file:stale", "文件下载已取消");
          }
          return {
            text: "",
            attachments: [
              {
                kind: classified.kind === "image" ? "image" : "file",
                absPath: stored.absPath,
                originalName,
                mimeType: stored.mimeType ?? classified.mimeType,
                url: stored.url,
              },
            ],
            unsupported: [],
            discard: stored.discard,
          };
        }
        const files = this.host.files;
        if (!files) {
          return unsupportedPayload("file:unsupported", "文件暂不支持");
        }
        const { discard, ...staged } = await stageWecomDownload({
          files,
          buffer: downloaded.buffer,
          filename: downloaded.filename,
          shouldKeep: current,
        });
        return {
          text: "",
          attachments: [{ kind: "file", ...staged }],
          unsupported: [],
          discard,
        };
      } catch (error) {
        this.log.warn("failed to stage inbound file", safeError(error));
        return unsupportedPayload("file:download-failed", "文件下载失败");
      }
    });
  }

  private async processVideo(
    frame: WsFrame<VideoMessage>,
    client: WSClient,
    generation: number,
  ): Promise<void> {
    await this.emitInbound(frame, client, generation, async (current) => {
      const video = frame.body?.video;
      if (!video) return unsupportedPayload("video", "视频内容缺失");
      const cacheMedia = this.host.media?.cacheMedia;
      if (!cacheMedia) {
        return unsupportedPayload("video:unsupported", "视频暂不支持");
      }
      try {
        const downloaded = await client.downloadFile(video.url, video.aeskey);
        if (!current()) {
          return unsupportedPayload("video:stale", "视频下载已取消");
        }
        const originalName = safeWecomFilename(downloaded.filename, ".mp4");
        const stored = await cacheMedia({
          integration: "wecom",
          token: `${frame.body!.msgid}:video`,
          buffer: downloaded.buffer,
          // 原生视频消息: 文件名无可识别扩展名时按消息类型取默认 MIME, 不交出 octet-stream。
          mimeType: nativeMediaMime(originalName, "av", "video/mp4"),
        });
        if (!current()) {
          await this.discardStagedMedia(stored.discard);
          return unsupportedPayload("video:stale", "视频下载已取消");
        }
        return {
          text: "",
          attachments: [
            {
              kind: "file",
              absPath: stored.absPath,
              originalName,
              mimeType: stored.mimeType,
              url: stored.url,
            },
          ],
          unsupported: [],
          discard: stored.discard,
        };
      } catch (error) {
        this.log.warn("failed to stage inbound video", safeError(error));
        return unsupportedPayload("video:download-failed", "视频下载失败");
      }
    });
  }

  private async emitInbound(
    frame: WecomFrame,
    client: WSClient,
    generation: number,
    normalize: (current: () => boolean) => Promise<{
      text: string;
      attachments: IMAttachment[];
      unsupported: IMUnsupportedEntry[];
      discard?: () => Promise<void>;
    }>,
  ): Promise<void> {
    const session = this.authenticatedSession;
    if (!session || !client.isConnected || !this.isCurrent(client, generation)) return;
    const body = frame.body;
    if (!body?.msgid || !body.from?.userid?.trim()) return;

    const owner = this.ownerUserId || body.from.userid.trim();
    const chatId = body.chatid;
    const sender = await this.acceptSender(body);
    if (!sender) return this.logRejectedMedia(body);
    // 读缓存、下载、暂存和交付共用同一份准入。一次失效后不能在重连或重新授权时复活。
    let valid = true;
    const current = (): boolean => {
      valid &&= session === this.authenticatedSession
        && client.isConnected && this.isCurrent(client, generation) && owner === this.ownerUserId
        && (sender === "owner" || this.admitsMember(chatId));
      return valid;
    };
    if (!current() || this.hasSeen(body.msgid)) return;
    const lane =
      body.chattype === "group" && body.chatid
        ? encodeWecomGroupLane(body.chatid)
        : body.from.userid;
    const receivedAt = this.now();

    let normalized: Awaited<ReturnType<typeof normalize>>;
    try {
      normalized = await normalize(current);
    } catch (error) {
      this.log.warn("failed to normalize inbound message", safeError(error));
      normalized = unsupportedPayload(body.msgtype, `${body.msgtype} 处理失败`);
    }
    if (!current()) {
      await this.discardStagedMedia(normalized.discard);
      return;
    }

    // 只有完整、仍获准的消息才能占用被动回调，超时仍从标准化前计算。
    this.enqueueFrame(lane, { frame, receivedAt, current });
    const quoted = quoteContext(body);
    const event: IMMessageEvent = {
      channelName: this.name,
      senderId: lane,
      chatId: body.chatid || body.from.userid,
      contextId: body.aibotid || this.botId,
      messageId: body.msgid,
      text: normalized.text,
      invoked: body.chattype === "group",
      attachments: normalized.attachments,
      unsupported: normalized.unsupported,
      ...(body.chattype === "group"
        ? {
            speaker: {
              id: body.from.userid,
              name: body.from.userid,
              isOwner: sender === "owner",
            },
          }
        : body.chattype === "single" && sender === "owner" ? { verifiedOwnerRespondentId: body.from.userid }
        : {}),
      ...(quoted ? { replyContext: quoted } : {}),
    };
    if (sender === "owner") {
      // 宿主的文本审批按群 lane 等待，群成员不能替绑定用户作答。
      if (event.text.trim() && event.attachments.length === 0 &&
        [...this.textInterceptors].some((handler) => handler(event))) return;
      if (body.from.userid === owner) this.inboundFileSendScopes.set(event, current);
    } else {
      event.assertCurrent = () => {
        if (!current()) throw new Error("WECOM_GROUP_ACCESS_REVOKED");
      };
    }
    for (const handler of this.messageHandlers) handler(event);
  }

  private async discardStagedMedia(discard?: () => Promise<void>): Promise<void> {
    if (!discard) return;
    try {
      await discard();
    } catch (error) {
      this.log.warn("failed to discard stale inbound media", safeError(error));
    }
  }

  private logRejectedMedia(body: BaseMessage): void {
    if (["image", "mixed", "file"].includes(body.msgtype)) {
      this.log.debug("ignored unauthorized inbound media", { type: body.msgtype, group: body.chattype === "group" });
    }
  }

  private async acceptSender(body: BaseMessage): Promise<"owner" | "member" | null> {
    if (await this.acceptOwner(body)) return "owner";
    return body.chattype === "group" && this.admitsMember(body.chatid) ? "member" : null;
  }

  private admitsMember(chatId: string | undefined): boolean {
    if (!this.ownerUserId || !chatId?.trim()) return false;
    try {
      return this.options.admitMember?.(chatId) === true;
    } catch {
      return false;
    }
  }

  private async acceptOwner(body: BaseMessage): Promise<boolean> {
    const sender = body.from.userid.trim();
    if (!sender) return false;
    if (this.ownerUserId) return sender === this.ownerUserId;
    if (body.chattype !== "single") return false;
    if (!this.host.secrets.write(this.key(OWNER_USER_ID_SECRET_KEY), sender)) {
      this.log.warn("failed to persist first owner binding");
      return false;
    }
    this.ownerUserId = sender;
    if (this.options.ipc !== false) {
      this.host.ipc.broadcast("wecomBot:status-changed", {
        status: this.status,
        botId: this.botId,
        ownerUserId: sender,
      });
    }
    return true;
  }

  private async downloadImage(
    client: WSClient,
    current: () => boolean,
    messageId: string,
    index: number,
    image: { url: string; aeskey?: string },
  ): Promise<InboundImage> {
    const media = this.host.media;
    if (!media) return imageIssue("storage-unavailable", "当前无法保存图片");
    const token = `${messageId}:${index}`;
    // 缓存索引暂时不可用时仍从企微取原图。
    const cached = await media.getCachedImage("wecom", token, {
      shouldReuse: current,
    }).catch((error: unknown) => {
      this.log.warn("inbound image cache lookup failed; downloading again", { code: errorCode(error) });
      return null;
    });
    if (!current()) return imageIssue("stale", "图片下载已取消");
    if (cached) {
      return {
        attachment: {
          kind: "image",
          absPath: cached.absPath,
          originalName: safeWecomFilename(
            undefined,
            extensionForMime(cached.mimeType),
          ),
          mimeType: cached.mimeType,
          url: cached.url,
        },
      };
    }
    let downloaded: Awaited<ReturnType<WSClient["downloadFile"]>>;
    try {
      downloaded = await client.downloadFile(image.url, image.aeskey);
    } catch (error) {
      this.log.warn("failed to download inbound image", { code: errorCode(error) });
      return imageIssue("download-failed", "图片下载失败");
    }
    if (!current()) return imageIssue("stale", "图片下载已取消");
    if (downloaded.buffer.length === 0) return imageIssue("empty", "图片内容为空");
    if (downloaded.buffer.length > MAX_MEDIA_BYTES) return imageIssue("oversize", "图片超过大小上限");
    try {
      const detected = media.sniffImageMime?.(downloaded.buffer);
      const filename = safeWecomFilename(downloaded.filename, detected ? extensionForMime(detected) : ".jpg");
      const mimeType = detected ?? nativeMediaMime(filename, "image", "image/jpeg");
      const stored = await media.cacheImage({
        integration: "wecom",
        token,
        buffer: downloaded.buffer,
        mimeType,
        staging: true,
      });
      if (!current()) {
        await this.discardStagedMedia(stored.discard);
        return imageIssue("stale", "图片下载已取消");
      }
      return {
        attachment: {
          kind: "image",
          absPath: stored.absPath,
          originalName: filename,
          mimeType: stored.mimeType ?? mimeType,
          url: stored.url,
        },
        discard: stored.discard,
      };
    } catch (error) {
      if (error instanceof UnsupportedInboundMediaError) {
        this.log.warn("unsupported inbound image format");
        return imageIssue("unsupported-format", "图片格式暂不支持");
      }
      this.log.warn("failed to cache inbound image", { code: errorCode(error) });
      return imageIssue("cache-failed", "无法保存图片");
    }
  }

  private async sendChunks(
    userId: string,
    chunks: string[],
    framePreference: "newest" | "oldest" | "none" = "newest",
    assertCurrent?: () => void,
  ): Promise<{ messageId: string }> {
    const client = this.requireConnectedClient();
    const generation = this.generation;
    const assertDelivery = () => {
      assertCurrent?.();
      if (!client.isConnected || !this.isCurrent(client, generation)) throw new Error("WECOM_NOT_CONNECTED");
    };
    const lane = decodeWecomLane(userId);
    const firstId = randomUUID();
    const frame =
      framePreference === "none"
        ? null
        : framePreference === "oldest"
          ? this.claimOldestFrame(userId)
          : this.claimNewestFrame(userId);

    await sendTextChunks(chunks, async (chunk, index) => {
      if (index === 0 && frame) {
        assertDelivery();
        try {
          await client.replyStream(frame, firstId, chunk, true);
          return;
        } catch (error) {
          this.log.warn(
            "passive text reply failed; using active send",
            safeError(error),
          );
        }
      }
      assertDelivery();
      await client.sendMessage(lane.targetId, {
        msgtype: "markdown",
        markdown: { content: chunk },
      });
    });
    return { messageId: firstId };
  }

  private async sendFinalChunks(
    userId: string,
    chunks: string[],
    canSend?: () => boolean,
  ): Promise<{ messageId: string }> {
    const client = this.requireConnectedClient();
    const generation = this.generation;
    const lane = decodeWecomLane(userId);
    const response = this.claimOldestResponse(userId);
    const messageId = response?.streamId ?? randomUUID();
    let start = 0;

    // A suspended app may miss the timer. Try the original stream first,
    // even for a late result, and fall back only if the finish cannot be confirmed.
    const closedAtDeadline = await response?.timeoutFinish;
    if (canSend?.() === false) return { messageId };
    if (response?.passiveStarted && !closedAtDeadline) {
      const firstChunk = chunks[0] ?? " ";
      const finished = await this.finishPassiveStream(client, generation, response, firstChunk)
        || (canSend?.() !== false && await this.finishPassiveStream(client, generation, response, firstChunk));
      if (finished) start = 1;
    }

    if (!this.isCurrent(client, generation) || !client.isConnected) throw new Error("WECOM_NOT_CONNECTED");
    for (let index = start; index < chunks.length; index += 1) {
      if (canSend?.() === false) break;
      await client.sendMessage(lane.targetId, {
        msgtype: "markdown",
        markdown: { content: chunks[index]! },
      });
    }
    return { messageId };
  }

  private async finishPassiveStream(
    client: WSClient, generation: number, response: PendingResponse, text: string,
  ): Promise<boolean> {
    if (!response.frame || !this.isCurrent(client, generation) || !client.isConnected) return false;
    try {
      await client.replyStream(response.frame, response.streamId, text, true);
      return true;
    } catch (error) {
      this.log.warn("passive stream finalization failed", safeError(error));
      return false;
    }
  }

  private requireConnectedClient(): WSClient {
    if (!this.client || !this.client.isConnected || !this.isCurrent(this.client, this.generation))
      throw new Error("WECOM_NOT_CONNECTED");
    return this.client;
  }

  private queueInbound(
    frame: WecomFrame,
    operation: () => Promise<void>,
  ): void {
    const session = this.authenticatedSession;
    const owner = this.ownerUserId;
    const body = frame.body;
    if (!session || !this.client?.isConnected || typeof body?.from?.userid !== "string" || !body.from.userid.trim()) return;
    // 排队期间新放开的群不能倒收此前未获准的消息。
    if (body.chattype === "group") {
      if (typeof body.chatid !== "string" || !body.chatid.trim()) return;
      if (body.from.userid.trim() !== owner && !this.admitsMember(body.chatid)) return this.logRejectedMedia(body);
    }
    const lane =
      body.chattype === "group" && body.chatid
        ? `group:${body.chatid}`
        : `single:${body?.from?.userid ?? "unknown"}`;
    const previous = this.inboundTails.get(lane) ?? Promise.resolve();
    const current = previous
      .catch(() => {
        // One malformed message must not block later messages in the lane.
      })
      .then(() => {
        if (session === this.authenticatedSession && (!owner || owner === this.ownerUserId)) return operation();
      })
      .catch((error) => {
        this.log.warn("inbound message processing failed", safeError(error));
      });
    this.inboundTails.set(lane, this.drain.track(current));
    void current.finally(() => {
      if (this.inboundTails.get(lane) === current)
        this.inboundTails.delete(lane);
    });
  }

  private enqueueFrame(lane: string, pending: PendingFrame): void {
    const queue = this.pendingFrames.get(lane) ?? [];
    queue.push(pending);
    while (queue.length > CALLBACK_QUEUE_CAPACITY) queue.shift();
    this.pendingFrames.set(lane, queue);
  }

  private enqueueResponse(lane: string, response: PendingResponse): void {
    const queue = this.pendingResponses.get(lane) ?? [];
    queue.push(response);
    while (queue.length > CALLBACK_QUEUE_CAPACITY) clearTimeout(queue.shift()?.finishTimer);
    this.pendingResponses.set(lane, queue);
  }

  private claimOldestResponse(lane: string): PendingResponse | null {
    const queue = this.pendingResponses.get(lane) ?? [];
    const found = queue.shift() ?? null;
    clearTimeout(found?.finishTimer);
    if (queue.length) this.pendingResponses.set(lane, queue);
    else this.pendingResponses.delete(lane);
    return found;
  }

  private clearPendingResponses(): void {
    for (const queue of this.pendingResponses.values()) {
      for (const response of queue) clearTimeout(response.finishTimer);
    }
    this.pendingResponses.clear();
  }

  private claimNewestFrame(lane: string): WecomFrame | null {
    const queue = this.liveFrames(lane);
    const found = queue.pop()?.frame ?? null;
    this.updateFrameQueue(lane, queue);
    return found;
  }

  private claimOldestFrame(lane: string): WecomFrame | null {
    const queue = this.liveFrames(lane);
    const found = queue.shift()?.frame ?? null;
    this.updateFrameQueue(lane, queue);
    return found;
  }

  private liveFrames(lane: string): PendingFrame[] {
    const minimum = this.now() - CALLBACK_TTL_MS;
    return (this.pendingFrames.get(lane) ?? []).filter(
      (item) => item.receivedAt >= minimum && item.current(),
    );
  }

  private updateFrameQueue(lane: string, queue: PendingFrame[]): void {
    if (queue.length) this.pendingFrames.set(lane, queue);
    else this.pendingFrames.delete(lane);
  }

  private hasSeen(messageId: string): boolean {
    if (this.seenMessageIds.has(messageId)) return true;
    this.seenMessageIds.add(messageId);
    while (this.seenMessageIds.size > DEDUPE_CAPACITY) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest === undefined) break;
      this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  private leaseCurrent(lease?: WecomRuntimeLease): boolean {
    try { lease?.assertCurrent(); return true; } catch { return false; }
  }

  private isCurrent(client: WSClient, generation: number): boolean {
    if (this.client !== client || this.generation !== generation || !this.leaseCurrent(this.connectionOwnership?.lease)) return false;
    return this.accountCurrent();
  }

  private accountCurrent(): boolean {
    const accountScope = this.host.accountScope;
    if (!accountScope) return true;
    return (
      this.accountToken !== NO_ACCOUNT_SCOPE &&
      this.accountToken !== null &&
      accountScope.isCurrent(this.accountToken)
    );
  }

  private setStatus(status: IMStatus): void {
    this.status = status;
    for (const handler of this.statusHandlers) handler(status);
    if (this.options.ipc !== false) {
      this.host.ipc.broadcast("wecomBot:status-changed", {
        status,
        botId: this.botId || null,
        ownerUserId: this.ownerUserId || null,
      });
    }
  }

  private restoreSecret(key: string, attempted: string, previous: string | null): void {
    if (attempted === previous || this.host.secrets.read(key) !== attempted) return;
    if (previous === null) this.host.secrets.remove(key);
    else this.host.secrets.write(key, previous);
  }
}

export function createWecomIM(host: IMHost, options?: WecomIMOptions): WecomIM {
  return new WecomIM(host, options);
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function createSdkLogger(
  logger: Logger,
  botId: string,
  secret: string,
): NonNullable<WSClientOptions["logger"]> {
  const clean = (message: string) => redactSdkMessage(message, botId, secret);
  return {
    debug: (message) => logger.debug(clean(message)),
    info: (message) => logger.info(clean(message)),
    warn: (message) => logger.warn(clean(message)),
    error: (message) => logger.error(clean(message)),
  };
}

function redactSdkMessage(
  message: string,
  botId: string,
  secret: string,
): string {
  let redacted = String(message).replace(/https?:\/\/\S+/giu, "[url]");
  for (const value of [botId, secret]) {
    if (value) redacted = redacted.split(value).join("[redacted]");
  }
  return redacted.slice(0, 500);
}

function quoteContext(
  body: BaseMessage,
): IMMessageEvent["replyContext"] | null {
  const quote = body.quote;
  if (!quote) return null;
  const mixedText =
    quote.mixed?.msg_item
      .filter((item) => item.msgtype === "text")
      .map((item) => item.text?.content ?? "")
      .filter(Boolean)
      .join("\n") ?? "";
  const text = quote.text?.content ?? quote.voice?.content ?? mixedText;
  const attachmentCount =
    Number(Boolean(quote.image)) +
    Number(Boolean(quote.file)) +
    (quote.mixed?.msg_item.filter((item) => item.msgtype === "image").length ??
      0);
  return {
    author: "引用消息",
    text: text || (attachmentCount ? "[引用包含附件，本轮未提供文件内容]" : "[引用正文不可用]"),
    ...(attachmentCount ? { unavailableAttachments: [`引用消息的 ${attachmentCount} 个附件未提供文件内容`] } : {}),
  };
}

function unsupportedPayload(type: string, label: string) {
  return {
    text: "",
    attachments: [] as IMAttachment[],
    unsupported: [{ type, label }],
  };
}

function combineDiscards(
  discards: Array<() => Promise<void>>,
): (() => Promise<void>) | undefined {
  if (discards.length === 0) return undefined;
  return async () => {
    const results = await Promise.allSettled(discards.map((discard) => discard()));
    const failed = results.find(
      (result): result is PromiseRejectedResult => result.status === "rejected",
    );
    if (failed) throw failed.reason;
  };
}

function imageIssue(code: string, label: string): { unsupported: IMUnsupportedEntry } {
  return { unsupported: { type: `image:${code}`, label } };
}

function extensionForMime(mimeType: string): string {
  if (mimeType === "image/png") return ".png";
  if (mimeType === "image/gif") return ".gif";
  if (mimeType === "image/webp") return ".webp";
  return ".jpg";
}

function sanitizeReason(reason: string): string {
  return String(reason)
    .replace(/https?:\/\/\S+/giu, "[url]")
    .replace(/[A-Za-z0-9_-]{32,}/g, "[redacted]")
    .slice(0, 240);
}

function formatAuthFailureReason(message: string): string {
  const detail = sanitizeReason(message).replace(
    /^Authentication failed:\s*/iu,
    "",
  );
  return detail
    ? `企业微信鉴权失败：${detail}`
    : "企业微信鉴权失败，请检查 Bot ID、Secret 和长连接模式";
}

function safeError(error: unknown): { code: string; message: string } {
  return {
    code: errorCode(error),
    message: sanitizeReason(
      error instanceof Error ? error.message : String(error),
    ),
  };
}

function errorCode(error: unknown): string {
  if (!error || typeof error !== "object" || !("code" in error)) return "";
  return String(error.code);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}
