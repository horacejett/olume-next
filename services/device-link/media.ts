/**
 * 账户鉴权适配；字节存储/签名/Range 直接使用固定 v121 的原 MediaStore。
 * 来源、许可证、客户端差异及宿主接线见 docs/upstream-account-media-2026-11-02.md。
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdir, readdir } from "node:fs/promises";
import { ServerResponse, type IncomingMessage } from "node:http";
import path from "node:path";
import {
  BLOB_PATH_PREFIX,
  DEFAULT_MEDIA_LIMITS,
  MediaStore,
  type PresignPutInput,
} from "../../packages/device-link-relay/src/media.ts";
import { RelayError } from "../../packages/device-link-relay/src/errors.ts";
import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";
import { deviceKey, ownerKey } from "./directory.ts";

export interface AccountMediaOptions {
  /** 作用域媒体在最终副作用及每块传输前同步复核；未配置时保留普通账户合同。 */
  isCurrent?(token: string, principal: Readonly<CloudPrincipal>): boolean;
  publicBaseUrl: string;
  /** 仅本地合成验证允许回环 HTTP。 */
  allowLoopback?: boolean;
  maxObjectBytes?: number;
  maxOwnerBytes?: number;
  maxTotalBytes?: number;
  objectTtlMs?: number;
  urlTtlMs?: number;
  /** 可注入合成时钟，不改变账户层的真实过期校验。 */
  now?: () => number;
}
interface Bucket {
  store: MediaStore;
  ready: Promise<void>;
  deleting: Map<string, Promise<void>>;
  sweep?: Promise<void>;
}
interface Ticket {
  token: string;
  principal: CloudPrincipal;
  bucket: Bucket;
  key: string;
  op: "put" | "get";
  expiresAt: number;
  started: boolean;
  committed: boolean;
}
interface Transfer {
  ticket: Ticket;
  request: IncomingMessage;
  response: ServerResponse;
  canceled: boolean;
  done: Promise<void>;
}
const MAX_OWNERS = 128;
const MAX_TICKETS = 4096;
const MAX_TRANSFERS = 128;
const SWEEP_INTERVAL_MS = 60_000;

