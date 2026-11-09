import { createHash } from "node:crypto";
import { z } from "zod";
import type { ListModelsResponseV5 } from "@cindy/model-providers";
import { gatewayFailure } from "./gateway-errors.ts";
import { dashboardAccessSchema } from "./state-schema.ts";
import {
  ServiceError,
  type GatewayAccount,
  type GatewayAdapter,
  type Region,
} from "./contracts.ts";

const envelope = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
});
const userSchema = z.object({
  id: z.number().int().positive(),
  username: z.string(),
  display_name: z.string().optional(),
  status: z.number().optional(),
});
const dashboardLoginSchema = z.object({
  user: userSchema.extend({ status: z.number() }),
  token_type: z.literal("Bearer"),
  access_token: dashboardAccessSchema.shape.token,
  access_expires_at: dashboardAccessSchema.shape.expiresAt,
});
type ManagementIdentity = Pick<GatewayAccount, "id" | "cookie" | "dashboardAccess">;

function gatewayUser(user: z.infer<typeof userSchema>) {
  if (user.status !== undefined && user.status !== 1)
    throw new ServiceError("ACCOUNT_DISABLED", 403);
  return { id: user.id, username: user.username, displayName: user.display_name || user.username };
}
const tokenSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  status: z.number(),
});
const modelSchema = z.object({
  data: z.array(z.object({ id: z.string().min(1) })),
});

