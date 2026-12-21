// OLUME 修改：按上游 9c5771d22f9b 接管断线重试，保留本地附件投递和账号隔离。
import { sendTextChunks } from "../sendTextChunks.js";
import { once } from "node:events";
import fs from "node:fs";
import path from "node:path";

import {
  DWClient,
  TOPIC_ROBOT,
  type DWClientDownStream,
} from "dingtalk-stream";

import { socketClosed, TransportDrain, type DrainableClient } from "../createIM.js";
import { BaseIM } from "../BaseIM.js";
import { ConnectionRetry } from "../connectionRetry.js";
import { splitMarkdownForCards } from "../feishu/cardSplit.js";
import { normalizeImPdfReferences } from "../pdfReferences.js";
import { collectXdtFileLinks, stripXdtFileLinks } from "../xdtRefs.js";
import {
  resolveAllowedWecomOutboundFile as resolveAllowedOutboundFile,
  safeWecomFilename as safeFilename,
} from "../wecom/media.js";
import type { ChannelIM, ImFinalOutput } from "../channelIM.js";
import type {
  IMAttachment,
  IMCardActionEvent,
  IMHost,
  IMMessageEvent,
  IMStatus,
  InteractiveCardSpec,
  SendFileResult,
  StreamingTextHandle,
} from "../types.js";
import {
  DingTalkApiClient,
  MAX_DINGTALK_FILE_BYTES,
  MAX_DINGTALK_IMAGE_BYTES,
  type DingTalkFetch,
  type DingTalkOutboundTarget,
} from "./api.js";
import { decodeLaneUserId, encodeLaneUserId } from "./codec.js";
import {
  imageAttachment,
  parseInboundContent,
  parseInboundEnvelope,
  type DingTalkInboundEnvelope,
  type DingTalkInboundFile,
} from "./inbound.js";
import {
  collectRemoteMarkdownImages,
  replaceUploadedRemoteImages,
} from "./outbound.js";

const APP_KEY_SECRET = "dingtalk-bot-app-key";
const APP_SECRET_SECRET = "dingtalk-bot-app-secret";
const OWNER_USER_ID_SECRET = "dingtalk-bot-owner-user-id";
const DEDUP_TTL_MS = 5 * 60 * 1_000;
const DEDUP_CAPACITY = 2_048;
const STATUS_POLL_MS = 2_000;
const INTERACTION_TIMEOUT_MS = 30 * 60 * 1_000;
const OUTBOUND_CHUNK_SIZE = 3_500;
const MAX_OUTBOUND_IMAGES = 4;
const MAX_OUTBOUND_FILES = 4;
// sampleFile 的支持集小于媒体上传接口；按发送模板收窄，避免上传后才发现无法投递。
const FILE_EXTENSIONS = new Set([".xlsx", ".pdf", ".zip", ".rar", ".doc", ".docx"]);
const CONNECTION_ERROR_CODES = [
  "DINGTALK_AUTH_FAILED",
  "DINGTALK_NETWORK_FAILED",
  "DINGTALK_STREAM_CONNECTION_FAILED",
] as const;

type MessageHandler = (event: IMMessageEvent) => void;
type StatusHandler = (status: IMStatus) => void;
type DingTalkConnectionErrorCode = (typeof CONNECTION_ERROR_CODES)[number];

export interface DingTalkStreamClient extends DrainableClient {
  readonly connected: boolean;
  readonly registered: boolean;
  readonly config: { autoReconnect?: boolean };
  registerCallbackListener(
    topic: string,
    callback: (message: DWClientDownStream) => void,
  ): DingTalkStreamClient;
  connect(): Promise<void>;
  waitForRegistration?(): Promise<void>;
  disconnect(): void;
  socketCallBackResponse(messageId: string, result: unknown): void;
}

type DingTalkLease = {
  signal: AbortSignal;
  assertCurrent(): void;
  reserveCredential?(identity: string | null): () => void;
};
export interface DingTalkIMOptions {
  captureOwnership?(bot: string): DingTalkLease;
  secretKeyPrefix?: string;
  /** 是否注册 `dingtalkBot:*` 设置卡 IPC 并广播状态(缺省 true; 伙伴连接关掉)。 */
  ipc?: boolean;
  fetcher?: DingTalkFetch;
  clientFactory?: (credentials: {
    appKey: string;
    appSecret: string;
  }) => DingTalkStreamClient;
}

export interface DingTalkPublicState {
  status: IMStatus;
  appKey: string | null;
  hasSecret: boolean;
  ownerUserId: string | null;
}

interface Credentials {
  appKey: string;
  appSecret: string;
}

interface PendingReply<T = unknown> {
  parse(text: string): T | null;
  resolve(value: T): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

export class DingTalkIM extends BaseIM implements ChannelIM {
  private readonly messageHandlers = new Set<MessageHandler>();
  private readonly statusHandlers = new Set<StatusHandler>();
  private readonly targetByUserId = new Map<string, DingTalkOutboundTarget>();
  private readonly drain = new TransportDrain();
  private readonly laneQueues = new Map<string, Promise<void>>();
  private readonly seenMessageIds = new Map<string, number>();
  private readonly pendingReplies = new Map<string, PendingReply>();

  private status: IMStatus = { kind: "idle" };
  private client: DingTalkStreamClient | null = null;
  private connectionAccount?: unknown;
  private connectionOwnership?: { appKey: string; lease: DingTalkLease };
  private releaseLeaseListener?: () => void;
  private api: DingTalkApiClient | null = null;
  private appKey = "";
  private ownerUserId = "";
  private connectionVersion = 0;
  private statusTimer: ReturnType<typeof setInterval> | null = null;
  private readonly connectionRetry = new ConnectionRetry();

  constructor(
    host: IMHost,
    private readonly options: DingTalkIMOptions = {},
  ) {
    super("dingtalk", host);
  }

  initStrict() { return this.init(true); }

