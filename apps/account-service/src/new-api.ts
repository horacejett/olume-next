import { createHash } from "node:crypto";
import { z } from "zod";
import type { ListModelsResponseV5 } from "@cindy/model-providers";
import { gatewayFailure } from "./gateway-errors.ts";
import { projectGatewayImageModels, projectGatewayModels } from "./gateway-model-catalog.ts";
import { buildGeminiImageRequest, normalizeGeminiImageResponse } from "./gateway-gemini-images.ts";
import { boundedImageResponse, IMAGE_EDIT_PATH, IMAGE_GENERATE_PATH, readImageRequest, supportsGatewayImageEdit } from "./gateway-images.ts";
import {
  ServiceError,
  type GatewayAccount,
  type GatewayAdapter,
  type GatewayDeployment,
  type Region,
} from "./contracts.ts";

const envelope = z.object({
  success: z.boolean(),
  data: z.unknown().optional(),
  message: z.string().optional(),
});
// New API RC21 把数据库故障、密码入口关闭和凭据拒绝都返回为 HTTP 200。
const RC21_CREDENTIAL_REJECTIONS = new Set([
  "Username or password is incorrect, or user has been banned",
  "用户名或密码错误，或用户已被封禁",
]);
const userSchema = z.object({
  id: z.number().int().positive(),
  username: z.string(),
  display_name: z.string().optional(),
  status: z.number().optional(),
  require_2fa: z.boolean().optional(),
});
const tokenSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  status: z.number(),
});
const tokenLimit = z.number().int().positive().optional().catch(undefined);
const modelSchema = z.object({
  data: z.array(z.object({
    id: z.string().min(1),
    context_window: tokenLimit,
    context_length: tokenLimit,
    max_output_tokens: tokenLimit,
    supported_endpoint_types: z.array(z.string()).nullish().catch(undefined),
    capabilities: z.array(z.string()).nullish().catch(undefined),
    modalities: z.array(z.string()).nullish().catch(undefined),
  })),
});

export function createInternationalGateway(config: {
  deployment: GatewayDeployment;
  tokenNamespace: string;
  catalog?: ListModelsResponseV5;
  liveModels?: boolean;
} | undefined) {
  if (!config) return;
  const modelsEnabled = Boolean(config.catalog || config.liveModels);
  return {
    deployment: config.deployment,
    modelsEnabled,
    adapter: createNewApiAdapter({
      baseUrl: config.deployment.url,
      identityOnly: !modelsEnabled,
      liveModels: config.liveModels,
      strictLoginRejection: true,
      region: "global",
      tokenNamespace: config.tokenNamespace,
      catalog: config.catalog,
    }),
  };
}

