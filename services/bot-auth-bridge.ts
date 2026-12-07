import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { z } from "zod";
import { ServiceError } from "../apps/account-service/src/contracts.ts";
import type { CloudAccountAuthorization, CloudAuthenticate, CloudPrincipal, CloudReadAccountProfile } from "./cloud-contract.ts";

export const BOT_AUTH_BRIDGE_PORT = 8792;
export const BOT_AUTH_MAX_OWNER_KEYS = 2048;
const endpoint = "/internal/bot-auth";
const maxRequestBytes = 160 * 1024;
const maxReplyBytes = 384 * 1024;
const defaultTimeoutMs = 2000;

const tokenSchema = z.string().min(1).max(8192).regex(/^\S+$/);
const idSchema = z.string().min(1).max(512);
const ownerKeySchema = z.string().regex(/^[0-9a-f]{64}$/);
const ownerKeysSchema = z.array(ownerKeySchema).max(BOT_AUTH_MAX_OWNER_KEYS)
  .refine(keys => new Set(keys).size === keys.length);
const regionSchema = z.enum(["cn", "global"]);
const principalSchema = z.object({ ownerId: idSchema, sessionId: idSchema, deviceId: idSchema,
  region: regionSchema, expiresAt: z.int().positive() });
const profileSchema = z.object({ ownerId: idSchema, region: regionSchema,
  displayName: z.string().max(1024), avatarUrl: z.string().max(8192).nullable() });
const authorizationSchema = z.object({ ownerKey: ownerKeySchema,
  access: z.object({ active: z.boolean(), generation: z.int().nonnegative() }).nullable() });
const identityReplySchema = z.object({ principal: principalSchema });
const healthReplySchema = z.strictObject({ ready: z.literal(true) });
const unauthorizedReplySchema = z.object({ error: z.object({ code: z.literal("UNAUTHORIZED") }) });
const profileReplySchema = identityReplySchema.extend({ profile: profileSchema });
const homeReplySchema = identityReplySchema.extend({ eligible: z.boolean() });
const authorizationReplySchema = identityReplySchema.extend({
  authorizations: z.array(authorizationSchema).max(BOT_AUTH_MAX_OWNER_KEYS),
});
const requestSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("check") }),
  z.strictObject({ kind: z.literal("identity"), token: tokenSchema }),
  z.strictObject({ kind: z.literal("profile"), token: tokenSchema }),
  z.strictObject({ kind: z.literal("home"), token: tokenSchema, deviceId: idSchema }),
  z.strictObject({ kind: z.literal("authorizations"), token: tokenSchema, ownerKeys: ownerKeysSchema }),
]);
type BridgeRequest = z.infer<typeof requestSchema>;
export type BotAuthorizationSnapshot = z.infer<typeof authorizationReplySchema>;

export interface BotAuthBridgeOptions {
  key: string;
  /** 正式端口固定为 8792；测试可绑定回环空闲端口。 */
  port?: number;
  timeoutMs?: number;
  maxConcurrent?: number;
  authenticate: CloudAuthenticate;
  readAccountProfile: CloudReadAccountProfile;
  readAccountAuthorizations(principal: CloudPrincipal, ownerKeys: readonly string[]): Array<{
    ownerKey: string; access: CloudAccountAuthorization | null;
  }>;
  canUseHomeDevice(principal: CloudPrincipal, deviceId: string): Promise<boolean>;
}

export class BotAuthBridgeError extends Error {
  constructor(readonly status: 401 | 503) {
    super(status === 401 ? "BOT_AUTH_UNAUTHORIZED" : "BOT_AUTH_UNAVAILABLE");
  }
}

class InvalidBridgeRequest extends Error {}

function checkConfiguration(key: string, port: number, timeoutMs: number, allowEphemeral: boolean) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(key) || Buffer.from(key, "base64url").toString("base64url") !== key ||
      !Number.isInteger(port) || port < (allowEphemeral ? 0 : 1) || port > 65_535 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 10_000)
    throw new Error("BOT_AUTH_BRIDGE_CONFIGURATION_INVALID");
}

function checkedPrincipal(input: unknown): CloudPrincipal {
  const principal = principalSchema.parse(input);
  if (principal.expiresAt <= Date.now()) throw new BotAuthBridgeError(401);
  return principal;
}

function requireSameIdentity(expected: CloudPrincipal, actual: CloudPrincipal) {
  if (expected.ownerId !== actual.ownerId || expected.region !== actual.region ||
      expected.sessionId !== actual.sessionId || expected.deviceId !== actual.deviceId)
    throw new BotAuthBridgeError(401);
}

