/**
 * 服务商官方 OAuth transport（规范快照见 transport-sources.json）。
 * 只在宿主提供完整 profile 后创建；不读取环境，不探测 app，不自动重试一次性 grant。
 */
import {
  BrokerGrantRejected,
  type BrokerExchange,
  type BrokerProvider,
  type BrokerSlug,
  type BrokerTokenResponse,
} from "./index.ts";

export interface OAuthProviderProfile {
  clientId: string;
  clientSecret: string;
  redirectUris: readonly string[];
}
export interface FeishuProviderProfile extends OAuthProviderProfile {
  /** 显式选择，禁止根据错误响应自动切版本；v2 为历史兼容入口。 */
  tokenVersion: "v2" | "v3";
}
export interface OAuthProviderProfiles {
  feishu?: FeishuProviderProfile;
  jira?: OAuthProviderProfile;
}
export interface OAuthTransportOptions {
  /** 可信宿主依赖注入。测试必须重路由到 loopback；不接受 HTTP 请求指定的地址。 */
  fetch?: typeof fetch;
  /** 整次传输预算，包括响应体；最大 15 秒，与外部取消信号取最早者。 */
  timeoutMs?: number;
}
export const OAUTH_RESPONSE_MAX_BYTES = 256 * 1024;
export const OAUTH_TOKEN_ENDPOINTS = {
  feishuV2: "https://open.feishu.cn/open-apis/authen/v2/oauth/token",
  feishuV3: "https://accounts.feishu.cn/oauth/v3/token",
  jira: "https://auth.atlassian.com/oauth/token",
} as const;
type TransportCode =
  | "PROFILE_INVALID"
  | "INPUT_INVALID"
  | "TRANSPORT_FAILED"
  | "TRANSPORT_CANCELLED"
  | "TRANSPORT_TIMEOUT"
  | "RESPONSE_TOO_LARGE"
  | "RESPONSE_INVALID"
  | "PROVIDER_REJECTED";
