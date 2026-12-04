import { createPasswordCredential } from "./passwords.ts";
import { createAccountSecurity } from "./account-security.ts";
import { loginPage } from "./login-page.ts";
import { z } from "zod";
import type { AuthClientType } from "@cindy/auth-client";
import { parseListModelsResponse } from "@cindy/model-providers";
import {
  ServiceError,
  type AccountRecord,
  type GatewayAdapter,
  type GatewayDeployment,
  type GatewayMode,
  type GatewayAccount,
  type Region,
  type StateStore,
} from "./contracts.ts";
import { createSessions, digest, equalSecret, secret } from "./sessions.ts";
import { isPresetAvatarUrl, servePresetAvatar } from "./preset-avatars.ts";
import { validateAuthRedirect } from "./auth-redirect.ts";
import { readBoundedBody } from "./request-body.ts";
import { gatewayImageGuide } from "./gateway-images.ts";
import { gatewayModelBasename } from "./gateway-model-catalog.ts";

import type { IdentityCardIssuer } from "./identity-cards.ts";
import type { ConnectionTokens } from "./connection-tokens.ts";

interface Authorization {
  deviceId: string;
  clientType: AuthClientType;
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
  gatewayUserId?: number;
  gatewayDeploymentId?: string;
  credentialRevision?: string;
  deviceId: string;
  challenge: string;
  expiresAt: number;
}
type VerifiedIdentity = Pick<AuthorizationCode, "accountId" | "gatewayUserId" | "gatewayDeploymentId" | "credentialRevision">;
const nonempty = z.string().min(1).max(256);
const verifier = z.string().regex(/^[A-Za-z0-9._~-]{43,128}$/);
const challenge = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const loginName = z.string().trim().min(1).max(128);
const passwordInput = z.string().min(1).max(1024);
const jsonHeaders = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store",
};
const loginPagePolicy = (formAction = "'self'"): string =>
  `default-src 'none'; style-src 'unsafe-inline'; form-action ${formAction}; frame-ancestors 'none'; base-uri 'none'`;
const browserHeaders = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": loginPagePolicy(),
  "Referrer-Policy": "same-origin",
  "X-Content-Type-Options": "nosniff",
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

export interface ModelAuthorizationRequest {
  kind: "inference" | "account";
  token: string;
}
export interface ModelAuthorization {
  deploymentId: string;
  sessionId: string;
  bindingId: string;
  gateway: GatewayAccount;
}

