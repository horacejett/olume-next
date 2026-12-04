import { timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { ServiceError } from "../apps/account-service/src/contracts.ts";
import type { ModelAuthorization, ModelAuthorizationRequest } from "../apps/account-service/src/service.ts";

const PATH = "/internal/model-authorize";
const MAX_BODY_BYTES = 20 * 1024;

export interface ModelAuthBridgeOptions {
  key: string;
  authorize(input: ModelAuthorizationRequest, signal?: AbortSignal): Promise<ModelAuthorization>;
  /** 正式缺省 8789；0 仅供隔离合成测试选取空闲端口。监听地址不可配置。 */
  port?: number;
  maxConcurrent?: number;
  timeoutMs?: number;
}

function boundedText(value: unknown, maximum: number): value is string {
  return typeof value === "string" && value.length <= maximum;
}
function checkedGrant(value: ModelAuthorization): ModelAuthorization {
  const gateway = value?.gateway;
  if (!boundedText(value?.deploymentId, 64) || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(value.deploymentId) ||
      !boundedText(value.sessionId, 512) || !value.sessionId ||
      !boundedText(value.bindingId, 36) || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value.bindingId) ||
      !Number.isSafeInteger(gateway?.id) || gateway.id <= 0 ||
      !boundedText(gateway.username, 1024) || !boundedText(gateway.displayName, 1024) ||
      !boundedText(gateway.cookie, 16_384) || !boundedText(gateway.apiKey, 8192))
    throw new Error("MODEL_AUTHORIZATION_INVALID");
  return { deploymentId: value.deploymentId, sessionId: value.sessionId, bindingId: value.bindingId,
    gateway: { id: gateway.id, username: gateway.username, displayName: gateway.displayName,
      cookie: gateway.cookie, apiKey: gateway.apiKey } };
}
function reply(response: ServerResponse, status: number, body: unknown) {
  if (response.headersSent || response.destroyed) return;
  response.shouldKeepAlive = false;
  response.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff", Connection: "close" });
  response.end(JSON.stringify(body));
}
function fail(response: ServerResponse, status: 401 | 503, code: string) {
  reply(response, status, { error: { code } });
}

async function readInput(request: IncomingMessage, signal: AbortSignal): Promise<ModelAuthorizationRequest> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    if (signal.aborted) throw new Error("MODEL_AUTHORIZATION_CANCELLED");
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new SyntaxError("MODEL_AUTHORIZATION_INPUT_INVALID");
    chunks.push(chunk);
  }
  const input = JSON.parse(Buffer.concat(chunks).toString("utf8")) as ModelAuthorizationRequest;
  if (!input || typeof input !== "object" || Array.isArray(input) ||
      Object.keys(input).length !== 2 || !Object.hasOwn(input, "kind") || !Object.hasOwn(input, "token") ||
      !["inference", "account"].includes(input.kind) || typeof input.token !== "string" ||
      !input.token || /\s/.test(input.token) || input.token.length > (input.kind === "inference" ? 256 : 8192))
    throw new SyntaxError("MODEL_AUTHORIZATION_INPUT_INVALID");
  return input;
}