  async init(strict = false): Promise<void> {
    this.drain.start(strict);
    const credentials = this.readCredentials();
    this.ownerUserId =
      this.host.secrets.read(this.key(OWNER_USER_ID_SECRET))?.trim() ?? "";
    if (!credentials) {
      if (strict) await this.drain.waitForPrevious(this.client);
      this.setStatus({ kind: "idle" });
      return;
    }
    try {
      await this.connect(credentials, false, undefined, strict);
    } catch (error) {
      if (strict) throw error;
    }
  }

  async dispose(strict = false): Promise<void> {
    if (strict) return this.drain.finish(() => this.stopTransport());
    this.stopTransport();
  }

  private stopTransport() {
    this.releaseLeaseListener?.();
    this.releaseLeaseListener = undefined;
    this.connectionOwnership = undefined;
    this.connectionRetry.reset();
    this.connectionVersion += 1;
    this.stopStatusMonitor();
    if (this.client) this.drain.retire(this.client);
    this.client = null;
    this.api?.close();
    this.api = null;
    this.connectionAccount = undefined;
    this.targetByUserId.clear();
    this.laneQueues.clear();
    this.seenMessageIds.clear();
    this.rejectPendingReplies("DINGTALK_DISCONNECTED");
    this.setStatus({ kind: "idle" });
  }

  /** 本实例的 secret 键名(见 DingTalkIMOptions.secretKeyPrefix)。 */
  private key(base: string): string {
    return `${this.options.secretKeyPrefix ?? ""}${base}`;
  }

  /** TOFU 认定的主人(首个私聊发言人); 还没人私聊过时为空串。 */
  getOwnerUserId(): string {
    return this.ownerUserId;
  }

  /**
   * 直接认定主人(不等首个私聊): 宿主把设置页那份个人 bot 移给伙伴时带上原主人,
   * 避免 TOFU 在迁移后换人。须在 saveCredentials 之后调用(换 AppKey 会清主人)。
   * 写不进安全存储时返回 false, 内存态不变。
   */
  presetOwnerUserId(ownerUserId: string): boolean {
    const next = ownerUserId.trim();
    if (!next) return false;
    if (!this.host.secrets.write(this.key(OWNER_USER_ID_SECRET), next)) return false;
    this.ownerUserId = next;
    return true;
  }

  /**
   * 保存凭证并建连(设置卡与伙伴连接共用): 先连通再落盘, 连不上抛错并回滚到
   * 之前的凭证。
   */
  saveCredentials(credentials: {
    appKey: string;
    appSecret: string;
  }): Promise<DingTalkPublicState> {
    const appKey = credentials.appKey.trim();
    const appSecret = credentials.appSecret.trim();
    if (!appKey || !appSecret || appKey.length > 256 || appSecret.length > 512) {
      throw new Error("[INVALID_PAYLOAD] appKey and appSecret required");
    }
    return this.runInAccountScope(() => this.saveAndConnect({ appKey, appSecret }));
  }

  /** 断开并清掉本实例的全部凭证(含 TOFU 主人)。 */
  clearCredentials(): Promise<void> {
    return this.clearAndDisconnect();
  }

  registerIpc(): void {
    // 伙伴自有连接不注册设置卡 IPC(通道名固定, 第二份实例会重复注册)。
    if (this.options.ipc === false) return;
    this.host.ipc.handle("dingtalkBot:get-state", () => this.getPublicState());
    this.host.ipc.handle("dingtalkBot:save", async (payload) => {
      const record = isRecord(payload) ? payload : {};
      const appKey =
        typeof record.appKey === "string" ? record.appKey.trim() : "";
      const appSecret =
        typeof record.appSecret === "string" ? record.appSecret.trim() : "";
      if (
        !appKey ||
        !appSecret ||
        appKey.length > 256 ||
        appSecret.length > 512
      ) {
        throw new Error("[INVALID_PAYLOAD] appKey and appSecret required");
      }
      return this.runInAccountScope(() =>
        this.saveAndConnect({ appKey, appSecret }),
      );
    });
    this.host.ipc.handle("dingtalkBot:reconnect", async () => {
      return this.runInAccountScope(async () => {
        const credentials = this.readCredentials();
        if (!credentials) throw new Error("DINGTALK_CREDENTIALS_MISSING");
        await this.connect(credentials);
        return this.getPublicState();
      });
    });
    this.host.ipc.handle("dingtalkBot:clear", async () => {
      await this.clearAndDisconnect();
      return { ok: true };
    });
  }

  onMessage(handler: MessageHandler): () => void {
    this.messageHandlers.add(handler);
    return () => this.messageHandlers.delete(handler);
  }

  onStatusChange(handler: StatusHandler): () => void {
    this.statusHandlers.add(handler);
    return () => this.statusHandlers.delete(handler);
  }

  onCardAction(handler: (event: IMCardActionEvent) => void): () => void {
    void handler;
    return () => undefined;
  }

  getStatus(): IMStatus {
    return this.status;
  }

  getPublicState(): DingTalkPublicState {
    const credentials = this.readCredentials();
    return {
      status: this.status,
      appKey: credentials?.appKey ?? null,
      hasSecret: Boolean(credentials),
      ownerUserId: this.host.secrets.read(this.key(OWNER_USER_ID_SECRET))?.trim() || null,
    };
  }

  async sendText(
    userId: string,
    text: string,
    opts?: NonNullable<Parameters<ChannelIM["sendText"]>[2]> & { assertCurrent?: () => void },
  ): Promise<{ messageId: string }> {
    const api = this.requireApi();
    const target = this.resolveTarget(userId);
    const chunks = chunkText(text);
    const isCurrent = this.captureOutboundGuard();
    const assertDelivery = () => {
      opts?.assertCurrent?.();
      if (this.api !== api || !isCurrent()) throw new Error("DINGTALK_NOT_CONNECTED");
    };
    await sendTextChunks(chunks, (chunk) => api.sendText(target, chunk, assertDelivery));
    return { messageId: `out:${Date.now().toString(36)}` };
  }

  sendMarkdownText(
    userId: string,
    markdown: string,
    opts?: Parameters<DingTalkIM["sendText"]>[2],
  ): Promise<{ messageId: string }> {
    return this.sendText(userId, markdown, opts);
  }