function prepareReply(response: ServerResponse, status: number, content: unknown) {
  if (response.destroyed || response.headersSent || response.writableEnded) return;
  response.shouldKeepAlive = false;
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", Connection: "close" });
  response.end(JSON.stringify(content));
}

function rejectRequest(response: ServerResponse, status: 401 | 503) {
  prepareReply(response, status, { error: { code: status === 401 ? "UNAUTHORIZED" : "SERVICE_UNAVAILABLE" } });
}

function rejectBridgeAdmission(response: ServerResponse) {
  prepareReply(response, 401, { error: { code: "BRIDGE_UNAUTHORIZED" } });
}

async function readInput(request: IncomingMessage, signal: AbortSignal): Promise<BridgeRequest> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    signal.throwIfAborted();
    bytes += chunk.length;
    if (bytes > maxRequestBytes) throw new InvalidBridgeRequest();
    chunks.push(chunk);
  }
  try {
    return requestSchema.parse(JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")));
  } catch {
    throw new InvalidBridgeRequest();
  }
}

/** BOT 专用的回环桥。每次读取重验真实 bearer，只输出业务需要的白名单视图。 */
export async function startBotAuthBridge(options: BotAuthBridgeOptions) {
  const port = options.port ?? BOT_AUTH_BRIDGE_PORT;
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs;
  const maxConcurrent = options.maxConcurrent ?? 24;
  checkConfiguration(options.key, port, timeoutMs, true);
  if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 64)
    throw new Error("BOT_AUTH_BRIDGE_CONFIGURATION_INVALID");
  const key = Buffer.from(options.key, "ascii");
  const active = new Map<AbortController, ReturnType<typeof setTimeout>>();
  let closing = false;
  let expectedHost: string;

  async function resolveGrant(input: BridgeRequest, signal: AbortSignal) {
    if (input.kind === "check") return { ready: true };
    const identify = async () => {
      const principal = checkedPrincipal(await options.authenticate(input.token));
      signal.throwIfAborted();
      return principal;
    };
    const principal = await identify();
    switch (input.kind) {
      case "identity":
        return { principal };
      case "authorizations": {
        // 账户宿主在同一个同步快照上复核调用会话与批量代次。
        const reply = authorizationReplySchema.parse({ principal,
          authorizations: options.readAccountAuthorizations(principal, input.ownerKeys) });
        if (reply.authorizations.length !== input.ownerKeys.length ||
            reply.authorizations.some((row, index) => row.ownerKey !== input.ownerKeys[index]))
          throw new BotAuthBridgeError(503);
        return reply;
      }
      case "profile": {
        const profile = profileSchema.parse(await options.readAccountProfile(principal));
        signal.throwIfAborted();
        if (profile.ownerId !== principal.ownerId || profile.region !== principal.region)
          throw new BotAuthBridgeError(401);
        const latest = await identify();
        requireSameIdentity(principal, latest);
        return { principal: latest, profile };
      }
      case "home": {
        const eligible = z.boolean().parse(await options.canUseHomeDevice(principal, input.deviceId));
        signal.throwIfAborted();
        const latest = await identify();
        requireSameIdentity(principal, latest);
        return { principal: latest, eligible };
      }
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    const supplied = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
    const authorizationCount = request.rawHeaders.filter((header, index) =>
      index % 2 === 0 && header.toLowerCase() === "authorization").length;
    if (request.socket.remoteAddress !== "127.0.0.1" || request.headers.host !== expectedHost ||
        request.method !== "POST" || request.url !== endpoint || request.headers["content-encoding"] ||
        request.headers["content-type"] !== "application/json" || authorizationCount !== 1 ||
        !supplied || !timingSafeEqual(Buffer.from(supplied, "ascii"), key) ||
        Number(request.headers["content-length"]) > maxRequestBytes) {
      rejectBridgeAdmission(response);
      return;
    }
    if (closing || active.size >= maxConcurrent) {
      rejectRequest(response, 503);
      return;
    }
    const lifetime = new AbortController();
    const deadline = performance.now() + timeoutMs;
    const cancel = () => lifetime.abort();
    const disconnected = () => { if (!response.writableFinished) cancel(); };
    request.once("aborted", cancel);
    response.once("close", disconnected);
    const timer = setTimeout(() => {
      cancel();
      response.once("finish", () => request.destroy());
      rejectRequest(response, 503);
    }, timeoutMs);
    timer.unref();
    active.set(lifetime, timer);
    try {
      const input = await readInput(request, lifetime.signal);
      if (performance.now() >= deadline) cancel();
      lifetime.signal.throwIfAborted();
      const reply = await resolveGrant(input, lifetime.signal);
      if (performance.now() >= deadline) cancel();
      lifetime.signal.throwIfAborted();
      prepareReply(response, 200, reply);
    } catch (error) {
      const unauthorized = (error instanceof ServiceError || error instanceof BotAuthBridgeError) && error.status === 401;
      if (lifetime.signal.aborted) rejectRequest(response, 503);
      else if (error instanceof InvalidBridgeRequest) rejectBridgeAdmission(response);
      else rejectRequest(response, unauthorized ? 401 : 503);
    } finally {
      clearTimeout(timer);
      request.off("aborted", cancel);
      response.off("close", disconnected);
      // 调用超时后如果底层尚未退出，继续占据并发槽直到这里释放。
      active.delete(lifetime);
    }
  }

  const server = createServer({ maxHeaderSize: 4096, headersTimeout: Math.min(timeoutMs, 2000),
    requestTimeout: Math.max(timeoutMs, 1000), connectionsCheckingInterval: Math.min(timeoutMs, 250) },
  (request, response) => { void handle(request, response); });
  server.maxConnections = Math.max(16, maxConcurrent * 2);
  server.keepAliveTimeout = 1000;
  server.maxHeadersCount = 20;
  server.listen(port, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("BOT_AUTH_BRIDGE_LISTEN_FAILED");
    expectedHost = `127.0.0.1:${address.port}`;
  } catch (error) {
    server.close();
    throw error;
  }
  let closed: Promise<void> | undefined;
  return { server, close() {
    return closed ??= (async () => {
      closing = true;
      for (const [lifetime, timer] of active) { clearTimeout(timer); lifetime.abort(); }
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    })();
  } };
}