export class OAuthTransportError extends Error {
  constructor(readonly code: TransportCode) {
    super(code);
    this.name = "OAuthTransportError";
  }
}
const exchangeGrantCodes = new Set([20003, 20004, 20065]);
const refreshGrantCodes = new Set([20026, 20037, 20064, 20073]);
function requireValue(value: unknown, code: TransportCode): asserts value {
  if (!value) throw new OAuthTransportError(code);
}
function text(value: unknown, max = 16384): value is string {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= max &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
function redirectAllowed(value: unknown): value is string {
  if (!text(value, 2048)) return false;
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
function copyProfile(profile: OAuthProviderProfile): OAuthProviderProfile {
  requireValue(
    profile &&
      text(profile.clientId, 512) &&
      text(profile.clientSecret, 16384) &&
      Array.isArray(profile.redirectUris) &&
      profile.redirectUris.length > 0 &&
      profile.redirectUris.every(redirectAllowed),
    "PROFILE_INVALID",
  );
  return {
    clientId: profile.clientId,
    clientSecret: profile.clientSecret,
    redirectUris: Object.freeze([...profile.redirectUris]),
  };
}
function parseTokens(
  value: Record<string, unknown>,
  refreshing: boolean,
): BrokerTokenResponse {
  requireValue(text(value.access_token), "RESPONSE_INVALID");
  requireValue(
    typeof value.expires_in === "number" &&
      Number.isSafeInteger(value.expires_in) &&
      value.expires_in >= 0 &&
      value.expires_in <=
        Math.floor((Number.MAX_SAFE_INTEGER - Date.now()) / 1000),
    "RESPONSE_INVALID",
  );
  requireValue(
    value.token_type === undefined ||
      (typeof value.token_type === "string" &&
        value.token_type.toLowerCase() === "bearer"),
    "RESPONSE_INVALID",
  );
  requireValue(
    value.refresh_token === undefined || text(value.refresh_token),
    "RESPONSE_INVALID",
  );
  // 两家官方刷新合同都会轮换 refresh token；不能把缺失的新 token 伪装成可继续使用旧值。
  requireValue(!refreshing || text(value.refresh_token), "RESPONSE_INVALID");
  requireValue(
    value.scope === undefined ||
      (typeof value.scope === "string" &&
        value.scope.length <= 16384 &&
        !/[\x00-\x1f\x7f]/.test(value.scope)),
    "RESPONSE_INVALID",
  );
  return {
    accessToken: value.access_token,
    expiresIn: value.expires_in,
    ...(typeof value.refresh_token === "string"
      ? { refreshToken: value.refresh_token }
      : {}),
    ...(typeof value.scope === "string" ? { scope: value.scope } : {}),
  };
}
async function boundedJson(
  response: Response,
  controller: AbortController,
): Promise<Record<string, unknown>> {
  const length = response.headers.get("content-length");
  if (
    length !== null &&
    /^\d+$/.test(length) &&
    Number(length) > OAUTH_RESPONSE_MAX_BYTES
  ) {
    controller.abort();
    throw new OAuthTransportError("RESPONSE_TOO_LARGE");
  }
  requireValue(
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
      "application/json",
    "RESPONSE_INVALID",
  );
  requireValue(response.body, "RESPONSE_INVALID");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > OAUTH_RESPONSE_MAX_BYTES) {
        controller.abort();
        throw new OAuthTransportError("RESPONSE_TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  let value: unknown;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new OAuthTransportError("RESPONSE_INVALID");
  }
  requireValue(
    value && typeof value === "object" && !Array.isArray(value),
    "RESPONSE_INVALID",
  );
  return value as Record<string, unknown>;
}
function createProvider(
  slug: BrokerSlug,
  raw: OAuthProviderProfile,
  version: "v2" | "v3" | undefined,
  options: OAuthTransportOptions,
): BrokerProvider {
  const profile = copyProfile(raw);
  if (slug === "feishu")
    requireValue(version === "v2" || version === "v3", "PROFILE_INVALID");
  const timeoutMs = options.timeoutMs ?? 10000;
  requireValue(
    Number.isSafeInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 15000,
    "PROFILE_INVALID",
  );
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const endpoint =
    slug === "jira"
      ? OAUTH_TOKEN_ENDPOINTS.jira
      : version === "v2"
        ? OAUTH_TOKEN_ENDPOINTS.feishuV2
        : OAUTH_TOKEN_ENDPOINTS.feishuV3;
  const formEncoded = slug === "feishu" && version === "v3";
  async function request(
    fields: Record<string, string>,
    outer: AbortSignal,
  ): Promise<BrokerTokenResponse> {
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([outer, deadline, controller.signal]);
    let response: Response | undefined;
    try {
      signal.throwIfAborted();
      const payload = {
        ...fields,
        client_id: profile.clientId,
        client_secret: profile.clientSecret,
      };
      response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": formEncoded
            ? "application/x-www-form-urlencoded"
            : "application/json; charset=utf-8",
        },
        body: formEncoded
          ? new URLSearchParams(payload).toString()
          : JSON.stringify(payload),
        redirect: "error",
        credentials: "omit",
        signal,
      });
      const body = await boundedJson(response, controller);
      const refreshing = fields.grant_type === "refresh_token";
      // 白名单按官方 HTTP 状态与具体错误码匹配。配置/权限/未知401不等于用户 grant 失效。
      const invalidGrant =
        slug === "feishu"
          ? response.status === 400 &&
            body.error === "invalid_grant" &&
            (refreshing ? refreshGrantCodes : exchangeGrantCodes).has(
              body.code as number,
            )
          : refreshing &&
            response.status === 403 &&
            body.error === "invalid_grant";
      if (invalidGrant) throw new BrokerGrantRejected();
      requireValue(
        response.status === 200 &&
          (slug !== "feishu" || body.code === 0) &&
          body.error === undefined,
        "PROVIDER_REJECTED",
      );
      return parseTokens(body, refreshing);
    } catch (error) {
      if (
        error instanceof OAuthTransportError ||
        error instanceof BrokerGrantRejected
      )
        throw error;
      throw new OAuthTransportError(
        outer.aborted
          ? "TRANSPORT_CANCELLED"
          : deadline.aborted
            ? "TRANSPORT_TIMEOUT"
            : "TRANSPORT_FAILED",
      );
    } finally {
      // 放弃畸形/超限响应时终止底层连接；不把第三方正文或异常 cause 带入日志/客户端。
      controller.abort();
      if (response?.body && !response.body.locked)
        await response.body.cancel().catch(() => {});
    }
  }
  return {
    redirectUris: profile.redirectUris,
    requirePkce: slug === "feishu",
    async exchange(input: BrokerExchange, signal: AbortSignal) {
      requireValue(
        text(input.code, 8192) &&
          profile.redirectUris.includes(input.redirectUri),
        "INPUT_INVALID",
      );
      if (slug === "feishu")
        requireValue(
          typeof input.codeVerifier === "string" &&
            /^[A-Za-z0-9._~-]{43,128}$/.test(input.codeVerifier),
          "INPUT_INVALID",
        );
      else requireValue(input.codeVerifier === undefined, "INPUT_INVALID");
      return request(
        {
          grant_type: "authorization_code",
          code: input.code,
          redirect_uri: input.redirectUri,
          ...(input.codeVerifier ? { code_verifier: input.codeVerifier } : {}),
        },
        signal,
      );
    },
    async refresh(refreshToken: string, signal: AbortSignal) {
      requireValue(text(refreshToken), "INPUT_INVALID");
      return request(
        { grant_type: "refresh_token", refresh_token: refreshToken },
        signal,
      );
    },
  };
}
/** 未提供 profile 不建立 adapter；不完整或畸形 profile 拒绝构造，绝不借默认 app 接续。 */
export function createOAuthBrokerProviders(
  profiles: OAuthProviderProfiles = {},
  options: OAuthTransportOptions = {},
): Partial<Record<BrokerSlug, BrokerProvider>> {
  const providers: Partial<Record<BrokerSlug, BrokerProvider>> = {};
  if (profiles.feishu)
    providers.feishu = createProvider(
      "feishu",
      profiles.feishu,
      profiles.feishu.tokenVersion,
      options,
    );
  if (profiles.jira)
    providers.jira = createProvider("jira", profiles.jira, undefined, options);
  return providers;
}