  async sendFile(
    userId: string,
    absPath: string,
    displayName?: string,
  ): Promise<SendFileResult> {
    const api = this.api;
    const isCurrent = this.captureOutboundGuard();
    if (!api || !isCurrent()) return { ok: false, reason: "SEND_FAIL" };
    const target = this.resolveTarget(userId);
    if (!target.id.trim()) return { ok: false, reason: "SEND_FAIL" };
    if (!path.isAbsolute(absPath)) return { ok: false, reason: "NOT_FOUND" };
    const stat = await fs.promises.stat(absPath).catch(() => null);
    if (!stat?.isFile()) return { ok: false, reason: "NOT_FOUND" };
    if (stat.size === 0) return { ok: false, reason: "EMPTY" };
    if (stat.size > MAX_DINGTALK_FILE_BYTES) return { ok: false, reason: "TOO_LARGE" };
    const extension = path.extname(absPath).toLowerCase();
    if (!FILE_EXTENSIONS.has(extension)) return { ok: false, reason: "UPLOAD_FAIL" };
    const base = safeFilename(displayName || path.basename(absPath), extension);
    const filename = path.extname(base).toLowerCase() === extension
      ? base
      : `${base}${extension}`;
    let mediaId: string;
    try {
      if (!isCurrent()) return { ok: false, reason: "SEND_FAIL" };
      // 直接流式读取文件，不复制整个文件到 Buffer；文件变化由 Blob 读取检查拒绝。
      const file = await fs.openAsBlob(absPath, { type: "application/octet-stream" });
      mediaId = await api.uploadFile(file, filename, isCurrent);
    } catch {
      this.log.warn("钉钉文件上传失败");
      return { ok: false, reason: "UPLOAD_FAIL" };
    }
    try {
      const messageId = await api.sendUploadedFile(target, mediaId, filename, isCurrent);
      return { ok: true, messageId };
    } catch {
      this.log.warn("钉钉文件发送未取得有效回执，不自动重发");
      return { ok: false, reason: "SEND_FAIL" };
    }
  }

  sendInteractiveCard(
    userId: string,
    spec: InteractiveCardSpec,
  ): Promise<{ messageId: string }> {
    void userId;
    void spec;
    return Promise.reject(new Error("DINGTALK_RICH_OUTPUT_UNSUPPORTED"));
  }

  updateInteractiveCard(
    messageId: string,
    spec: InteractiveCardSpec,
  ): Promise<void> {
    void messageId;
    void spec;
    return Promise.reject(new Error("DINGTALK_RICH_OUTPUT_UNSUPPORTED"));
  }

  patchMarkdownCard(messageId: string, markdown: string): Promise<void> {
    void messageId;
    void markdown;
    return Promise.reject(new Error("DINGTALK_RICH_OUTPUT_UNSUPPORTED"));
  }

  startStreamingText(
    userId: string,
    initial?: string,
    opts?: { threadTs?: string },
  ): Promise<StreamingTextHandle> {
    void userId;
    void initial;
    void opts;
    return Promise.reject(new Error("DINGTALK_RICH_OUTPUT_UNSUPPORTED"));
  }

  async commitFinal(output: ImFinalOutput): Promise<void> {
    const api = this.requireApi();
    const isCurrent = this.captureOutboundGuard();
    const target = this.resolveTarget(output.userId);
    const text = normalizeImPdfReferences(output.text, output.allowedFileRoots?.[0]);
    const uploadedMedia: Array<{ mediaId: string; fallbackUrl?: string }> = [];

    for (const absPath of Array.from(new Set(output.mediaAbsPaths ?? []))) {
      if (uploadedMedia.length >= MAX_OUTBOUND_IMAGES) break;
      try {
        const stat = await fs.promises.stat(absPath);
        if (!stat.isFile() || stat.size > MAX_DINGTALK_IMAGE_BYTES) {
          throw new Error("dingtalk outbound image has an invalid size");
        }
        const bytes = await fs.promises.readFile(absPath);
        uploadedMedia.push({
          mediaId: await api.uploadImage(bytes, path.basename(absPath)),
        });
      } catch {
        this.log.warn("dingtalk outbound managed image upload failed");
      }
    }

    const uploadedRemoteUrls = new Set<string>();
    const fetchRemoteImage = this.host.media?.fetchRemoteImage;
    if (fetchRemoteImage && uploadedMedia.length < MAX_OUTBOUND_IMAGES) {
      const remoteImages = collectRemoteMarkdownImages(
        text,
        MAX_OUTBOUND_IMAGES - uploadedMedia.length,
      );
      for (const image of remoteImages) {
        try {
          const fetched = await fetchRemoteImage(
            image.url,
            MAX_DINGTALK_IMAGE_BYTES,
          );
          uploadedMedia.push({
            mediaId: await api.uploadImage(fetched.buffer),
            fallbackUrl: image.url,
          });
          uploadedRemoteUrls.add(image.url);
        } catch {
          this.log.warn("dingtalk outbound remote image upload failed");
        }
      }
    }

    const finalText = replaceUploadedRemoteImages(
      stripXdtFileLinks(text),
      uploadedRemoteUrls,
    );
    if (!isCurrent()) return;
    const replyText = finalText.trim();
    const chunks = output.terminal === "done" && hasSupportedMarkdown(replyText)
      ? chunkMarkdownText(replyText) : null;
    if (chunks) {
      for (const chunk of chunks) {
        if (!isCurrent()) return;
        await api.sendMarkdown(target, chunk, isCurrent);
      }
    } else {
      await this.sendText(output.userId, replyText);
    }
    const failedRemoteUrls: string[] = [];
    for (const media of uploadedMedia) {
      try {
        await api.sendUploadedImage(target, media.mediaId);
      } catch {
        this.log.warn("dingtalk outbound image send failed");
        if (media.fallbackUrl) failedRemoteUrls.push(media.fallbackUrl);
      }
    }
    if (failedRemoteUrls.length > 0) {
      await this.sendText(output.userId, failedRemoteUrls.join("\n"));
    }
    if (output.terminal === "done") await this.sendFinalFiles({ ...output, text }, isCurrent);
  }