/** New API 管理协议的唯一边界；换网关版本只替换此实现和合同测试。 */
export function createNewApiAdapter(options: {
  baseUrl?: string;
  region: Region;
  tokenNamespace: string;
  fetch?: typeof fetch;
  catalog?: ListModelsResponseV5;
}): GatewayAdapter {
  // readConfig 仅在显式 disabled 时省略地址；禁用适配器不持有 transport 或访问网络。
  if (options.baseUrl === undefined) {
    const unavailable = async (): Promise<never> => { throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503); };
    return { authenticateIdentity: unavailable, login: unavailable, models: unavailable, usage: unavailable, infer: unavailable };
  }
  const base = options.baseUrl.replace(/\/+$/, "");
  if (!/^olume-[a-zA-Z0-9-]{1,24}$/.test(options.tokenNamespace))
    throw new Error("产品令牌命名空间无效");
  const transport = options.fetch ?? fetch;
  const provisionings = new Map<number, Promise<string>>();

  async function request(
    path: string,
    init: RequestInit = {},
    signal?: AbortSignal,
  ): Promise<Response> {
    try {
      return await transport(base + path, {
        ...init,
        redirect: "error",
        signal: signal
          ? AbortSignal.any([signal, AbortSignal.timeout(15_000)])
          : AbortSignal.timeout(15_000),
      });
    } catch {
      throw new ServiceError(
        signal?.aborted ? "USER_CANCELLED" : "GATEWAY_UNAVAILABLE",
        502,
      );
    }
  }

  async function readGatewayJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    }
  }

  async function management(
    path: string,
    init: RequestInit,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await request(path, init, signal);
    if (!response.ok) throw await gatewayFailure(response);
    let value: z.infer<typeof envelope>;
    try {
      value = envelope.parse(await readGatewayJson(response));
    } catch {
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    }
    if (!value.success)
      throw new ServiceError(
        path === "/api/user/login"
          ? "INVALID_CREDENTIALS"
          : "GATEWAY_REQUEST_FAILED",
        path === "/api/user/login" ? 401 : 502,
      );
    return value.data;
  }

  function headers(account: ManagementIdentity): Record<string, string> {
    if (account.dashboardAccess) {
      if (account.dashboardAccess.expiresAt <= Math.floor(Date.now() / 1000))
        throw new ServiceError("GATEWAY_AUTH_EXPIRED", 502);
      return {
        "Content-Type": "application/json",
        Authorization: `Bearer ${account.dashboardAccess.token}`,
      };
    }
    if (!account.cookie) throw new ServiceError("GATEWAY_AUTH_EXPIRED", 502);
    return {
      "Content-Type": "application/json",
      Cookie: account.cookie,
      "New-Api-User": String(account.id),
    };
  }

  async function provision(
    account: ManagementIdentity,
    signal?: AbortSignal,
  ): Promise<string> {
    const name = `${options.tokenNamespace}-${createHash("sha256").update(`${options.region}:${account.id}`).digest("hex").slice(0, 20)}`;
    const list = async () => {
      // 分页有界；不误把其它 token 当作本产品凭据。
      for (let page = 1; page <= 20; page++) {
        const data = await management(
          `/api/token/?p=${page}&size=100`,
          { headers: headers(account) },
          signal,
        );
        const items = z
          .union([
            z.array(tokenSchema),
            z.object({ items: z.array(tokenSchema) }).transform((v) => v.items),
          ])
          .safeParse(data);
        if (!items.success)
          throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
        const token = items.data.find(
          (entry) => entry.name === name && entry.status === 1,
        );
        if (token) return token;
        if (items.data.length < 100) return null;
      }
      throw new ServiceError("GATEWAY_TOKEN_LIST_LIMIT", 502);
    };
    let token = await list();
    if (!token) {
      await management(
        "/api/token/",
        {
          method: "POST",
          headers: headers(account),
          body: JSON.stringify({
            name,
            remain_quota: 0,
            unlimited_quota: true,
            expired_time: -1,
            model_limits_enabled: false,
          }),
        },
        signal,
      );
      token = await list();
    }
    if (!token) throw new ServiceError("GATEWAY_TOKEN_NOT_READY", 502);
    const data = await management(
      `/api/token/${token.id}/key`,
      { method: "POST", headers: headers(account) },
      signal,
    );
    const result = z
      .union([
        z.string().min(1),
        z.object({ key: z.string().min(1) }).transform((v) => v.key),
      ])
      .safeParse(data);
    if (!result.success)
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    return result.data.startsWith("sk-") ? result.data : `sk-${result.data}`;
  }

  async function authenticate(username: string, password: string, signal?: AbortSignal) {
    const response = await request(
      "/api/user/login",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
      },
      signal,
    );
    if (!response.ok) {
      if (response.status === 429 || response.status >= 500)
        throw await gatewayFailure(response);
      await response.body?.cancel().catch(() => undefined);
      throw new ServiceError("INVALID_CREDENTIALS", 401);
    }
    const parsed = envelope.safeParse(await readGatewayJson(response));
    if (!parsed.success)
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    if (!parsed.data.success)
      throw new ServiceError("INVALID_CREDENTIALS", 401);
    const data = parsed.data.data;
    if (data && typeof data === "object" &&
        (("require_2fa" in data && data.require_2fa === true) ||
         ("require_verification" in data && data.require_verification === true)))
      throw new ServiceError("MFA_REQUIRED", 403);

    // 新面板令牌只授权管理调用。响应出现新版字段后，格式错误直接拒绝。
    if (data && typeof data === "object" &&
        ("access_token" in data || "token_type" in data || "access_expires_at" in data)) {
      const dashboard = dashboardLoginSchema.safeParse(data);
      if (!dashboard.success) throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      const { user, access_token: token, access_expires_at: expiresAt } = dashboard.data;
      const identity = gatewayUser(user);
      if (expiresAt <= Math.floor(Date.now() / 1000))
        throw new ServiceError("GATEWAY_AUTH_EXPIRED", 502);
      return { ...identity, cookie: "", dashboardAccess: { token, expiresAt } };
    }

    const user = userSchema.safeParse(data);
    if (!user.success)
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    const identity = gatewayUser(user.data);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .find((value) => value.startsWith("session="));
    if (!cookie) throw new ServiceError("GATEWAY_COOKIE_MISSING", 502);
    return { ...identity, cookie };
  }

  return {
    async authenticateIdentity(username, password, signal) {
      const identity = await authenticate(username, password, signal);
      return { id: identity.id };
    },
    async login(username, password, signal) {
      const identity = await authenticate(username, password, signal);
      let provisioning = provisionings.get(identity.id);
      if (!provisioning) {
        provisioning = provision(identity, signal);
        provisionings.set(identity.id, provisioning);
        void provisioning
          .finally(() => provisionings.delete(identity.id))
          .catch(() => undefined);
      }
      const apiKey = await provisioning;
      return {
        ...identity,
        apiKey,
      };
    },
    async models(account, signal) {
      const response = await request(
        "/v1/models",
        { headers: { Authorization: `Bearer ${account.apiKey}` } },
        signal,
      );
      if (!response.ok) throw await gatewayFailure(response);
      const parsed = modelSchema.safeParse(await readGatewayJson(response));
      if (!parsed.success)
        throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      const allowed = new Set(parsed.data.data.map((model) => model.id));
      // 网关 /v1/models 只有 ID，不能据此猜测上下文窗口或引擎协议。
      // 目录必须由部署者核实；再与账号实际可用模型求交集。
      if (!options.catalog)
        throw new ServiceError("MODEL_CATALOG_NOT_CONFIGURED", 503);
      return {
        ...options.catalog,
        models: options.catalog.models.filter((model) => allowed.has(model.id)),
      };
    },
    async usage(account, signal) {
      const data = await management(
        "/api/user/self",
        { headers: headers(account) },
        signal,
      );
      const value = z
        .object({
          quota: z.number().nonnegative(),
          used_quota: z.number().nonnegative(),
          request_count: z.number().nonnegative(),
        })
        .safeParse(data);
      if (!value.success)
        throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      return {
        remainingUnits: value.data.quota,
        usedUnits: value.data.used_quota,
        requestCount: value.data.request_count,
      };
    },
    async infer(account, input, path) {
      // 只允许明确的推理资源；不转发用户指定主机、Cookie 或任意管理路径。
      if (
        ![
          "/v1/chat/completions",
          "/v1/responses",
          "/v1/messages",
          "/v1/embeddings",
        ].includes(path) ||
        input.method !== "POST"
      ) {
        throw new ServiceError("INFERENCE_PATH_NOT_ALLOWED", 404);
      }
      const outgoing = new Headers({
        "Content-Type": "application/json",
        Authorization: `Bearer ${account.apiKey}`,
      });
      for (const key of ["anthropic-version", "anthropic-beta"]) {
        const value = input.headers.get(key);
        if (value) outgoing.set(key, value);
      }
      try {
        const response = await transport(base + path, {
          method: "POST",
          headers: outgoing,
          body: await input.arrayBuffer(),
          redirect: "error",
          signal: AbortSignal.any([
            input.signal,
            AbortSignal.timeout(15 * 60_000),
          ]),
        });
        if (!response.ok) throw await gatewayFailure(response, "INFERENCE_FAILED");
        const safeHeaders = new Headers({
          "Cache-Control": "no-store",
          "Content-Type":
            response.headers.get("content-type") || "application/json",
        });
        return new Response(response.body, {
          status: response.status,
          headers: safeHeaders,
        });
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        throw new ServiceError(
          input.signal.aborted ? "USER_CANCELLED" : "GATEWAY_UNAVAILABLE",
          502,
        );
      }
    },
  };
}