/** 标准 Request/Response 边界便于合同验证，不依赖 Electron 或网关部署。 */
export function createAccountService(options: {
  store: StateStore;
  gateway: GatewayAdapter;
  signingKey: Uint8Array;
  publicUrl: string;
  region: Region;
  deployment?: GatewayDeployment;
  internationalGateway?: { deployment: GatewayDeployment; adapter: GatewayAdapter; modelsEnabled: boolean };
  gatewayMode?: GatewayMode;
  /** 固定发行配置；仅改变官方模型凭据的服务入口，不接受请求覆盖。 */
  modelGatewayEndpoint?: string;
  webCallbackUrl?: string;
  mobileWebCallbackUrl?: string;
  now?: () => number;
  identityCards?: IdentityCardIssuer;
  connectionTokens?: ConnectionTokens;
}) {
  const now = options.now ?? Date.now;
  const origin = new URL(options.publicUrl).origin;
  let modelGatewayEndpoint = `${origin}/gateway`;
  if (options.modelGatewayEndpoint !== undefined) {
    const target = new URL(options.modelGatewayEndpoint);
    if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash ||
        target.pathname !== "/gateway") throw new Error("MODEL_GATEWAY_ENDPOINT_INVALID");
    modelGatewayEndpoint = target.href;
  }
  const international = options.internationalGateway;
  const sessions = createSessions({ ...options, issuer: origin, internationalDeployment: international?.deployment });
  const accountSecurity = createAccountSecurity({ ...options, issuer: origin });
  const identityOnly = options.gatewayMode === "identity-only";
  const nativeGatewayEnabled = options.gatewayMode !== "disabled" && !!options.deployment &&
    typeof options.gateway.authenticateIdentity === "function";
  const pending = new Map<string, Authorization>();
  const codes = new Map<string, AuthorizationCode>();
  const limits = new Map<string, { count: number; until: number }>();
  const cookieFlags = `Path=/api/auth/account; HttpOnly; SameSite=Lax${origin.startsWith("https:") ? "; Secure" : ""}`;

  function clean(): void {
    for (const [key, entry] of pending)
      if (entry.expiresAt + 5 * 60_000 <= now()) pending.delete(key);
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
  function limitAccountLogin(address: string, method: "local" | "gateway", username: string): void {
    limit(`login:${address}`, 30);
    limit(`account:${method}:${digest(username.toLowerCase())}`, 10);
  }
  function checkAuthorizationDeadline(expiresAt: number, signal: AbortSignal): void {
    if (expiresAt <= now() || signal.aborted)
      throw new ServiceError("AUTHORIZATION_EXPIRED", 401);
  }
  async function verifyGatewayCredentials(username: string, password: string, signal: AbortSignal) {
    if (international?.adapter.authenticateIdentity) {
      try {
        const account = await international.adapter.authenticateIdentity(username, password, signal);
        return { account, deploymentId: international.deployment.id };
      } catch (error) {
        if (signal.aborted || !(error instanceof ServiceError) || error.code !== "INVALID_CREDENTIALS") throw error;
      }
    }
    if (!options.deployment) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
    if (!options.gateway.authenticateIdentity)
      throw new ServiceError("IDENTITY_VERIFICATION_UNAVAILABLE", 503);
    const account = await options.gateway.authenticateIdentity(username, password, signal);
    return { account, deploymentId: options.deployment.id };
  }
  async function verifyGatewayIdentity(username: string, password: string, expiresAt: number, signal: AbortSignal): Promise<VerifiedIdentity> {
    const { account, deploymentId } = await verifyGatewayCredentials(username, password, signal);
    checkAuthorizationDeadline(expiresAt, signal);
    return { accountId: await sessions.registerIdentity(account, expiresAt, signal, deploymentId),
      gatewayUserId: account.id, gatewayDeploymentId: deploymentId };
  }
  function modelGatewayFor(account: AccountRecord): GatewayAdapter | undefined {
    const deployment = sessions.deploymentFor(account);
    if (identityOnly || !deployment) return;
    if (international && deployment.id === international.deployment.id)
      return international.modelsEnabled ? international.adapter : undefined;
    return options.gateway;
  }
  /** 内部模型桥只取得本次有效绑定；与公开入口共用同一会话正本和区域裁决。 */
  async function authorizeModel(input: ModelAuthorizationRequest, signal?: AbortSignal): Promise<ModelAuthorization> {
    if (signal?.aborted) throw new ServiceError("SERVICE_UNAVAILABLE", 503);
    if (!input || !["inference", "account"].includes(input.kind) || typeof input.token !== "string" ||
        !input.token || input.token.length > (input.kind === "inference" ? 256 : 8192) || /\s/.test(input.token))
      throw new ServiceError("UNAUTHORIZED", 401);
    const { session, account } = input.kind === "inference"
      ? sessions.inference(input.token) : await sessions.authenticate(input.token);
    if (signal?.aborted) throw new ServiceError("SERVICE_UNAVAILABLE", 503);
    const deployment = sessions.deploymentFor(account);
    if (!deployment || !modelGatewayFor(account)) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
    // authenticate 有异步验签窗口；其后按当前会话重新读取绑定，不能混用旧 bindingId 与新密钥。
    const binding = sessions.binding(session.id);
    const gateway = sessions.gateway(session.id);
    if (!binding.binding || binding.deploymentId !== deployment.id)
      throw new ServiceError("GATEWAY_BINDING_REQUIRED", 409);
    return { deploymentId: deployment.id, sessionId: session.id, bindingId: binding.binding.id,
      gateway: { id: gateway.id, username: gateway.username, displayName: gateway.displayName,
        cookie: gateway.cookie, apiKey: gateway.apiKey } };
  }
  function issueAuthorizationCode(identity: VerifiedIdentity, deviceId: string, codeChallenge: string): string {
    if (codes.size >= 1000) throw new ServiceError("SERVICE_CAPACITY", 503);
    const code = secret();
    codes.set(digest(code), { ...identity, deviceId, challenge: codeChallenge, expiresAt: now() + 60_000 });
    return code;
  }
  function form(
    id: string,
    auth: Authorization,
    error = "",
    status = 200,
  ): Response {
    // 额外保留过期请求上下文，供用户显式重新打开表单；不延长授权有效期。
    const restartUrl = auth.expiresAt <= now() ? "/api/auth/account/authorize?" + new URLSearchParams({
      device_id: auth.deviceId, client_type: auth.clientType, client_state: auth.state,
      code_challenge_method: "S256", code_challenge: auth.challenge, redirect_uri: auth.redirectUri,
    }).toString() : undefined;
    const content = loginPage(id, auth.csrf, error, restartUrl, {
      gatewayConfigured: !!options.deployment, modelGatewayAvailable: !identityOnly,
    });
    const headers = new Headers(browserHeaders);
    if (auth.clientType !== "mobile") {
      // Chromium 会对表单提交后的导航继续执行 form-action。只使用已核准并解析过的回跳。
      const callback = new URL(auth.redirectUri);
      headers.set("Content-Security-Policy", loginPagePolicy(`'self' ${callback.origin}${callback.pathname}`));
    }
    headers.set("Set-Cookie", `olume_authorization=${auth.cookie}; Max-Age=300; ${cookieFlags}`);
    return new Response(content, { status, headers });
  }

  function browserFailure(id: string, auth: Authorization, error: unknown): Response {
    const failure = error instanceof ServiceError ? error : new ServiceError("SERVICE_UNAVAILABLE", 503);
    const messages: Record<string, string> = {
      GATEWAY_NOT_CONFIGURED: "当前未配置通道登录，请使用独立 OLUME 密码。",
      INVALID_CREDENTIALS: "暂时无法登录，请检查账户信息。",
      ACCOUNT_DISABLED: "此通道账户暂不可用，请联系通道服务方。",
      MFA_REQUIRED: "此账户需要二次验证，当前登录入口尚不支持。",
      LOGIN_NAME_UNAVAILABLE: "该 OLUME 登录名已被使用，请选择其他登录名。",
      PASSWORD_ALREADY_ENROLLED: "此身份已设置独立密码。请使用独立密码或原通道账户登录。",
      INVALID_LOGIN_NAME: "登录名须为 3–64 个英文字母、数字、点、下划线或短横线。",
      INVALID_PASSWORD: "请使用 15–128 个字符的独立密码，避免全相同字符，并确保两次输入一致。",
      LOGIN_IDENTITY_NOT_ENROLLED: "请使用该身份原先的登录通道账户；模型连接不作为登录身份。",
      AUTHORIZATION_EXPIRED: "登录验证已过期，请重新打开表单。",
      RATE_LIMITED: "尝试过于频繁，请按下方等待时间稍后再试。",
      PASSWORD_SERVICE_BUSY: "密码服务繁忙，请稍后重新提交。",
    };
    const wait = failure.retryAfter === undefined ? "" : ` 请等待 ${failure.retryAfter} 秒。`;
    const response = form(id, auth, (messages[failure.code] ?? "服务暂时不可用，请稍后重试；也可回到应用重新发起登录。") + wait, failure.status);
    response.headers.set("X-Auth-Error", failure.code);
    if (failure.retryAfter !== undefined) response.headers.set("Retry-After", String(failure.retryAfter));
    return response;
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
    if (path === "/.well-known/openid-configuration" && ["GET", "HEAD"].includes(request.method)) {
      // 原投稿消费者只需可信issuer；不宣称完整OIDC，也不把名片JWKS当登录密钥。
      return new Response(request.method === "HEAD" ? null : JSON.stringify({ issuer: origin, olume_membership_v: 1 }), {
        headers: { ...jsonHeaders, "X-Content-Type-Options": "nosniff" },
      });
    }
    if (route === "GET /.well-known/jwks.json" && options.identityCards) {
      if (!options.identityCards.ready()) throw new ServiceError("IDENTITY_CARD_UNAVAILABLE", 503);
      try { return json(options.identityCards.readKeys()); }
      catch { throw new ServiceError("IDENTITY_CARD_UNAVAILABLE", 503); }
    }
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
        nativeAccountPassword: true,
        ...(nativeGatewayEnabled ? { nativeGatewayPassword: true } : {}),
      });
    if (route === "POST /api/auth/account/native/authorize") {
      const mediaType = request.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
      if (mediaType !== "application/json" || request.headers.has("cookie"))
        throw new ServiceError("INVALID_REQUEST");
      const input = z.object({
        method: z.enum(["local", "gateway"]).default("local"),
        username: loginName,
        password: passwordInput,
        deviceId: nonempty,
        codeChallenge: challenge,
        codeChallengeMethod: z.literal("S256"),
      }).strict().parse(JSON.parse(new TextDecoder().decode(await readBoundedBody(request))));
      if (input.method === "gateway" && !nativeGatewayEnabled)
        throw new ServiceError("IDENTITY_VERIFICATION_UNAVAILABLE", 503);
      limitAccountLogin(clientAddress, input.method, input.username);
      if (codes.size >= 1000) throw new ServiceError("SERVICE_CAPACITY", 503);
      const expiresAt = now() + 60_000;
      const identity = input.method === "local"
        ? await sessions.passwordLogin(input.username, input.password)
        : await verifyGatewayIdentity(input.username, input.password, expiresAt, request.signal);
      checkAuthorizationDeadline(expiresAt, request.signal);
      return json({ code: issueAuthorizationCode(identity, input.deviceId, input.codeChallenge) });
    }
    if (route === "GET /api/auth/account/authorize") {
      limit(`authorize:${clientAddress}`, 60);
      if (new Set(url.searchParams.keys()).size !== [...url.searchParams.keys()].length)
        throw new ServiceError("INVALID_REQUEST");
      const query = Object.fromEntries(url.searchParams);
      const input = z
        .object({
          device_id: nonempty,
          client_type: z.enum(["desktop", "mobile", "web"]),
          client_state: nonempty,
          code_challenge_method: z.literal("S256"),
          code_challenge: challenge,
          redirect_uri: z.string().url().max(512),
        })
        .parse(query);
      validateAuthRedirect(input.redirect_uri, input.client_type, options.region, options.webCallbackUrl, options.mobileWebCallbackUrl);
      if (pending.size >= 1000 || codes.size >= 1000)
        throw new ServiceError("SERVICE_CAPACITY", 503);
      const id = secret();
      const auth: Authorization = {
        deviceId: input.device_id,
        clientType: input.client_type,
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
          method: z.enum(["gateway", "password", "enroll"]).default("gateway"),
          login: z.string().max(64).optional(),
          newPassword: z.string().max(1024).optional(),
          confirmPassword: z.string().max(1024).optional(),
          authorization: nonempty,
          csrf: nonempty,
          username: loginName,
          password: passwordInput,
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
      if (auth.expiresAt <= now())
        return browserFailure(input.authorization, auth, new ServiceError("AUTHORIZATION_EXPIRED", 403));
      auth.busy = true;
      try {
        limitAccountLogin(clientAddress, input.method === "password" ? "local" : "gateway", input.username);
        let identity: VerifiedIdentity;
        if (input.method === "password") {
          identity = await sessions.passwordLogin(input.username, input.password);
        } else if (input.method === "enroll") {
          if (!input.login || !input.newPassword || input.newPassword !== input.confirmPassword)
            throw new ServiceError("INVALID_PASSWORD");
          // 只接受本次表单提交的原登录秘密；不复用 bearer、Cookie 或模型账户绑定。
          const { account: verified, deploymentId } = await verifyGatewayCredentials(input.username, input.password, request.signal);
          checkAuthorizationDeadline(auth.expiresAt, request.signal);
          const credential = await createPasswordCredential(input.login, input.newPassword, now());
          const accountId = await sessions.enrollPassword(verified, credential, auth.expiresAt, request.signal, deploymentId);
          identity = { accountId, credentialRevision: credential.revision };
        } else {
          identity = await verifyGatewayIdentity(input.username, input.password, auth.expiresAt, request.signal);
        }
        checkAuthorizationDeadline(auth.expiresAt, request.signal);
        const code = issueAuthorizationCode(identity, auth.deviceId, auth.challenge);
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
        return browserFailure(input.authorization, auth, error);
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
        !code || code.expiresAt <= now() ||
        code.deviceId !== input.deviceId ||
        !equalSecret(code.challenge, digest(input.codeVerifier))
      )
        throw new ServiceError("INVALID_AUTH_CODE", 401);
      codes.delete(key);
      try {
        return json({
          status: "ok",
          ...(await sessions.issue(code.accountId, code.deviceId, code.gatewayUserId, code.credentialRevision, code.gatewayDeploymentId)),
        });
      } catch (error) {
        // 手机消费者用此终止码清理 PendingOAuth，允许重新发起登录。
        if (error instanceof ServiceError && error.code === "INVALID_GRANT")
          throw new ServiceError("INVALID_AUTH_CODE", 401);
        throw error;
      }
    }
    if (path.startsWith("/gateway/")) {
      if (identityOnly) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
      const key = request.headers.has("authorization")
        ? bearer(request)
        : (request.headers.get("x-api-key") ?? "");
      if (!key || key.length > 256) throw new ServiceError("UNAUTHORIZED", 401);
      const { gateway, account, session } = sessions.inference(key);
      const modelGateway = modelGatewayFor(account);
      if (!modelGateway) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
      return modelGateway.infer(
        gateway,
        request,
        path.slice("/gateway".length),
        () => {
          const current = sessions.inference(key);
          if (current.session.id !== session.id || current.session.bindingId !== session.bindingId ||
              modelGatewayFor(current.account) !== modelGateway || current.gateway.apiKey !== gateway.apiKey)
            throw new ServiceError("GATEWAY_BINDING_CHANGED", 409);
        },
      );
    }
    const { account, session, expiresAt } = await sessions.authenticate(bearer(request));
    const modelGateway = modelGatewayFor(account);
    if (!modelGateway) {
      if (route === "GET /api/olume/gateway-binding")
        return json({ deploymentId: null, binding: null, configured: false });
      if (path.startsWith("/api/model-access/") || path === "/api/olume/usage" || path === "/api/olume/balance" ||
          route === "POST /api/olume/gateway-binding")
        throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
    }
    if (route === "POST /api/auth/connections/token") {
      // 只有宿主显式提供真实组织授权源和独立签名器时才可启用。
      if (!options.connectionTokens) throw new ServiceError("CONNECTION_AUTHORITY_UNAVAILABLE", 503);
      limit(`connection-token:${session.accountId}`, 60);
      const input: unknown = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 2048)));
      return json(await options.connectionTokens.issue(bearer(request), input, request.signal));
    }
    if (route === "POST /api/olume/account/password" || route === "POST /api/olume/account/sessions/revoke") {
      limit(`account-security:${session.accountId}`, 10);
      const body = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 4096)));
      const password = z.string().min(1).max(1024);
      if (route === "POST /api/olume/account/password") {
        const input = z.object({ currentPassword: password, newPassword: password }).strict().parse(body);
        return json(await accountSecurity.changePassword(bearer(request), input.currentPassword, input.newPassword, request.signal));
      }
      const input = z.object({ currentPassword: password }).strict().parse(body);
      return json(await accountSecurity.revokeAllSessions(bearer(request), input.currentPassword, request.signal));
    }
    if (route === "POST /api/me/identity-card" && options.identityCards) {
      if (!options.identityCards.ready()) throw new ServiceError("IDENTITY_CARD_UNAVAILABLE", 503);
      limit(`identity-card:${session.accountId}`, 60);
      const input: unknown = JSON.parse(new TextDecoder().decode(await readBoundedBody(request, 2048)));
      const principal = { ownerId: session.accountId, region: account.region, deviceId: session.deviceId,
        sessionId: session.id, expiresAt };
      const profile = sessions.readIdentityCardProfile(principal);
      const result = await options.identityCards.issue(profile, input).catch(error => {
        if (!options.identityCards!.ready()) throw new ServiceError("IDENTITY_CARD_UNAVAILABLE", 503);
        throw error;
      });
      // 签名是异步操作，返回前必须再次核实同一会话，禁止迟到成功。
      sessions.readIdentityCardProfile(principal);
      if (request.signal.aborted) throw new ServiceError("USER_CANCELLED", 409);
      return json(result);
    }
    if (route === "GET /api/olume/gateway-binding")
      return json(sessions.binding(session.id));
    if (route === "POST /api/olume/gateway-binding") {
      if (!modelGateway) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
      limit(`binding:${session.accountId}`, 10);
      const input = z.object({
        deploymentId: nonempty,
        expectedBindingId: z.string().uuid().nullable(),
        username: z.string().trim().min(1).max(128),
        password: z.string().min(1).max(1024),
      }).strict().parse(
        JSON.parse(new TextDecoder().decode(await readBoundedBody(request))),
      );
      const current = sessions.binding(session.id);
      if (input.deploymentId !== current.deploymentId)
        throw new ServiceError("GATEWAY_DEPLOYMENT_CHANGED", 409);
      if ((current.binding?.id ?? null) !== input.expectedBindingId)
        throw new ServiceError("GATEWAY_BINDING_CHANGED", 409);
      const gateway = await modelGateway.login(input.username, input.password, request.signal);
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
      return json({ endpoint: modelGatewayEndpoint, apiKey });
    }
    if (modelGateway && route === "GET /api/model-access/models") {
      if (url.searchParams.get("schemaVersion") !== "5")
        throw new ServiceError("UNSUPPORTED_MODEL_SCHEMA");
      const catalog = await modelGateway.models(
        sessions.gateway(session.id),
        request.signal,
      );
      if (!parseListModelsResponse(catalog).ok)
        throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
      return json(catalog);
    }
    if (modelGateway?.imageModels && (
      route === "GET /api/model-access/invocation-guide" || route === "GET /api/model-access/invocation-guides"
    )) {
      const modelId = url.searchParams.get("modelId");
      const one = route === "GET /api/model-access/invocation-guide";
      if (one && (!modelId || modelId.length > 256)) throw new ServiceError("INVALID_REQUEST");
      const gateway = sessions.gateway(session.id);
      const models = await modelGateway.imageModels(gateway, request.signal);
      const current = await sessions.authenticate(bearer(request));
      if (modelGatewayFor(current.account) !== modelGateway || sessions.gateway(session.id).apiKey !== gateway.apiKey)
        throw new ServiceError("GATEWAY_BINDING_CHANGED", 409);
      if (one) {
        const model = models.find(({ id }) => gatewayModelBasename(id) === modelId);
        if (!model) throw new ServiceError("MEDIA_INVOCATION_GUIDE_NOT_FOUND", 404);
        return json(gatewayImageGuide(model));
      }
      return json({ guides: models.slice(0, 256).map((model) => ({ ...gatewayImageGuide(model), modelId: model.id })) });
    }
    if (modelGateway && route === "GET /api/olume/usage")
      return json(await modelGateway.usage(sessions.gateway(session.id), request.signal));
    if (route === "GET /api/olume/balance") {
      if (!modelGateway?.balance) throw new ServiceError("SERVICE_NOT_CONFIGURED", 404);
      return json(await modelGateway.balance(sessions.gateway(session.id), request.signal));
    }
    throw new ServiceError("SERVICE_NOT_CONFIGURED", 404);
  }

  const handler = async (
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
      const browserRequest = new URL(request.url).pathname === "/api/auth/account/submit";
      const response = browserRequest
        ? new Response(loginPage("", "", "登录请求无效或已结束。", null), { status: failure.status, headers: browserHeaders })
        : json({ error: { code: failure.code, message: failure.code } }, failure.status);
      if (browserRequest) response.headers.set("X-Auth-Error", failure.code);
      if (failure.status === 429 && failure.retryAfter !== undefined)
        response.headers.set("Retry-After", String(failure.retryAfter));
      return response;
    }
  };
  return Object.assign(handler, { authorizeModel });
}