  private captureOutboundGuard(): () => boolean {
    const version = this.connectionVersion;
    const api = this.api;
    const account = this.connectionAccount ?? this.host.accountScope?.capture();
    return () => version === this.connectionVersion && api === this.api && this.accountCurrent(account);
  }

  private async sendFinalFiles(
    output: ImFinalOutput,
    isCurrent: () => boolean,
  ): Promise<void> {
    const links = collectXdtFileLinks(output.text);
    const sentPaths = new Set<string>();
    let failures = Math.max(0, links.length - MAX_OUTBOUND_FILES);
    for (const link of links.slice(0, MAX_OUTBOUND_FILES)) {
      if (!isCurrent()) return;
      const file = await resolveAllowedOutboundFile(
        link.absPath, output.allowedFileRoots ?? [],
      );
      if (!isCurrent()) return;
      if (!file) {
        failures += 1;
        continue;
      }
      if (sentPaths.has(file)) continue;
      sentPaths.add(file);
      const result = await this.sendFile(output.userId, file, link.alt);
      if (!result.ok) failures += 1;
    }
    if (failures > 0 && isCurrent()) {
      await this.sendText(
        output.userId,
        `有 ${failures} 个附件未确认送达。仅支持当前任务目录内的 PDF、Word、XLSX、ZIP、RAR 文件，单个不超过 20 MB，每轮最多 4 个。请先检查钉钉是否已收到附件，再决定是否重试。`,
      );
    }
  }

  async requestTextReply<T>(
    userId: string,
    prompt: string,
    parse: (text: string) => T | null,
    timeoutMs = INTERACTION_TIMEOUT_MS,
    shared?: { result: Promise<T>; decide(value: T): boolean },
  ): Promise<T> {
    if (this.pendingReplies.has(userId)) {
      throw new Error("DINGTALK_INTERACTION_ALREADY_PENDING");
    }
    let resolveReply!: (value: T) => void;
    let rejectReply!: (error: Error) => void;
    const reply = new Promise<T>((resolve, reject) => {
      resolveReply = resolve;
      rejectReply = reject;
    });
    const timer = setTimeout(() => {
      this.pendingReplies.delete(userId);
      rejectReply(new Error("DINGTALK_INTERACTION_TIMEOUT"));
    }, timeoutMs);
    const pending: PendingReply<T> = {
      parse,
      resolve: (value) => { if (shared) shared.decide(value); else resolveReply(value); },
      reject: rejectReply,
      timer,
    };
    this.pendingReplies.set(userId, pending as PendingReply);
    if (shared) void shared.result.then((value) => {
      if (this.pendingReplies.get(userId) === pending) this.pendingReplies.delete(userId);
      clearTimeout(timer);
      resolveReply(value);
    });
    try {
      await this.sendText(userId, prompt);
    } catch (error) {
      if (this.pendingReplies.get(userId) === pending) {
        this.pendingReplies.delete(userId);
      }
      clearTimeout(pending.timer);
      if (shared) return shared.result;
      throw error;
    }
    return reply;
  }

  private async saveAndConnect(
    credentials: Credentials,
  ): Promise<DingTalkPublicState> {
    if (!this.host.secrets.isAvailable()) {
      throw new Error("DINGTALK_SECURE_STORAGE_UNAVAILABLE");
    }

    const lease = this.options.captureOwnership?.(credentials.appKey);
    lease?.assertCurrent();
    const previous = this.readCredentials();
    const previousLease = this.client && this.connectionOwnership?.appKey === previous?.appKey
      ? this.connectionOwnership?.lease : undefined;
    const accountScope = this.host.accountScope;
    const accountToken = accountScope?.capture();
    const isSameAccount = () => this.accountCurrent(accountToken);
    const version = this.connectionVersion + 1;
    const canRollback = () => version === this.connectionVersion && isSameAccount();
    const assertSaveCurrent = () => {
      lease?.assertCurrent();
      if (!canRollback()) throw new Error("DINGTALK_CONNECTION_REPLACED");
    };
    try {
      await this.connect(credentials, false, lease);
      assertSaveCurrent();
      if (!this.writeCredentials(credentials, assertSaveCurrent, canRollback)) {
        throw new Error("DINGTALK_CREDENTIAL_SAVE_FAILED");
      }
      if (previous?.appKey !== credentials.appKey) {
        this.host.secrets.remove(this.key(OWNER_USER_ID_SECRET));
        this.ownerUserId = "";
      }
      return this.getPublicState();
    } catch (error) {
      if (version !== this.connectionVersion) throw error;
      if (previous && isSameAccount() && (!lease || previousLease)) {
        try {
          previousLease?.assertCurrent();
          await this.connect(previous, false, previousLease);
        } catch {
          if (version === this.connectionVersion) {
            void this.stopConnection();
            this.setStatus({ kind: "idle" });
          }
        }
      } else {
        void this.stopConnection();
        this.setStatus({ kind: "idle" });
      }
      throw error;
    }
  }

  private async clearAndDisconnect(): Promise<void> {
    const account = this.host.accountScope?.capture();
    const lease = this.options.captureOwnership?.(this.appKey);
    lease?.assertCurrent();
    const confirmClosed = lease?.reserveCredential?.(null);
    const version = this.connectionVersion + 1;
    await this.stopConnection();
    if (confirmClosed) await this.drain.waitForPrevious();
    if (version !== this.connectionVersion || !this.accountCurrent(account)) throw new Error("DINGTALK_CONNECTION_REPLACED");
    if (confirmClosed) {
      this.drain.start(true);
      confirmClosed();
    }
    lease?.assertCurrent();
    this.host.secrets.remove(this.key(APP_KEY_SECRET));
    lease?.assertCurrent();
    this.host.secrets.remove(this.key(APP_SECRET_SECRET));
    lease?.assertCurrent();
    this.host.secrets.remove(this.key(OWNER_USER_ID_SECRET));
    this.ownerUserId = "";
    this.targetByUserId.clear();
    this.seenMessageIds.clear();
    this.rejectPendingReplies("DINGTALK_CREDENTIALS_CLEARED");
    this.setStatus({ kind: "idle" });
  }

