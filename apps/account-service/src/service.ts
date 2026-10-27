import { z } from "zod";
import { parseListModelsResponse } from "@cindy/model-providers";
import {
  ServiceError,
  type GatewayAdapter,
  type GatewayDeployment,
  type Region,
  type StateStore,
} from "./contracts.ts";
import { createSessions, digest, equalSecret, secret } from "./sessions.ts";
import { isPresetAvatarUrl, servePresetAvatar } from "./preset-avatars.ts";

interface Authorization {
  deviceId: string;
  redirectUri: string;
  challenge: string;
  state: string;
  csrf: string;
  cookie: string;
  expiresAt: number;
  busy?: boolean;
}
interface AuthorizationCode {
  accountId: string;
  gatewayUserId: number;
  deviceId: string;
  challenge: string;
  expiresAt: number;
}
const nonempty = z.string().min(1).max(256);
const verifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
const jsonHeaders = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: jsonHeaders });
const bearer = (request: Request): string => {
  const value = /^Bearer ([^\s]+)$/.exec(
    request.headers.get("authorization") ?? "",
  )?.[1];
  if (!value || value.length > 8192)
    throw new ServiceError("UNAUTHORIZED", 401);
  return value;
};
const escape = (value: string): string =>
  value.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ]!,
  );

export async function readBoundedBody(
  request: Request,
  maximum = 16_384,
): Promise<Uint8Array> {
  if (Number(request.headers.get("content-length")) > maximum)
    throw new ServiceError("BODY_TOO_LARGE", 413);
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > maximum) {
        await reader.cancel();
        throw new ServiceError("BODY_TOO_LARGE", 413);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

/** 标准 Request/Response 边界便于合同验证，不依赖 Electron 或网关部署。 */
export function createAccountService(options: {
  store: StateStore;
  gateway: GatewayAdapter;
  signingKey: Uint8Array;
  publicUrl: string;
  region: Region;
  deployment: GatewayDeployment;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const origin = new URL(options.publicUrl).origin;
  const sessions = createSessions({ ...options, issuer: origin });
  const pending = new Map<string, Authorization>();
  const codes = new Map<string, AuthorizationCode>();
  const limits = new Map<string, { count: number; until: number }>();
  const cookieFlags = `Path=/api/auth/account; HttpOnly; SameSite=Lax${origin.startsWith("https:") ? "; Secure" : ""}`;

  function clean(): void {
    for (const [key, entry] of pending)
      if (entry.expiresAt <= now()) pending.delete(key);
    for (const [key, entry] of codes)
      if (entry.expiresAt <= now()) codes.delete(key);
    for (const [key, entry] of limits)
      if (entry.until <= now()) limits.delete(key);
  }
  function limit(key: string, maximum: number): void {
    const entry = limits.get(key) ?? { count: 0, until: now() + 10 * 60_000 };
    if (entry.count >= maximum || limits.size >= 10_000)
      throw new ServiceError("RATE_LIMITED", 429, 600);
    entry.count++;
    limits.set(key, entry);
  }
  function form(
    id: string,
    auth: Authorization,
    error = "",
    status = 200,
  ): Response {
    const content = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>OLUME 登录</title><style>body{font:16px system-ui;background:#f4f1fb;color:#24202e;max-width:420px;margin:12vh auto;padding:24px}main{background:white;border-radius:24px;padding:32px;box-shadow:0 16px 60px #563c8020}h1{letter-spacing:.05em}label{display:block;margin:20px 0 8px}input,button{box-sizing:border-box;width:100%;padding:12px;border-radius:10px;border:1px solid #d7d1df;font:inherit}button{background:#6a45b6;color:white;border:0;margin-top:24px;cursor:pointer}p{line-height:1.6;color:#61596e}.error{color:#a12634}</style><main><h1>OLUME</h1><p>登录后连接 OLUME 工作台。当前使用已有的通道账户。</p>${error ? `<p class="error" role="alert">${escape(error)}</p>` : ""}<form method="post" action="/api/auth/account/submit"><input type="hidden" name="authorization" value="${escape(id)}"><input type="hidden" name="csrf" value="${escape(auth.csrf)}"><label for="username">账户</label><input id="username" name="username" autocomplete="username" maxlength="128" required><label for="password">密码</label><input id="password" name="password" type="password" autocomplete="current-password" maxlength="1024" required><button type="submit">登录并连接</button></form><p>关闭此页面可取消登录。新用户注册、密码找回和二次验证暂未在此提供。</p></main></html>`;
    return new Response(content, {
      status,
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
        "Referrer-Policy": "no-referrer",
        "X-Content-Type-Options": "nosniff",
        "Set-Cookie": `olume_authorization=${auth.cookie}; Max-Age=300; ${cookieFlags}`,
      },
    });
  }

  async function handle(
    request: Request,
    clientAddress = "local",
  ): Promise<Response> {
    clean();
    const url = new URL(request.url);
    const path = url.pathname;
    const route = `${request.method} ${path}`;
    if (
      request.method !== "GET" &&
      request.headers.has("origin") &&
      request.headers.get("origin") !== origin
    )
      throw new ServiceError("ORIGIN_REJECTED", 403);
    if (path.startsWith("/assets/avatars/"))
      return servePresetAvatar(request);
    if (route === "GET /healthz")
      return json({ status: "ok", region: options.region });
    if (route === "GET /api/auth/providers")
      return json({
        region: options.region,
        attribution: "email",
        email: false,
        phone: false,
        social: [],
        account: true,
      });
    if (route === "GET /api/auth/account/authorize") {
      limit(`authorize:${clientAddress}`, 60);
      const query = Object.fromEntries(url.searchParams);
      const input = z
        .object({
          device_id: nonempty,
          client_type: z.literal("desktop"),
          client_state: nonempty,
          code_challenge_method: z.literal("S256"),
          code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
          redirect_uri: z.string().url().max(512),
        })
        .parse(query);
      const redirect = new URL(input.redirect_uri);
      if (
        redirect.protocol !== "http:" ||
        redirect.hostname !== "127.0.0.1" ||
        !redirect.port ||
        redirect.pathname !== "/auth/callback" ||
        redirect.username ||
        redirect.password ||
        redirect.search ||
        redirect.hash
      )
        throw new ServiceError("INVALID_REDIRECT_URI");
      if (pending.size >= 1000 || codes.size >= 1000)
        throw new ServiceError("SERVICE_CAPACITY", 503);
      const id = secret();
      const auth: Authorization = {
        deviceId: input.device_id,
        redirectUri: input.redirect_uri,
        challenge: input.code_challenge,
        state: input.client_state,
        csrf: secret(),
        cookie: secret(),
        expiresAt: now() + 5 * 60_000,
      };
      pending.set(id, auth);
      return form(id, auth);
    }
    if (route === "POST /api/auth/account/submit") {
      if (
        request.headers.get("origin") !== origin ||
        !request.headers
          .get("content-type")
          ?.startsWith("application/x-www-form-urlencoded")
      )
        throw new ServiceError("ORIGIN_REJECTED", 403);
      const data = new URLSearchParams(
        new TextDecoder().decode(await readBoundedBody(request)),
      );
      const input = z
        .object({
          authorization: nonempty,
          csrf: nonempty,
          username: z.string().trim().min(1).max(128),
          password: z.string().min(1).max(1024),
        })
        .parse(Object.fromEntries(data));
      const auth = pending.get(input.authorization);
      const cookie =
        request.headers
          .get("cookie")
          ?.split(";")
          .map((v) => v.trim())
          .find((v) => v.startsWith("olume_authorization="))
          ?.slice("olume_authorization=".length) ?? "";
      if (
        !auth ||
        auth.busy ||
        !equalSecret(auth.csrf, input.csrf) ||
        !equalSecret(auth.cookie, cookie)
      )
        throw new ServiceError("INVALID_AUTHORIZATION", 403);
      limit(`login:${clientAddress}`, 30);
      limit(`account:${digest(input.username.toLowerCase())}`, 10);
      auth.busy = true;
      try {
        const account = await options.gateway.login(
          input.username,
          input.password,
          request.signal,
        );
        if (auth.expiresAt <= now() || request.signal.aborted)
          throw new ServiceError("AUTHORIZATION_EXPIRED", 401);
        const accountId = await sessions.register(account, request.signal);
        const code = secret();
        codes.set(digest(code), {
          accountId,
          gatewayUserId: account.id,
          deviceId: auth.deviceId,
          challenge: auth.challenge,
          expiresAt: now() + 60_000,
        });
        pending.delete(input.authorization);
        const redirect = new URL(auth.redirectUri);
        redirect.search = new URLSearchParams({
          code,
          state: auth.state,
        }).toString();
        return new Response(null, {
          status: 303,
          headers: {
            Location: redirect.toString(),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "Set-Cookie": `olume_authorization=; Max-Age=0; ${cookieFlags}`,
          },
        });
      } catch (error) {
        auth.busy = false;
        if (
          error instanceof ServiceError &&
          ["INVALID_CREDENTIALS", "MFA_REQUIRED", "ACCOUNT_DISABLED"].includes(
            error.code,
          )
        ) {
          return form(
            input.authorization,
            auth,
            error.code === "MFA_REQUIRED"
              ? "此账户需要二次验证，当前登录入口尚不支持。"
              : "暂时无法登录，请检查账户信息。",
            error.status,
          );
        }
        throw error;
      }
    }
    if (
      route === "POST /api/auth/token" ||
      route === "POST /api/auth/refresh"
    ) {
      limit(`token:${clientAddress}`, 120);
      const raw: unknown = JSON.parse(
        new TextDecoder().decode(await readBoundedBody(request)),
      );
      if (path.endsWith("/refresh")) {
        const input = z
          .object({
            refreshToken: z.string().min(1).max(256),
            deviceId: nonempty,
          })
          .parse(raw);
        return json(await sessions.refresh(input.refreshToken, input.deviceId));
      }
      const input = z
        .object({
          grantType: z.literal("authorization_code"),
          code: nonempty,
          codeVerifier: verifier,
          deviceId: nonempty,
        })
        .parse(raw);
      const key = digest(input.code);
      const code = codes.get(key);
      if (
        !code ||
        code.deviceId !== input.deviceId ||
        !equalSecret(code.challenge, digest(input.codeVerifier))
      )
        throw new ServiceError("INVALID_GRANT", 401);
      codes.delete(key);
      return json({
        status: "ok",
        ...(await sessions.issue(code.accountId, code.deviceId, code.gatewayUserId)),
      });
    }
    if (path.startsWith("/gateway/")) {
      const key = request.headers.has("authorization")
        ? bearer(request)
        : (request.headers.get("x-api-key") ?? "");
      if (!key || key.length > 256) throw new ServiceError("UNAUTHORIZED", 401);
      const { gateway } = sessions.inference(key);
      return options.gateway.infer(
        gateway,
        request,
        path.slice("/gateway".length),
      );
    }
    const { account, session } = await sessions.authenticate(bearer(request));
    if (route === "GET /api/olume/gateway-binding")
      return json(sessions.binding(session.id));
    if (route === "POST /api/olume/gateway-binding") {
      limit(`binding:${session.accountId}`, 10);
      const input = z.object({
        deploymentId: nonempty,
        expectedBindingId: z.string().uuid().nullable(),
        username: z.string().trim().min(1).max(128),
        password: z.string().min(1).max(1024),
      }).strict().parse(
        JSON.parse(new TextDecoder().decode(await readBoundedBody(request))),
      );
      if (input.deploymentId !== options.deployment.id)
        throw new ServiceError("GATEWAY_DEPLOYMENT_CHANGED", 409);
      if ((sessions.binding(session.id).binding?.id ?? null) !== input.expectedBindingId)
        throw new ServiceError("GATEWAY_BINDING_CHANGED", 409);
      const gateway = await options.gateway.login(input.username, input.password, request.signal);
      await sessions.rebind(session.id, input.expectedBindingId, gateway, request.signal);
      return json(sessions.binding(session.id));
    }
    if (route === "PATCH /api/me/profile") {
      const input = z.object({
        displayName: z.string().trim().min(1).max(80)
          .refine((value) => !/[\u0000-\u001f\u007f]/.test(value)).optional(),
        avatarUrl: z.string().refine((value) => isPresetAvatarUrl(value, origin)).optional(),
      }).strict().refine(
        (value) => value.displayName !== undefined || value.avatarUrl !== undefined,
      ).parse(
        JSON.parse(new TextDecoder().decode(await readBoundedBody(request))),
      );
      return json({ membership: await sessions.updateProfile(session.id, input, request.signal) });
    }
    if (route === "GET /api/me")
      return json({
        membership: account.membership,
        passportId: account.membership.passportId,
        identities: [account.membership],
      });
    if (route === "POST /api/auth/logout") {
      await sessions.revoke(session.id);
      return json({ status: "ok" });
    }
    if (route === "GET /api/auth/account/deletion")
      return json({ available: false, manualAppleRevocationRequired: false });
    if (
      route === "GET /api/model-access/credentials" ||
      route === "POST /api/model-access/credentials/rotate"
    ) {
      sessions.gateway(session.id);
      const apiKey =
        request.method === "POST"
          ? await sessions.rotateInference(session.id)
          : session.inferenceToken;
      return json({ endpoint: `${origin}/gateway`, apiKey });
    }
    if (route === "GET /api/model-access/models") {
      if (url.searchParams.get("schemaVersion") !== "5")
        throw new ServiceError("UNSUPPORTED_MODEL_SCHEMA");
      const catalog = await options.gateway.models(
        sessions.gateway(session.id),
        request.signal,
      );
      if (!parseListModelsResponse(catalog).ok)
        throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      return json(catalog);
    }
    if (route === "GET /api/olume/usage")
      return json(await options.gateway.usage(sessions.gateway(session.id), request.signal));
    throw new ServiceError("SERVICE_NOT_CONFIGURED", 404);
  }

  return async (
    request: Request,
    clientAddress?: string,
  ): Promise<Response> => {
    try {
      return await handle(request, clientAddress);
    } catch (error) {
      const failure =
        error instanceof ServiceError
          ? error
          : new ServiceError(
              error instanceof z.ZodError || error instanceof SyntaxError
                ? "INVALID_REQUEST"
                : "SERVICE_UNAVAILABLE",
              error instanceof z.ZodError || error instanceof SyntaxError
                ? 400
                : 503,
            );
      const response = json(
        { error: { code: failure.code, message: failure.code } },
        failure.status,
      );
      if (failure.status === 429 && failure.retryAfter !== undefined)
        response.headers.set("Retry-After", String(failure.retryAfter));
      return response;
    }
  };
}
