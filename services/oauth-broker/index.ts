/**
 * 自有云合同：兼容固定 v121 消费者的 exchange/refresh HTTP 面。
 * 公开仓库无 broker 服务源码；这里不冒充私有实现。默认无 provider、无准入策略，保持关闭。
 * app secret 只由注入的服务端 adapter 持有；本模块不持久化/记录 code 或 token。
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CloudAuthenticate, CloudPrincipal } from "../cloud-contract.ts";

export type BrokerSlug = "feishu" | "jira";
export interface BrokerTokenResponse {
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  scope?: string;
}
export interface BrokerExchange {
  code: string;
  redirectUri: string;
  codeVerifier?: string;
}
export interface BrokerProvider {
  /** 必须来自服务端静态配置，逐字匹配已注册回调；不是请求传入的白名单。 */
  redirectUris: readonly string[];
  requirePkce: boolean;
  exchange(
    input: BrokerExchange,
    signal: AbortSignal,
  ): Promise<BrokerTokenResponse>;
  refresh(
    refreshToken: string,
    signal: AbortSignal,
  ): Promise<BrokerTokenResponse>;
}
/** 只能由已核验 provider 适配器在上游明确拒绝该 grant 时抛出；普通401不可映射为它。 */
export class BrokerGrantRejected extends Error {}
export interface OAuthBrokerOptions {
  authenticate: CloudAuthenticate;
  /** 账户准入由宿主显式决定；客户端 wire 没有插件安装证明，不得把它伪装成安装认证。 */
  authorize?: (principal: CloudPrincipal, slug: BrokerSlug) => Promise<boolean>;
  providers?: Partial<Record<BrokerSlug, BrokerProvider>>;
}
class BrokerError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}
function requireValue(
  value: unknown,
  status: number,
  code: string,
): asserts value {
  if (!value) throw new BrokerError(status, code);
}
function boundedString(value: unknown, max = 16384): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
function exactKeys(body: Record<string, unknown>, keys: readonly string[]) {
  requireValue(
    Object.keys(body).every((key) => keys.includes(key)),
    400,
    "INVALID_REQUEST",
  );
}
async function jsonBody(
  request: IncomingMessage,
): Promise<Record<string, unknown>> {
  requireValue(
    request.headers["content-type"]?.split(";")[0].trim() ===
      "application/json",
    415,
    "JSON_REQUIRED",
  );
  let length = 0;
  const chunks: Buffer[] = [];
  for await (const value of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.from(value);
    length += chunk.length;
    requireValue(length <= 32768, 413, "BODY_TOO_LARGE");
    chunks.push(chunk);
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BrokerError(400, "INVALID_JSON");
  }
  requireValue(
    value && typeof value === "object" && !Array.isArray(value),
    400,
    "INVALID_REQUEST",
  );
  return value as Record<string, unknown>;
}
function validRedirect(value: string): boolean {
  try {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === "https:" ||
        (url.protocol === "http:" &&
          url.hostname === "127.0.0.1" &&
          !!url.port))
    );
  } catch {
    return false;
  }
}
function projectTokens(value: BrokerTokenResponse): BrokerTokenResponse {
  requireValue(
    value && boundedString(value.accessToken),
    502,
    "BROKER_RESPONSE_INVALID",
  );
  requireValue(
    value.refreshToken === undefined || boundedString(value.refreshToken),
    502,
    "BROKER_RESPONSE_INVALID",
  );
  requireValue(
    value.expiresIn === undefined ||
      (Number.isFinite(value.expiresIn) && value.expiresIn >= 0),
    502,
    "BROKER_RESPONSE_INVALID",
  );
  requireValue(
    value.scope === undefined ||
      (typeof value.scope === "string" && value.scope.length <= 16384),
    502,
    "BROKER_RESPONSE_INVALID",
  );
  // 逐字段投影，适配器意外带入的 secret/原始响应不可返回客户端。
  return {
    accessToken: value.accessToken,
    ...(value.refreshToken !== undefined
      ? { refreshToken: value.refreshToken }
      : {}),
    ...(value.expiresIn !== undefined ? { expiresIn: value.expiresIn } : {}),
    ...(value.scope !== undefined ? { scope: value.scope } : {}),
  };
}
async function withinSignal<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  let abort: () => void = () => {};
  const aborted = new Promise<never>((_resolve, reject) => {
    abort = () => reject(new BrokerError(503, "BROKER_UNAVAILABLE"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work(), aborted]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
function reply(response: ServerResponse, status: number, body: unknown) {
  if (response.destroyed || response.writableEnded) return;
  response.writeHead(status, {
    ...(status === 413 ? { connection: "close" } : {}),
    "content-type": "application/json",
    "cache-control": "no-store",
    pragma: "no-cache",
    "x-content-type-options": "nosniff",
  });
  response.end(JSON.stringify(body));
}
export function createOAuthBroker(options: OAuthBrokerOptions) {
  // 复制配置，调用方后续修改数组不能扩大已经审阅的回调面。
  const providers = new Map<BrokerSlug, BrokerProvider>();
  for (const slug of ["feishu", "jira"] as const) {
    const provider = options.providers?.[slug];
    if (!provider) continue;
    if (
      typeof provider.requirePkce !== "boolean" ||
      !provider.redirectUris.length ||
      !provider.redirectUris.every(validRedirect)
    )
      throw Error("OAuth broker 回调配置无效");
    providers.set(slug, {
      ...provider,
      redirectUris: [...provider.redirectUris],
    });
  }
  const active = new Map<string, AbortController>();
  let closed = false;
  return {
    close() {
      closed = true;
      for (const controller of active.values()) controller.abort();
    },
    async handle(
      request: IncomingMessage,
      response: ServerResponse,
    ): Promise<boolean> {
      let url: URL;
      try {
        url = new URL(request.url ?? "/", "http://127.0.0.1");
      } catch {
        reply(response, 400, {
          error: { code: "INVALID_REQUEST", message: "INVALID_REQUEST" },
        });
        return true;
      }
      if (!/^\/api\/integrations\/[^/]+\/oauth(?:\/|$)/.test(url.pathname))
        return false;
      const match =
        /^\/api\/integrations\/(feishu|jira)\/oauth\/(exchange|refresh)$/.exec(
          url.pathname,
        );
      let ownerKey: string | undefined;
      let controller: AbortController | undefined;
      let onClose: () => void = () => {};
      try {
        requireValue(match, 404, "NOT_FOUND");
        requireValue(request.method === "POST", 405, "METHOD_NOT_ALLOWED");
        requireValue(!url.search, 400, "INVALID_REQUEST");
        const slug = match[1] as BrokerSlug;
        const raw = request.headers.authorization;
        const bearer =
          typeof raw === "string"
            ? /^Bearer ([^\s]+)$/.exec(raw)?.[1]
            : undefined;
        requireValue(bearer && bearer.length <= 16384, 401, "UNAUTHORIZED");
        const authenticate = async () => {
          try {
            const principal = await options.authenticate(bearer);
            requireValue(principal.expiresAt > Date.now(), 401, "UNAUTHORIZED");
            return principal;
          } catch {
            throw new BrokerError(401, "UNAUTHORIZED");
          }
        };
        const principal = await authenticate();
        const provider = providers.get(slug);
        requireValue(
          !closed && provider && options.authorize,
          503,
          "BROKER_UNAVAILABLE",
        );
        const assertAccess = async () => {
          const current = await authenticate();
          requireValue(
            current.ownerId === principal.ownerId &&
              current.region === principal.region &&
              current.sessionId === principal.sessionId &&
              current.deviceId === principal.deviceId,
            401,
            "UNAUTHORIZED",
          );
          requireValue(
            await options.authorize!(current, slug),
            403,
            "BROKER_FORBIDDEN",
          );
          // 准入策略可能异步读取外部目录；返回前重新核验，关闭该 await 内的撤销窗口。
          const verified = await authenticate();
          requireValue(
            verified.ownerId === principal.ownerId &&
              verified.region === principal.region &&
              verified.sessionId === principal.sessionId &&
              verified.deviceId === principal.deviceId,
            401,
            "UNAUTHORIZED",
          );
          requireValue(!closed, 503, "BROKER_UNAVAILABLE");
        };
        await assertAccess();
        const key = JSON.stringify([principal.region, principal.ownerId]);
        requireValue(active.size < 16 && !active.has(key), 429, "BROKER_BUSY");
        ownerKey = key;
        controller = new AbortController();
        active.set(key, controller);
        onClose = () => {
          if (!response.writableEnded) controller?.abort();
        };
        response.on("close", onClose);
        const signal = AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(15000),
        ]);
        const body = await withinSignal(signal, () => jsonBody(request));
        let exchange: BrokerExchange | undefined;
        if (match[2] === "exchange") {
          exactKeys(body, ["code", "redirectUri", "codeVerifier"]);
          requireValue(
            boundedString(body.code, 8192) &&
              boundedString(body.redirectUri, 2048),
            400,
            "INVALID_REQUEST",
          );
          requireValue(
            provider.redirectUris.includes(body.redirectUri),
            400,
            "REDIRECT_URI_NOT_ALLOWED",
          );
          requireValue(
            body.codeVerifier === undefined ||
              (typeof body.codeVerifier === "string" &&
                /^[A-Za-z0-9._~-]{43,128}$/.test(body.codeVerifier)),
            400,
            "INVALID_PKCE",
          );
          requireValue(
            !provider.requirePkce || body.codeVerifier !== undefined,
            400,
            "INVALID_PKCE",
          );
          exchange = {
            code: body.code,
            redirectUri: body.redirectUri,
            ...(typeof body.codeVerifier === "string"
              ? { codeVerifier: body.codeVerifier }
              : {}),
          };
        } else {
          exactKeys(body, ["refreshToken"]);
          requireValue(
            boundedString(body.refreshToken),
            400,
            "INVALID_REQUEST",
          );
        }
        await withinSignal(signal, assertAccess);
        let result: BrokerTokenResponse;
        try {
          result = await withinSignal(signal, () =>
            exchange
              ? provider.exchange(exchange, signal)
              : provider.refresh(body.refreshToken as string, signal),
          );
        } catch (error) {
          // 身份在上游调用期间失效时，不能用上游拒绝码诱使 Host 删除第三方 refresh token。
          await withinSignal(signal, assertAccess);
          if (error instanceof BrokerGrantRejected)
            throw new BrokerError(
              401,
              slug === "feishu" ? "FEISHU_OAUTH_FAILED" : "JIRA_OAUTH_FAILED",
            );
          throw error;
        }
        await withinSignal(signal, assertAccess);
        signal.throwIfAborted();
        reply(response, 200, projectTokens(result));
      } catch (error) {
        const failure =
          error instanceof BrokerError
            ? error
            : new BrokerError(503, "BROKER_UNAVAILABLE");
        reply(response, failure.status, {
          error: { code: failure.code, message: failure.code },
        });
      } finally {
        response.off("close", onClose);
        if (ownerKey && active.get(ownerKey) === controller)
          active.delete(ownerKey);
      }
      return true;
    },
  };
}