  private async connect(credentials: Credentials, retrying = false, lease = this.options.captureOwnership?.(credentials.appKey), strictStartup = false): Promise<void> {
    this.drain.assertActive();
    lease?.assertCurrent();
    const accountToken = this.host.accountScope?.capture();
    const confirmClosed = lease?.reserveCredential?.(credentials.appKey);
    const version = this.connectionVersion + (retrying ? 0 : 1);
    await this.stopConnection(retrying ? "retry" : "replace");
    if (this.drain.strict || confirmClosed) await this.drain.waitForPrevious();
    this.drain.assertActive();
    if (version !== this.connectionVersion || !this.accountCurrent(accountToken)) throw new Error("DINGTALK_CONNECTION_REPLACED");
    confirmClosed?.();
    let rejectRevocation: ((reason: unknown) => void) | undefined;
    let didRevoke = false;
    const revoke = () => {
      if (version !== this.connectionVersion || didRevoke) return;
      didRevoke = true;
      void this.stopConnection("revoke");
      this.setStatus({ kind: "idle" });
      rejectRevocation?.(lease?.signal.reason);
    };
    lease?.signal.addEventListener("abort", revoke, { once: true });
    this.releaseLeaseListener = () => lease?.signal.removeEventListener("abort", revoke);
    try {
      lease?.assertCurrent();
      const revoked = lease && new Promise<never>((_resolve, reject) => { rejectRevocation = reject; });
      const opening = this.drain.track(this.openConnection(credentials, version, accountToken, lease));
      await (revoked ? Promise.race([opening, revoked]) : opening);
      lease?.assertCurrent();
      if (version !== this.connectionVersion || !this.accountCurrent(accountToken)) throw new Error("DINGTALK_CONNECTION_REPLACED");
      this.connectionRetry.reset();
    } catch (error) {
      if (version !== this.connectionVersion || !this.accountCurrent(accountToken)) throw error;
      try { lease?.assertCurrent(); } catch (revoked) { revoke(); throw revoked; }
      const reason = safeConnectionError(error);
      this.setStatus({ kind: "error", reason });
      const saved = this.readCredentials();
      if (!strictStartup && reason !== "DINGTALK_AUTH_FAILED" && saved?.appKey === credentials.appKey
        && saved?.appSecret === credentials.appSecret) {
        this.scheduleReconnect(credentials, version, accountToken, lease);
      }
      throw error;
    } finally {
      rejectRevocation = undefined;
    }
  }

  private scheduleReconnect(credentials: Credentials, version: number, accountToken: unknown, lease?: DingTalkLease): void {
    this.connectionRetry.schedule(() => {
      if (version !== this.connectionVersion || !this.accountCurrent(accountToken)) return;
      void this.connect(credentials, true, lease).catch(() => undefined);
    });
  }

  private async openConnection(credentials: Credentials, version: number, accountToken: unknown, lease?: DingTalkLease): Promise<void> {
    this.setStatus({ kind: "connecting" });
    const api = new DingTalkApiClient(
      credentials.appKey,
      credentials.appSecret,
      this.options.fetcher,
    );
    try {
      await api.validateCredentials();
    } catch (error) {
      api.close();
      throw createConnectionError(
        isCredentialRejection(error)
          ? "DINGTALK_AUTH_FAILED"
          : "DINGTALK_NETWORK_FAILED",
      );
    }
    if (version !== this.connectionVersion || !this.accountCurrent(accountToken)) {
      api.close();
      throw new Error("DINGTALK_CONNECTION_REPLACED");
    }
    try { lease?.assertCurrent(); } catch (error) { api.close(); throw error; }
    const client = (this.options.clientFactory ?? createDefaultDingTalkStreamClient)(
      credentials,
    );
    this.client = client;
    this.connectionOwnership = lease ? { appKey: credentials.appKey, lease } : undefined;
    const closeAttempt = () => {
      api.close();
      if (this.client !== client && !client.connected) return;
      if (this.client === client) {
        this.client = null;
        this.connectionOwnership = undefined;
      }
      this.drain.retire(client);
    };
    client.config.autoReconnect = false;
    client.registerCallbackListener(TOPIC_ROBOT, (message) => {
      try { lease?.assertCurrent(); } catch { return; }
      if (version !== this.connectionVersion || this.client !== client || !this.accountCurrent(accountToken)) return;
      this.ackDownstream(client, message);
      void this.drain.track(this.acceptDownstream(message, version, accountToken));
    });
    try {
      lease?.assertCurrent();
      await client.connect();
      if (this.drain.strict && client.connected && !client.registered && version === this.connectionVersion) {
        await client.waitForRegistration?.();
        if (!client.registered) throw new Error("DINGTALK_STREAM_CONNECTION_FAILED");
      }
    } catch {
      closeAttempt();
      throw createConnectionError("DINGTALK_STREAM_CONNECTION_FAILED");
    }
    if (version !== this.connectionVersion || !this.accountCurrent(accountToken)) {
      const late = this.client !== client && client.connected;
      closeAttempt();
      if (late && client.connected) client.disconnect();
      throw new Error("DINGTALK_CONNECTION_REPLACED");
    }
    try { lease?.assertCurrent(); } catch (error) {
      closeAttempt();
      throw error;
    }
    if (!client.connected) {
      closeAttempt();
      throw createConnectionError("DINGTALK_STREAM_CONNECTION_FAILED");
    }
    // 仅在当前连接握手成功后开放附件和消息发送。
    this.api = api;
    this.connectionAccount = accountToken;
    this.appKey = credentials.appKey;
    this.setStatus({ kind: "connected", appId: credentials.appKey });
    this.startStatusMonitor(version, credentials, accountToken, lease);
  }

  private async stopConnection(mode: "replace" | "retry" | "revoke" = "replace"): Promise<void> {
    this.releaseLeaseListener?.();
    this.releaseLeaseListener = undefined;
    this.connectionOwnership = undefined;
    if (mode !== "retry") this.connectionRetry.reset();
    if (mode === "replace") this.connectionVersion += 1;
    this.stopStatusMonitor();
    const client = this.client;
    this.client = null;
    this.api?.close();
    this.api = null;
    this.connectionAccount = undefined;
    if (client) this.drain.retire(client);
    if (mode !== "retry") {
      this.targetByUserId.clear();
      this.laneQueues.clear();
      this.seenMessageIds.clear();
      this.rejectPendingReplies("DINGTALK_CONNECTION_REPLACED");
    }
  }