function positive(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1)
    throw new Error("媒体预算必须为正整数");
  return value;
}
function publicOrigin(options: AccountMediaOptions): string {
  const url = new URL(options.publicBaseUrl);
  const loopback =
    options.allowLoopback &&
    url.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  if (
    (!loopback && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error("媒体公共地址必须是无路径和凭据的 HTTPS origin");
  }
  return url.origin;
}
function forbidden(): RelayError {
  return new RelayError("FORBIDDEN", "invalid or expired media link");
}

export class AccountMedia {
  private readonly origin: string;
  private readonly now: () => number;
  private readonly limits;
  private readonly maxTotalBytes: number;
  private readonly buckets = new Map<string, Bucket>();
  private readonly tickets = new Map<string, Ticket>();
  private readonly transfers = new Set<Transfer>();
  private readonly ready: Promise<void>;
  private maintenance: Promise<void> | undefined;
  private lastSweep = 0;
  private pendingBlobs = 0;
  private stopped = false;

  constructor(
    private readonly directory: string,
    private readonly options: AccountMediaOptions,
    private readonly authenticate: CloudAuthenticate,
  ) {
    if (!path.isAbsolute(directory))
      throw new Error("媒体目录必须使用绝对路径");
    this.origin = publicOrigin(options);
    this.now = options.now ?? Date.now;
    this.limits = {
      maxObjectBytes: positive(
        options.maxObjectBytes ?? DEFAULT_MEDIA_LIMITS.maxObjectBytes,
      ),
      maxTotalBytes: positive(
        options.maxOwnerBytes ?? DEFAULT_MEDIA_LIMITS.maxObjectBytes,
      ),
      objectTtlMs: positive(
        options.objectTtlMs ?? DEFAULT_MEDIA_LIMITS.objectTtlMs,
      ),
      urlTtlMs: positive(options.urlTtlMs ?? 5 * 60_000),
    };
    this.maxTotalBytes = positive(
      options.maxTotalBytes ?? DEFAULT_MEDIA_LIMITS.maxTotalBytes,
    );
    this.ready = this.initialize();
    // 失败由请求/关闭消费；不能在首个请求到达前产生未处理拒绝。
    void this.ready.catch(() => undefined);
  }

  private async initialize(): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    const entries = await readdir(this.directory, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory() && /^[a-f0-9]{64}$/.test(entry.name))
        this.createBucket(entry.name);
    }
    await Promise.all([...this.buckets.values()].map((bucket) => bucket.ready));
  }
  private createBucket(id: string): Bucket {
    if (this.buckets.size >= MAX_OWNERS)
      throw new RelayError("QUOTA_EXCEEDED", "media owner capacity reached");
    const store = new MediaStore(
      path.join(this.directory, id),
      randomBytes(32).toString("hex"),
      this.limits,
      this.now,
    );
    const bucket: Bucket = { store, ready: store.init(), deleting: new Map() };
    void bucket.ready.catch(() => undefined);
    this.buckets.set(id, bucket);
    return bucket;
  }
  private async bucket(principal: CloudPrincipal): Promise<Bucket> {
    await this.ready;
    if (this.stopped) throw forbidden();
    const id = createHash("sha256").update(ownerKey(principal)).digest("hex");
    const bucket = this.buckets.get(id) ?? this.createBucket(id);
    await bucket.ready;
    return bucket;
  }
  private async current(
    token: string,
    original: CloudPrincipal,
  ): Promise<CloudPrincipal> {
    const principal = await this.authenticate(token);
    if (
      this.stopped ||
      principal.expiresAt <= this.now() ||
      deviceKey(principal) !== deviceKey(original) ||
      principal.sessionId !== original.sessionId
    )
      throw forbidden();
    return principal;
  }
  private assertCurrent(token: string, principal: CloudPrincipal): void {
    if (this.stopped || principal.expiresAt <= this.now()) throw forbidden();
    if (!this.options.isCurrent) return;
    try {
      if (this.options.isCurrent(token, principal) !== true) throw forbidden();
    } catch {
      throw forbidden();
    }
  }
  private mint(
    url: string,
    ticket: Omit<Ticket, "expiresAt" | "started" | "committed">,
  ): { url: string; expiresAt: string } {
    if (this.tickets.size >= MAX_TICKETS)
      throw new RelayError("RATE_LIMITED", "too many media links");
    const expiresAt = Math.min(
      ticket.principal.expiresAt,
      this.now() + this.limits.urlTtlMs,
    );
    const id = randomBytes(32).toString("base64url");
    this.tickets.set(id, {
      ...ticket,
      expiresAt,
      started: false,
      committed: false,
    });
    const signed = new URL(url);
    signed.searchParams.set("ticket", id);
    return { url: signed.href, expiresAt: new Date(expiresAt).toISOString() };
  }
  async presignPut(
    token: string,
    identity: CloudPrincipal,
    input: PresignPutInput,
  ) {
    const bucket = await this.bucket(identity);
    const principal = await this.current(token, identity);
    if (this.tickets.size >= MAX_TICKETS)
      throw new RelayError("RATE_LIMITED", "too many media links");
    const used = [...this.buckets.values()].reduce(
      (total, entry) =>
        total + entry.store.stats.usedBytes + entry.store.stats.reservedBytes,
      0,
    );
    // 预约与总预算检查之间没有 await，不会让并发请求超卖。
    if (
      typeof input.size === "number" &&
      used + input.size > this.maxTotalBytes
    )
      throw new RelayError("QUOTA_EXCEEDED", "media storage is full");
    this.assertCurrent(token, principal);
    const result = bucket.store.presignPut(input, this.origin);
    const link = this.mint(result.putUrl, {
      token,
      principal,
      bucket,
      key: result.key,
      op: "put",
    });
    return { key: result.key, putUrl: link.url, expiresAt: link.expiresAt };
  }
  async presignGet(token: string, identity: CloudPrincipal, key: unknown) {
    const bucket = await this.bucket(identity);
    const result = await bucket.store.presignGet(key, this.origin);
    const principal = await this.current(token, identity);
    if (
      typeof key !== "string" ||
      bucket.deleting.has(key) ||
      [...this.transfers].some(
        (transfer) =>
          transfer.ticket.bucket === bucket &&
          transfer.ticket.key === key &&
          transfer.ticket.op === "put" &&
          !transfer.ticket.committed,
      )
    )
      throw new RelayError("NOT_FOUND", "media object not found");
    this.assertCurrent(token, principal);
    const link = this.mint(result.getUrl, {
      token,
      principal,
      bucket,
      key,
      op: "get",
    });
    return { getUrl: link.url, expiresAt: link.expiresAt };
  }
  async delete(
    token: string,
    identity: CloudPrincipal,
    key: unknown,
  ): Promise<void> {
    const bucket = await this.bucket(identity);
    const principal = await this.current(token, identity);
    this.assertCurrent(token, principal);
    if (typeof key !== "string")
      throw new RelayError("BAD_REQUEST", "invalid key");
    const existing = bucket.deleting.get(key);
    if (existing) return existing;
    const deleting = this.remove(
      bucket,
      key,
      this.options.isCurrent
        ? () => this.assertCurrent(token, principal)
        : undefined,
    ).finally(() => bucket.deleting.delete(key));
    bucket.deleting.set(key, deleting);
    return deleting;
  }
  private async remove(
    bucket: Bucket,
    key: string,
    assertCurrent?: () => void,
  ): Promise<void> {
    for (const [id, ticket] of this.tickets)
      if (ticket.bucket === bucket && ticket.key === key)
        this.tickets.delete(id);
    const active = [...this.transfers].filter(
      (transfer) =>
        transfer.ticket.bucket === bucket && transfer.ticket.key === key,
    );
    for (const transfer of active) this.cancel(transfer);
    await Promise.all(active.map((transfer) => transfer.done));
    assertCurrent?.();
    await bucket.store.delete(key, assertCurrent);
  }
  private cancel(transfer: Transfer): void {
    // 维护鉴权可能晚于传输完成；迟到结果不能撤回已经确认成功的对象。
    if (!this.transfers.has(transfer) || transfer.ticket.committed) return;
    transfer.canceled = true;
    transfer.request.destroy();
    transfer.response.destroy();
  }
  async handleBlob(
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> {
    this.pendingBlobs++;
    try {
      // 慢认证阶段也占预算，不能等验证成功后才计入并发。
      if (this.pendingBlobs > MAX_TRANSFERS)
        throw new RelayError("RATE_LIMITED", "too many media transfers");
      const url = new URL(request.url ?? "/", this.origin);
      const ticket = this.tickets.get(url.searchParams.get("ticket") ?? "");
      const methods = ticket?.op === "put" ? ["PUT"] : ["GET", "HEAD"];
      if (
        !ticket ||
        ticket.expiresAt <= this.now() ||
        !methods.includes(request.method ?? "") ||
        url.pathname !== BLOB_PATH_PREFIX + ticket.key
      )
        throw forbidden();
      // 裸 URL 只是签发会话的能力票据；每次传输都重新验证账户事实。
      do {
        if (ticket.bucket.sweep) await ticket.bucket.sweep;
        try {
          await this.current(ticket.token, ticket.principal);
        } catch {
          throw forbidden();
        }
      } while (ticket.bucket.sweep);
      if (
        this.tickets.get(url.searchParams.get("ticket") ?? "") !== ticket ||
        ticket.expiresAt <= this.now() ||
        ticket.bucket.deleting.has(ticket.key) ||
        request.destroyed
      )
        throw forbidden();
      if (
        ticket.op === "put" &&
        (ticket.committed ||
          [...this.transfers].some(
            (transfer) =>
              transfer.ticket.bucket === ticket.bucket &&
              transfer.ticket.key === ticket.key &&
              transfer.ticket.op === "put",
          ))
      )
        throw new RelayError("CONFLICT", "media upload is already running");
      this.assertCurrent(ticket.token, ticket.principal);
      await this.runTransfer(ticket, request, response, url);
    } catch (error) {
      if (response.destroyed) return;
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const relayError =
        error instanceof RelayError
          ? error
          : new RelayError("INTERNAL", "media request failed");
      if (!request.complete) response.shouldKeepAlive = false;
      response.writeHead(relayError.status, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      response.end(
        JSON.stringify({
          error: { code: relayError.code, message: relayError.code },
        }),
      );
    } finally {
      this.pendingBlobs--;
    }
  }
  private async runTransfer(
    ticket: Ticket,
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
  ): Promise<void> {
    ticket.started = true;
    let resolveDone!: () => void;
    const transfer: Transfer = {
      ticket,
      request,
      response,
      canceled: false,
      done: new Promise<void>((resolve) => {
        resolveDone = resolve;
      }),
    };
    this.transfers.add(transfer);
    response.setHeader("Cache-Control", "no-store");
    // 原内核 PUT 只有零长度成功响应；先接到无 socket 的响应对象，避免提前发出 200。
    const storeResponse =
      ticket.op === "put" ? new ServerResponse(request) : response;
    try {
      await ticket.bucket.store.handleBlobRequest(
        request,
        storeResponse,
        url,
        this.options.isCurrent
          ? () => this.assertCurrent(ticket.token, ticket.principal)
          : undefined,
      );
      if (ticket.op === "put") {
        try {
          await this.current(ticket.token, ticket.principal);
        } catch {
          throw forbidden();
        }
        if (
          transfer.canceled ||
          response.destroyed ||
          ticket.expiresAt <= this.now()
        )
          throw forbidden();
        // 最终鉴权、提交标记和真实响应之间没有 await，停机只能取消尚未提交的传输。
        this.assertCurrent(ticket.token, ticket.principal);
        ticket.committed = true;
        response.writeHead(storeResponse.statusCode, { "Content-Length": "0" });
        response.end();
      }
    } catch (error) {
      if (
        ticket.op === "put" &&
        storeResponse.writableEnded &&
        !ticket.committed
      )
        transfer.canceled = true;
      throw error;
    } finally {
      if (storeResponse !== response) storeResponse.destroy();
      // 取消可能发生在字节读完、metadata 写入之前；等内核收尾后再次删除。
      try {
        if (transfer.canceled && ticket.op === "put")
          await ticket.bucket.store.delete(ticket.key);
      } finally {
        this.transfers.delete(transfer);
        resolveDone();
      }
    }
  }
  maintain(): void {
    if (this.stopped || this.maintenance) return;
    this.maintenance = this.maintainOnce()
      .catch(() => {
        // 固定消息，不能把签名 URL/令牌或底层异常内容写入日志。
        console.warn("账户媒体清理失败");
      })
      .finally(() => {
        this.maintenance = undefined;
      });
  }
  private async maintainOnce(): Promise<void> {
    await this.ready;
    for (const [id, ticket] of this.tickets) {
      if (ticket.expiresAt > this.now()) continue;
      this.tickets.delete(id);
      if (ticket.op === "put" && !ticket.started)
        await ticket.bucket.store.delete(ticket.key);
    }
    await Promise.all(
      [...this.transfers].map(async (transfer) => {
        try {
          if (transfer.ticket.expiresAt <= this.now()) throw forbidden();
          await this.current(transfer.ticket.token, transfer.ticket.principal);
        } catch {
          this.cancel(transfer);
        }
      }),
    );
    if (this.now() - this.lastSweep < SWEEP_INTERVAL_MS || this.stopped) return;
    this.lastSweep = this.now();
    for (const bucket of this.buckets.values()) {
      await bucket.ready;
      // 避免原 sweep 的目录快照把正在提交 metadata 的对象当作孤儿。
      if (
        ![...this.transfers].some(
          (transfer) =>
            transfer.ticket.bucket === bucket && transfer.ticket.op === "put",
        )
      ) {
        bucket.sweep = bucket.store.sweep().finally(() => {
          bucket.sweep = undefined;
        });
        await bucket.sweep;
      }
    }
  }
  async close(): Promise<void> {
    this.stopped = true;
    this.tickets.clear();
    for (const transfer of this.transfers) this.cancel(transfer);
    await Promise.allSettled([
      this.ready,
      ...[...this.buckets.values()].map((bucket) => bucket.ready),
      ...[...this.transfers].map((transfer) => transfer.done),
      ...[...this.buckets.values()].flatMap((bucket) => [
        ...bucket.deleting.values(),
      ]),
      this.maintenance,
    ]);
  }
}