/** 仅供独立模型进程调用；不挂载主站路由、不读取环境、不持久化令牌或网关凭据。 */
export async function startModelAuthBridge(options: ModelAuthBridgeOptions) {
  if (!/^[A-Za-z0-9_-]{43}$/.test(options.key) ||
      Buffer.from(options.key, "base64url").length !== 32 ||
      Buffer.from(options.key, "base64url").toString("base64url") !== options.key)
    throw new Error("MODEL_AUTH_BRIDGE_KEY_INVALID");
  const port = options.port ?? 8789;
  const maximum = options.maxConcurrent ?? 32;
  const timeoutMs = options.timeoutMs ?? 2000;
  if (!Number.isInteger(port) || port < 0 || port > 65_535 ||
      !Number.isInteger(maximum) || maximum < 1 || maximum > 128 ||
      !Number.isInteger(timeoutMs) || timeoutMs < 10 || timeoutMs > 10_000)
    throw new Error("MODEL_AUTH_BRIDGE_CONFIGURATION_INVALID");
  const expectedKey = Buffer.from(options.key, "ascii");
  const active = new Map<AbortController, ReturnType<typeof setTimeout>>();
  let closing = false;
  let expectedHost: string;
  async function handle(request: IncomingMessage, response: ServerResponse) {
    const supplied = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(request.headers.authorization ?? "")?.[1];
    const authorizationCount = request.rawHeaders.filter((_, i) => i % 2 === 0 &&
      request.rawHeaders[i].toLowerCase() === "authorization").length;
    if (request.socket.remoteAddress !== "127.0.0.1" || request.headers.host !== expectedHost ||
        request.method !== "POST" || request.url !== PATH || request.headers["content-encoding"] ||
        request.headers["content-type"]?.split(";")[0].trim() !== "application/json" ||
        authorizationCount !== 1 || !supplied || !timingSafeEqual(Buffer.from(supplied, "ascii"), expectedKey) ||
        (request.headers["content-length"] !== undefined && Number(request.headers["content-length"]) > MAX_BODY_BYTES)) {
      fail(response, 401, "BRIDGE_UNAUTHORIZED");
      return;
    }
    if (closing || active.size >= maximum) { fail(response, 503, "SERVICE_UNAVAILABLE"); return; }
    const lifetime = new AbortController();
    const cancel = () => lifetime.abort();
    const disconnected = () => { if (!response.writableFinished) cancel(); };
    request.once("aborted", cancel);
    response.once("close", disconnected);
    const timer = setTimeout(() => {
      cancel();
      response.once("finish", () => request.destroy());
      fail(response, 503, "SERVICE_UNAVAILABLE");
    }, timeoutMs);
    timer.unref();
    active.set(lifetime, timer);
    try {
      const input = await readInput(request, lifetime.signal);
      if (lifetime.signal.aborted || closing) throw new Error("MODEL_AUTHORIZATION_CANCELLED");
      const grant = await options.authorize(input, lifetime.signal);
      if (lifetime.signal.aborted || closing) throw new Error("MODEL_AUTHORIZATION_CANCELLED");
      reply(response, 200, checkedGrant(grant));
    } catch (error) {
      if (lifetime.signal.aborted || closing) fail(response, 503, "SERVICE_UNAVAILABLE");
      else if (error instanceof SyntaxError) fail(response, 401, "BRIDGE_UNAUTHORIZED");
      else if (error instanceof ServiceError && error.status === 401)
        fail(response, 401, "UNAUTHORIZED");
      else {
        // 有效登录缺少模型绑定不能冒充登录失效；worker 只按此白名单还原公开 409。
        const code = error instanceof ServiceError &&
          ["GATEWAY_BINDING_REQUIRED", "GATEWAY_NOT_CONFIGURED"].includes(error.code)
          ? error.code : "SERVICE_UNAVAILABLE";
        fail(response, 503, code);
      }
    } finally {
      clearTimeout(timer);
      request.off("aborted", cancel);
      response.off("close", disconnected);
      // 超时后仍未结束的 authorize 继续占槽，不能靠超时放行无限个悬挂鉴权。
      active.delete(lifetime);
    }
  }
  const server = createServer({ maxHeaderSize: 4096, headersTimeout: Math.min(timeoutMs, 2000),
    requestTimeout: Math.max(timeoutMs, 1000), connectionsCheckingInterval: Math.min(timeoutMs, 250),
  }, (request, response) => { void handle(request, response); });
  // 正文并发预算之前的慢请求头也必须有界；外部模型进程不能拖垮账户宿主。
  server.maxConnections = Math.max(16, maximum * 2);
  server.keepAliveTimeout = 1000;
  server.maxHeadersCount = 20;
  server.listen(port, "127.0.0.1");
  try {
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("MODEL_AUTH_BRIDGE_LISTEN_FAILED");
    expectedHost = `127.0.0.1:${address.port}`;
  } catch (error) { server.close(); throw error; }
  let closed: Promise<void> | undefined;
  return { server,
    close() {
      return closed ??= (async () => {
        closing = true;
        for (const [lifetime, timer] of active) { clearTimeout(timer); lifetime.abort(); }
        server.closeAllConnections();
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
      })();
    },
  };
}