  private startStatusMonitor(version: number, credentials: Credentials, accountToken: unknown, lease?: DingTalkLease): void {
    this.stopStatusMonitor();
    this.statusTimer = setInterval(() => {
      if (version !== this.connectionVersion || !this.client) return;
      try {
        lease?.assertCurrent();
        if (!this.accountCurrent(accountToken)) throw new Error("DINGTALK_CONNECTION_REPLACED");
      } catch {
        void this.stopConnection();
        this.setStatus({ kind: "idle" });
        return;
      }
      if (this.client.connected) {
        if (this.status.kind !== "connected") {
          this.setStatus({ kind: "connected", appId: this.appKey });
        }
      } else {
        if (this.status.kind === "connected") this.setStatus({ kind: "connecting" });
        this.scheduleReconnect(credentials, version, accountToken, lease);
      }
    }, STATUS_POLL_MS);
  }

  private stopStatusMonitor(): void {
    if (this.statusTimer) clearInterval(this.statusTimer);
    this.statusTimer = null;
  }

  private ackDownstream(
    client: DingTalkStreamClient,
    message: DWClientDownStream,
  ): void {
    try {
      client.socketCallBackResponse(message.headers.messageId, {
        success: true,
      });
    } catch (error) {
      this.log.warn(
        `dingtalk callback acknowledgement failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private async acceptDownstream(
    message: DWClientDownStream,
    connectionVersion: number,
    accountToken: unknown,
  ): Promise<void> {
    let raw: unknown;
    try {
      raw = JSON.parse(message.data);
    } catch {
      this.log.warn("dingtalk callback contained invalid JSON");
      return;
    }
    const envelope = parseInboundEnvelope(raw);
    if (!envelope || envelope.robotCode !== this.appKey) return;
    if (this.isDuplicate(envelope.messageId)) return;

    const userId =
      envelope.conversationType === "2"
        ? encodeLaneUserId(envelope.conversationId)
        : envelope.senderId;
    this.rememberTarget(userId, envelope);
    const prior = this.laneQueues.get(userId) ?? Promise.resolve();
    const next = prior
      .catch(() => undefined)
      .then(() =>
        this.runInCapturedAccountScope(accountToken, () =>
          this.processEnvelope(userId, envelope, connectionVersion, accountToken),
        ),
      )
      .catch((error) => {
        this.log.warn(
          `dingtalk inbound processing failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      })
      .finally(() => {
        if (this.laneQueues.get(userId) === next)
          this.laneQueues.delete(userId);
      });
    this.laneQueues.set(userId, next);
    await next;
  }

  private async processEnvelope(
    userId: string,
    envelope: DingTalkInboundEnvelope,
    connectionVersion: number,
    accountToken: unknown,
  ): Promise<void> {
    const scope = this.host.accountScope;
    const isCurrent = () => connectionVersion === this.connectionVersion &&
      (!scope || (accountToken != null && scope.isCurrent(accountToken)));
    if (!isCurrent()) return;
    const isGroup = envelope.conversationType === "2";
    if (!this.ownerUserId) {
      if (isGroup || !this.claimOwner(envelope.senderId)) return;
    }
    if (!isGroup && envelope.senderId !== this.ownerUserId) return;

    const content = parseInboundContent(envelope);
    if (
      content.text &&
      this.tryResolvePendingReply(userId, envelope.senderId, content.text)
    ) {
      return;
    }
    if (isGroup && !envelope.mentioned) return;
    const text = content.text;

    const attachments: IMAttachment[] = [];
    const unsupported = [...content.unsupported];
    for (const downloadCode of content.downloadCodes) {
      const attachment = await this.resolveImage(
        downloadCode,
        connectionVersion,
      ).catch((error) => {
        this.log.warn(
          `dingtalk image download failed: ${error instanceof Error ? error.message : String(error)}`,
        );
        return null;
      });
      if (attachment) attachments.push(attachment);
      else unsupported.push({ type: "picture", label: "图片（下载失败）" });
    }
    if (!isCurrent()) return;
    for (const file of content.files) {
      const isPdf = /\.pdf$/i.test(file.fileName);
      const staged = await this.resolveInboundFile(file, isCurrent).catch(() => {
        this.log.warn("钉钉附件下载或暂存失败");
        return null;
      });
      if (!isCurrent()) {
        await staged?.discard().catch(() => undefined);
        return;
      }
      if (staged) attachments.push(staged.attachment);
      else unsupported.push(file.video
        ? { type: "video", label: "视频（下载失败）" }
        : { type: "file", label: isPdf ? "PDF（下载失败）" : `文件（下载失败）：${file.fileName}` });
    }

    const event: IMMessageEvent = {
      channelName: "dingtalk",
      interactionSource: {
        chatName: typeof envelope.raw.conversationTitle === 'string' ? envelope.raw.conversationTitle : envelope.conversationId,
        senderName: envelope.senderName,
      },
      senderId: userId,
      chatId: envelope.conversationId,
      contextId: this.appKey,
      messageId: envelope.messageId,
      text,
      invoked: isGroup && envelope.mentioned,
      ...(isGroup
        ? {
            speaker: {
              id: envelope.senderId,
              name: envelope.senderName,
              isOwner: envelope.senderId === this.ownerUserId,
            },
          }
        : {}),
      attachments,
      unsupported,
    };
    for (const handler of this.messageHandlers) {
      try {
        handler(event);
      } catch {
        // One consumer must not prevent the remaining subscribers from receiving the message.
      }
    }
  }