/** New API 管理协议的唯一边界；换网关版本只替换此实现和合同测试。 */
export function createNewApiAdapter(options: {
  baseUrl?: string;
  identityOnly?: boolean;
  strictLoginRejection?: boolean;
  region: Region;
  tokenNamespace: string;
  fetch?: typeof fetch;
  catalog?: ListModelsResponseV5;
  liveModels?: boolean;
}): GatewayAdapter {
  // readConfig 仅在显式 disabled 时省略地址；禁用适配器不持有 transport 或访问网络。
  const unavailable = async (): Promise<never> => { throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503); };
  const disabledModelAccess = { login: unavailable, models: unavailable, usage: unavailable, infer: unavailable };
  if (options.baseUrl === undefined) return { authenticateIdentity: unavailable, ...disabledModelAccess };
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

  async function readEntitledModels(account: GatewayAccount, signal?: AbortSignal) {
    const response = await request(
      "/v1/models",
      { headers: { Authorization: `Bearer ${account.apiKey}` } },
      signal,
    );
    if (!response.ok) throw await gatewayFailure(response);
    const parsed = modelSchema.safeParse(await readGatewayJson(response));
    if (!parsed.success) throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    return parsed.data.data;
  }

  async function availableImageModels(account: GatewayAccount, signal?: AbortSignal) {
    return projectGatewayImageModels(await readEntitledModels(account, signal), options.catalog)
      .filter((model) => model.availability === "available");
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

  function headers(
    account: Pick<GatewayAccount, "id" | "cookie">,
  ): Record<string, string> {
    return {
      "Content-Type": "application/json",
      Cookie: account.cookie,
      "New-Api-User": String(account.id),
    };
  }

  async function provision(
    account: Pick<GatewayAccount, "id" | "cookie">,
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
        headers: { "Content-Type": "application/json", ...(options.strictLoginRejection ? { "Accept-Language": "en" } : {}) },
        body: JSON.stringify({ username, password }),
      },
      signal,
    );
    if (!response.ok) {
      if (options.strictLoginRejection || response.status === 429 || response.status >= 500)
        throw await gatewayFailure(response);
      await response.body?.cancel().catch(() => undefined);
      throw new ServiceError("INVALID_CREDENTIALS", 401);
    }
    const parsed = envelope.safeParse(await readGatewayJson(response));
    if (!parsed.success)
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    if (!parsed.data.success) {
      if (options.strictLoginRejection && !RC21_CREDENTIAL_REJECTIONS.has(parsed.data.message ?? ""))
        throw new ServiceError("GATEWAY_UNAVAILABLE", 502);
      throw new ServiceError("INVALID_CREDENTIALS", 401);
    }
    if (
      z.object({ require_2fa: z.literal(true) }).safeParse(parsed.data.data)
        .success
    )
      throw new ServiceError("MFA_REQUIRED", 403);
    const user = userSchema.safeParse(parsed.data.data);
    if (!user.success)
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    if (user.data.status !== undefined && user.data.status !== 1)
      throw new ServiceError("ACCOUNT_DISABLED", 403);
    return { user: user.data, responseHeaders: response.headers };
  }

  async function authenticateIdentity(username: string, password: string, signal?: AbortSignal) {
    const { user } = await authenticate(username, password, signal);
    // 固定身份来源沿已核验的 RC21 成功响应，完整启用状态足以作为身份凭据。
    if (user.status !== 1) throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    return { id: user.id, displayName: user.display_name || user.username };
  }

  if (options.identityOnly) return { authenticateIdentity, ...disabledModelAccess };
  return {
    authenticateIdentity,
    async login(username, password, signal) {
      const { user, responseHeaders } = await authenticate(username, password, signal);
      const cookie = responseHeaders.getSetCookie()
        .map((value) => value.split(";")[0])
        .find((value) => value.startsWith("session=") && value.length > "session=".length);
      if (!cookie) throw new ServiceError("GATEWAY_COOKIE_MISSING", 502);
      const identity = { id: user.id, cookie, username: user.username, displayName: user.display_name || user.username };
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
      const entitled = await readEntitledModels(account, signal);
      if (options.liveModels) return projectGatewayModels(entitled, options.catalog);
      const allowed = new Set(entitled.map((model) => model.id));
      // 网关 /v1/models 只有 ID，不能据此猜测上下文窗口或引擎协议。
      // 目录必须由部署者核实；再与账号实际可用模型求交集。
      if (!options.catalog)
        throw new ServiceError("MODEL_CATALOG_NOT_CONFIGURED", 503);
      return {
        ...options.catalog,
        models: options.catalog.models.filter((model) => allowed.has(model.id)),
      };
    },
    ...(options.liveModels ? { imageModels: availableImageModels } : {}),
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
    async balance(account, signal) {
      const [user, settings] = await Promise.all([
        management("/api/user/self", { headers: headers(account) }, signal),
        management("/api/status", {}, signal),
      ]);
      const parsedUser = z.object({ id: z.number().int(), quota: z.number().int() }).safeParse(user);
      const parsedSettings = z.object({
        quota_display_type: z.enum(["CNY", "USD", "TOKENS"]),
        quota_per_unit: z.number().positive(),
        usd_exchange_rate: z.number().positive().optional(),
      }).safeParse(settings);
      if (!parsedUser.success || parsedUser.data.id !== account.id || !parsedSettings.success)
        throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      const { quota_display_type: unit, quota_per_unit: quotaPerUnit, usd_exchange_rate: rate } = parsedSettings.data;
      if (unit === "CNY" && rate === undefined)
        throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      const available = unit === "TOKENS" ? parsedUser.data.quota : parsedUser.data.quota / quotaPerUnit * (unit === "CNY" ? rate! : 1);
      if (!Number.isFinite(available)) throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      return { available, unit };
    },
    async infer(account, input, path, assertCurrent) {
      // 只允许明确的推理资源；不转发用户指定主机、Cookie 或任意管理路径。
      const edit = path === IMAGE_EDIT_PATH;
      const image = options.liveModels && (edit || path === IMAGE_GENERATE_PATH);
      if (
        (!image && ![
          "/v1/chat/completions",
          "/v1/responses",
          "/v1/messages",
          "/v1/embeddings",
        ].includes(path)) ||
        input.method !== "POST"
      ) {
        throw new ServiceError("INFERENCE_PATH_NOT_ALLOWED", 404);
      }
      const imageRequest = image ? await readImageRequest(input, edit) : undefined;
      let geminiRequest: Awaited<ReturnType<typeof buildGeminiImageRequest>> | undefined;
      if (imageRequest) {
        const entitled = await availableImageModels(account, input.signal);
        const model = entitled.find(({ id }) => id === imageRequest.model);
        if (!model || (edit && !supportsGatewayImageEdit(model)))
          throw new ServiceError("GATEWAY_IMAGE_MODEL_NOT_ALLOWED", 403);
        if (model.imageProtocol === "gemini-generate-content") {
          geminiRequest = await buildGeminiImageRequest(imageRequest);
        } else if ("aspect_ratio" in imageRequest.fields || "resolution" in imageRequest.fields) {
          throw new ServiceError("IMAGE_REQUEST_INVALID", 400);
        }
      }
      const outgoing = new Headers({
        "Content-Type": geminiRequest?.contentType ?? imageRequest?.contentType ?? "application/json",
        Authorization: `Bearer ${account.apiKey}`,
      });
      for (const key of image ? [] : ["anthropic-version", "anthropic-beta"]) {
        const value = input.headers.get(key);
        if (value) outgoing.set(key, value);
      }
      try {
        // 图片授权目录需另一次网络往返；提交前复核原会话与绑定未在等待期间失效。
        if (imageRequest) {
          const checked = assertCurrent?.();
          if (checked) await checked;
          input.signal.throwIfAborted();
        }
        const response = await transport(base + (geminiRequest?.path ?? path), {
          method: "POST",
          headers: outgoing,
          body: geminiRequest?.body ?? imageRequest?.body ?? await input.arrayBuffer(),
          redirect: "error",
          signal: AbortSignal.any([
            input.signal,
            AbortSignal.timeout(image ? 180_000 : 15 * 60_000),
          ]),
        });
        if (!response.ok) throw await gatewayFailure(response, "INFERENCE_FAILED");
        if (geminiRequest) return await normalizeGeminiImageResponse(response);
        const safeHeaders = new Headers({
          "Cache-Control": "no-store",
          "Content-Type":
            response.headers.get("content-type") || "application/json",
        });
        return new Response(image ? await boundedImageResponse(response) : response.body, {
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