async function readReply(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw new BotAuthBridgeError(503);
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxReplyBytes) throw new BotAuthBridgeError(503);
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks, bytes).toString("utf8")) as unknown;
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

export function createBotAuthClient({ key, port = BOT_AUTH_BRIDGE_PORT, timeoutMs = defaultTimeoutMs }: {
  key: string; port?: number; timeoutMs?: number;
}) {
  checkConfiguration(key, port, timeoutMs, false);
  const base = `http://127.0.0.1:${port}${endpoint}`;
  const tokens = new WeakMap<CloudPrincipal, string>();
  function tokenFor(principal: CloudPrincipal) {
    const token = tokens.get(principal);
    if (!token || principal.expiresAt <= Date.now()) throw new BotAuthBridgeError(401);
    return token;
  }
  async function call<T>(input: BridgeRequest, schema: z.ZodType<T>): Promise<T> {
    try {
      const response = await fetch(base, { method: "POST", redirect: "error",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(requestSchema.parse(input)), signal: AbortSignal.timeout(timeoutMs) });
      if (Number(response.headers.get("content-length")) > maxReplyBytes) {
        await response.body?.cancel();
        throw new BotAuthBridgeError(503);
      }
      const body = await readReply(response);
      if (response.status === 401 && unauthorizedReplySchema.safeParse(body).success)
        throw new BotAuthBridgeError(401);
      if (response.status !== 200) throw new BotAuthBridgeError(503);
      return schema.parse(body);
    } catch (error) {
      throw error instanceof BotAuthBridgeError ? error : new BotAuthBridgeError(503);
    }
  }
  function remember(principal: CloudPrincipal, token: string) {
    const current = checkedPrincipal(principal);
    tokens.set(current, token);
    return current;
  }
  return {
    async check(): Promise<void> { await call({ kind: "check" }, healthReplySchema); },
    async authenticate(token: string): Promise<CloudPrincipal> {
      const { principal } = await call({ kind: "identity", token }, identityReplySchema);
      return remember(principal, token);
    },
    async readAccountProfile(principal: CloudPrincipal) {
      const reply = await call({ kind: "profile", token: tokenFor(principal) }, profileReplySchema);
      requireSameIdentity(principal, checkedPrincipal(reply.principal));
      if (reply.profile.ownerId !== principal.ownerId || reply.profile.region !== principal.region)
        throw new BotAuthBridgeError(401);
      return reply.profile;
    },
    async canUseHomeDevice(principal: CloudPrincipal, deviceId: string): Promise<boolean> {
      const reply = await call({ kind: "home", token: tokenFor(principal), deviceId }, homeReplySchema);
      requireSameIdentity(principal, checkedPrincipal(reply.principal));
      return reply.eligible;
    },
    async readAuthorizations(token: string, ownerKeys: readonly string[]): Promise<BotAuthorizationSnapshot> {
      const reply = await call({ kind: "authorizations", token, ownerKeys: [...ownerKeys] }, authorizationReplySchema);
      if (reply.authorizations.length !== ownerKeys.length ||
          reply.authorizations.some((row, index) => row.ownerKey !== ownerKeys[index]))
        throw new BotAuthBridgeError(503);
      return { principal: remember(reply.principal, token), authorizations: reply.authorizations };
    },
  };
}