  private async resolveInboundFile(
    file: DingTalkInboundFile,
    isCurrent: () => boolean,
  ) {
    const files = this.host.files;
    const media = this.host.media;
    const fetchRemoteImage = media?.fetchRemoteImage?.bind(media);
    if (!files || !fetchRemoteImage || !isCurrent()) return null;
    const isPdf = /\.pdf$/i.test(file.fileName);
    const api = this.requireApi();
    const buffer = isPdf
      ? await api.downloadPdf(file.downloadCode, fetchRemoteImage, isCurrent)
      : await api.downloadFile(file.downloadCode, MAX_DINGTALK_FILE_BYTES, fetchRemoteImage, isCurrent);
    if (!isCurrent()) return null;
    const sanitized = safeFilename(file.fileName, isPdf ? ".pdf" : "");
    const originalName = isPdf && !/\.pdf$/i.test(sanitized) ? `${sanitized}.pdf` : sanitized;
    const staged = await files.stage({ integration: "dingtalk", buffer, fileName: originalName });
    const extension = path.extname(originalName).slice(1).toLowerCase();
    const mimeType = file.video ? `video/${/^[a-z0-9]{1,8}$/.test(extension) ? extension : "mp4"}`
      : isPdf ? "application/pdf" : "application/octet-stream";
    return {
      attachment: { kind: "file", absPath: staged.absPath, originalName, mimeType } satisfies IMAttachment,
      discard: staged.discard,
    };
  }

  private async resolveImage(downloadCode: string, connectionVersion: number) {
    if (connectionVersion !== this.connectionVersion) return null;
    const media = this.host.media;
    if (!media) return null;
    const cached = await media.getCachedImage("dingtalk", downloadCode);
    if (connectionVersion !== this.connectionVersion) return null;
    if (cached) {
      return imageAttachment(cached.absPath, cached.url, cached.mimeType);
    }
    const downloaded = await this.requireApi().downloadImage(
      downloadCode,
      media.fetchRemoteImage
        ? (url, maxBytes) => media.fetchRemoteImage!(url, maxBytes)
        : undefined,
    );
    if (connectionVersion !== this.connectionVersion) return null;
    const stored = await media.cacheImage({
      integration: "dingtalk",
      token: downloadCode,
      buffer: downloaded.buffer,
      mimeType: downloaded.mimeType,
    });
    return imageAttachment(stored.absPath, stored.url, stored.mimeType ?? downloaded.mimeType);
  }

  private tryResolvePendingReply(
    userId: string,
    senderId: string,
    text: string,
  ): boolean {
    const pending = this.pendingReplies.get(userId);
    if (!pending) return false;
    const lane = decodeLaneUserId(userId);
    if (lane && senderId !== this.ownerUserId) return true;
    const value = pending.parse(text);
    if (value === null) return true;
    this.pendingReplies.delete(userId);
    clearTimeout(pending.timer);
    pending.resolve(value);
    return true;
  }

  private claimOwner(senderId: string): boolean {
    if (!this.host.secrets.isAvailable()) return false;
    if (!this.host.secrets.write(this.key(OWNER_USER_ID_SECRET), senderId)) return false;
    this.ownerUserId = senderId;
    if (this.options.ipc !== false) {
      this.host.ipc.broadcast("dingtalkBot:owner-change", {
        ownerUserId: senderId,
      });
    }
    return true;
  }

  private rememberTarget(
    userId: string,
    envelope: DingTalkInboundEnvelope,
  ): void {
    this.targetByUserId.set(userId, {
      kind: envelope.conversationType === "2" ? "group" : "direct",
      id:
        envelope.conversationType === "2"
          ? envelope.conversationId
          : envelope.senderId,
      sessionWebhook: envelope.sessionWebhook,
      sessionWebhookExpiresAt: envelope.sessionWebhookExpiresAt,
    });
  }

  private resolveTarget(userId: string): DingTalkOutboundTarget {
    const cached = this.targetByUserId.get(userId);
    if (cached) return cached;
    const lane = decodeLaneUserId(userId);
    return lane
      ? {
          kind: "group",
          id: lane.conversationId,
          sessionWebhook: null,
          sessionWebhookExpiresAt: null,
        }
      : {
          kind: "direct",
          id: userId,
          sessionWebhook: null,
          sessionWebhookExpiresAt: null,
        };
  }

  private isDuplicate(messageId: string): boolean {
    const now = Date.now();
    for (const [id, seenAt] of this.seenMessageIds) {
      if (now - seenAt > DEDUP_TTL_MS) this.seenMessageIds.delete(id);
    }
    if (this.seenMessageIds.has(messageId)) return true;
    this.seenMessageIds.set(messageId, now);
    while (this.seenMessageIds.size > DEDUP_CAPACITY) {
      const oldest = this.seenMessageIds.keys().next().value;
      if (!oldest) break;
      this.seenMessageIds.delete(oldest);
    }
    return false;
  }

  private setStatus(status: IMStatus): void {
    this.status = status;
    if (this.options.ipc !== false) {
      this.host.ipc.broadcast("dingtalkBot:status-change", { status });
    }
    for (const handler of this.statusHandlers) {
      try {
        handler(status);
      } catch {
        // Status fan-out is best effort.
      }
    }
  }

  private readCredentials(): Credentials | null {
    const appKey = this.host.secrets.read(this.key(APP_KEY_SECRET))?.trim() ?? "";
    const appSecret = this.host.secrets.read(this.key(APP_SECRET_SECRET))?.trim() ?? "";
    return appKey && appSecret ? { appKey, appSecret } : null;
  }

  private writeCredentials(credentials: Credentials, assertCurrent: () => void, canRollback: () => boolean): boolean {
    const appKey = this.key(APP_KEY_SECRET);
    const secretKey = this.key(APP_SECRET_SECRET);
    const previousKey = this.host.secrets.read(appKey);
    const previousSecret = this.host.secrets.read(secretKey);
    let writingSecret = false;
    let saved = false;
    try {
      const wroteKey = this.host.secrets.write(appKey, credentials.appKey);
      assertCurrent();
      if (!wroteKey) return false;
      writingSecret = true;
      const written = this.host.secrets.write(secretKey, credentials.appSecret);
      assertCurrent();
      saved = written;
      return saved;
    } finally {
      if (!saved && canRollback()) {
        this.restoreSecret(appKey, credentials.appKey, previousKey);
        if (writingSecret && canRollback()) this.restoreSecret(secretKey, credentials.appSecret, previousSecret);
      }
    }
  }

  private restoreSecret(key: string, attempted: string, value: string | null): void {
    if (attempted === value || this.host.secrets.read(key) !== attempted) return;
    if (value === null) this.host.secrets.remove(key);
    else this.host.secrets.write(key, value);
  }

  private requireApi(): DingTalkApiClient {
    if (!this.api) throw new Error("DINGTALK_NOT_CONNECTED");
    return this.api;
  }

  private rejectPendingReplies(code: string): void {
    for (const pending of this.pendingReplies.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error(code));
    }
    this.pendingReplies.clear();
  }

  private accountCurrent(token: unknown): boolean {
    const scope = this.host.accountScope;
    return !scope || (token != null && scope.isCurrent(token));
  }

  private async runInAccountScope<T>(operation: () => Promise<T>): Promise<T> {
    const scope = this.host.accountScope;
    if (!scope) return operation();
    const token = scope.capture();
    if (token === null)
      throw new Error("[IM_NOT_READY] IM account is not active");
    return scope.run(token, operation);
  }

  private async runInCapturedAccountScope<T>(
    token: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    const scope = this.host.accountScope;
    if (!scope) return operation();
    if (token === null || !scope.isCurrent(token)) {
      throw new Error("[IM_NOT_READY] IM account changed");
    }
    return scope.run(token, operation);
  }
}

export function createDingTalkIM(
  host: IMHost,
  options?: DingTalkIMOptions,
): DingTalkIM {
  return new DingTalkIM(host, options);
}

// SDK 的 connect 会先等待接入地址，期间若已停用，禁止迟到的结果重新打开连接。
class ClosingDWClient extends DWClient {
  private readonly stopSignal = new AbortController();
  private attemptedSocket = false;

  override _connect(): Promise<void> {
    if (this.stopSignal.signal.aborted) return Promise.reject(new Error("DINGTALK_CONNECTION_REPLACED"));
    this.attemptedSocket = true;
    return super._connect();
  }

  override onSystem(message: DWClientDownStream) {
    super.onSystem(message);
    if (this.registered) this.emit("registered-for-handover");
  }

  async waitForRegistration() {
    if (!this.registered) await once(this, "registered-for-handover", {
      signal: AbortSignal.any([this.stopSignal.signal, AbortSignal.timeout(15_000)]),
    });
  }

  async disconnectAndWait() {
    this.stopSignal.abort();
    this.config.autoReconnect = false;
    const socket = Reflect.get(this, "socket");
    if (!socket) {
      this.disconnect();
      if (this.attemptedSocket) throw new Error("IM_TRANSPORT_CLOSE_UNCONFIRMED");
      return;
    }
    await Promise.all([socketClosed(socket), (async () => this.disconnect())()]);
  }
}

export function createDefaultDingTalkStreamClient(credentials: Credentials): DingTalkStreamClient {
  return new ClosingDWClient({
    clientId: credentials.appKey,
    clientSecret: credentials.appSecret,
    keepAlive: true,
    debug: false,
  });
}

function chunkText(text: string): string[] {
  const normalized = text.trim();
  const chunks: string[] = [];
  let remaining = normalized;
  while (remaining.length > OUTBOUND_CHUNK_SIZE) {
    let splitAt = remaining.lastIndexOf("\n", OUTBOUND_CHUNK_SIZE);
    if (splitAt < OUTBOUND_CHUNK_SIZE / 2) splitAt = OUTBOUND_CHUNK_SIZE;
    if (
      splitAt > 0 &&
      /[\uD800-\uDBFF]/.test(remaining[splitAt - 1] ?? "") &&
      /[\uDC00-\uDFFF]/.test(remaining[splitAt] ?? "")
    ) {
      splitAt -= 1;
    }
    chunks.push(remaining.slice(0, splitAt));
    remaining = remaining.slice(splitAt).replace(/^\n+/, "");
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function hasSupportedMarkdown(text: string): boolean {
  return (
    /^[ \t]{0,3}(?:#{1,6}|>|[-+*]|\d+\.)[ \t]+\S/m.test(text) ||
    /(\*\*|__)(?=\S).+?\1/.test(text) ||
    /(?:^|\s)(?:\*[^*\s][^*\n]*\*|_[^_\s][^_\n]*_)/.test(text) ||
    /(?<![!\\])\[[^[\]\r\n]{1,512}\]\(https?:\/\/[^\s)]{1,2048}\)/.test(text)
  );
}

// Residual image references stay literal. Uploaded images already use the
// guarded native-image path; no Markdown parsing is needed for this boundary.
function hasUnuploadedImage(text: string): boolean {
  return /!\[|<(?:[\w-]+:)?(?:img|image)\b/i.test(text);
}

function chunkMarkdownText(text: string): string[] | null {
  if (hasUnuploadedImage(text)) return null;
  const maxChunks = Math.max(2, Math.ceil(text.length / OUTBOUND_CHUNK_SIZE) * 2);
  // At the cap, reject every candidate so the shared splitter stops and
  // returns its unsplit remainder instead of materializing more parts.
  const chunks = splitMarkdownForCards(text, (chunk, index) =>
    index < maxChunks && chunk.length <= OUTBOUND_CHUNK_SIZE);
  // Validate all parts before sending any of them. The shared splitter returns
  // an unsplittable remainder for its caller to handle.
  return chunks.length <= maxChunks && chunks.every((chunk) =>
    chunk.length <= OUTBOUND_CHUNK_SIZE && !hasUnuploadedImage(chunk)) ? chunks : null;
}

function safeConnectionError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  for (const code of CONNECTION_ERROR_CODES) {
    if (message.startsWith(`[${code}]`)) return code;
  }
  return "DINGTALK_CONNECTION_ERROR";
}

function createConnectionError(code: DingTalkConnectionErrorCode): Error {
  return new Error(`[${code}] ${code}`);
}

function isCredentialRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    /\bHTTP (?:400|401|403)\b/.test(message) ||
    message === "dingtalk API request returned an error" ||
    message === "dingtalk access token response is invalid"
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
