import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { build } from "esbuild";
import { CindyAuthClient, type AuthClientType, type AuthTokenPair } from "@cindy/auth-client";
import { createAccountService } from "../service.ts";
import { createAccountHttpServer } from "../http-server.ts";
import { createStateStore } from "../store.ts";
import { createSessions, digest } from "../sessions.ts";
import { MOBILE_REDIRECT_URIS } from "../auth-redirect.ts";
import { createCloudAuthenticate, createCloudReadAccountProfile } from "../cloud-authenticate.ts";
import type { Region } from "../contracts.ts";
import { matchesOAuthCallbackUrl, parseOAuthCallbackUrl } from "./upstream-mobile/oauthCallback.ts";

interface MobilePkce {
  createPkcePair(): Promise<{ codeVerifier: string; codeChallenge: string }>;
  createState(): string;
}
let mobile: MobilePkce;
beforeAll(async () => {
  // 原手机算法不改；仅替换不能在 Node 运行的 Expo crypto 原生边界。
  const contents = await readFile(new URL("./upstream-mobile/pkce.ts.fixture", import.meta.url), "utf8");
  const result = await build({
    stdin: { contents, loader: "ts" }, bundle: true, write: false, platform: "node", format: "esm",
    plugins: [{ name: "synthetic-expo-crypto", setup(builder) {
      builder.onResolve({ filter: /^expo-crypto$/ }, () => ({ path: "crypto", namespace: "synthetic" }));
      builder.onLoad({ filter: /.*/, namespace: "synthetic" }, () => ({ contents: `
        import { randomBytes, randomUUID, createHash } from 'node:crypto';
        export { randomUUID };
        export const CryptoDigestAlgorithm = { SHA256: 'sha256' };
        export const CryptoEncoding = { BASE64: 'base64' };
        export const getRandomBytes = randomBytes;
        export async function digestStringAsync(algorithm, text, options) {
          return createHash(algorithm).update(text).digest(options.encoding);
        }
      ` }));
    } }],
  });
  mobile = await import(/* @vite-ignore */ "data:text/javascript;base64," + Buffer.from(result.outputFiles[0].text).toString("base64"));
});

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
async function fixture(region: Region = "cn", webCallbackUrl?: string, mobileWebCallbackUrl?: string) {
  let time = Date.now();
  const store = createStateStore();
  const bridge = {
    publicUrl: "http://127.0.0.1",
    handle: async (_request: Request, _address: string): Promise<Response> => new Response(null, { status: 503 }),
  };
  const server = createAccountHttpServer(bridge);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanup.push(async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("合成监听失败");
  const origin = `http://127.0.0.1:${address.port}`;
  bridge.publicUrl = origin;
  const options = {
    store, region, signingKey: new Uint8Array(32).fill(region === "cn" ? 5 : 6), publicUrl: origin, webCallbackUrl, mobileWebCallbackUrl,
    deployment: { id: "synthetic", url: "https://gateway.example.invalid" }, now: () => time,
    gateway: {
      async authenticateIdentity(username: string, password: string) {
        if (password !== "SYNTHETIC_PASSWORD") throw new Error("合成拒绝");
        return { id: username === "other" ? 2 : 1, username, displayName: "合成姓名",
          cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_KEY" };
      },
      async login(): Promise<never> { throw new Error("禁止模型密钥开通"); },
      async models(): Promise<never> { throw new Error("禁止模型调用"); },
      async usage(): Promise<never> { throw new Error("禁止用量调用"); },
      async infer(): Promise<never> { throw new Error("禁止推理调用"); },
    },
  };
  bridge.handle = createAccountService(options);
  const sessions = createSessions({ ...options, issuer: origin });
  const client = (deviceId = "mobile-device", clientType: AuthClientType = "mobile", clientRegion = region) =>
    new CindyAuthClient({ baseUrl: origin, region: clientRegion, deviceId, clientType, fetch });
  const http = (route: string, init?: RequestInit) => fetch(origin + route, { ...init, signal: AbortSignal.timeout(5000) });
  async function authorize(auth = client(), redirect = MOBILE_REDIRECT_URIS[region]) {
    const pair = await mobile.createPkcePair();
    expect(pair.codeChallenge).toBe(digest(pair.codeVerifier));
    const state = mobile.createState();
    const url = auth.buildAuthorizeUrl({ kind: "account", providerOrConnectionId: "olume", redirectUri: redirect,
      codeChallenge: pair.codeChallenge, state });
    const response = await fetch(url);
    const html = await response.text();
    const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)?.[1] ?? "";
    return { pair, state, response, url, html, authorization: field("authorization"), csrf: field("csrf"),
      cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
  }
  async function submit(pending: Awaited<ReturnType<typeof authorize>>, overrides: Record<string, string> = {}) {
    return http("/api/auth/account/submit", { method: "POST", redirect: "manual",
      headers: { Origin: origin, Cookie: pending.cookie, "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ authorization: pending.authorization, csrf: pending.csrf,
        username: "synthetic", password: "SYNTHETIC_PASSWORD", ...overrides }) });
  }
  async function login(auth = client()) {
    const pending = await authorize(auth);
    expect(pending.response.status).toBe(200);
    const response = await submit(pending);
    expect(response.status).toBe(303);
    const url = response.headers.get("location")!;
    expect(matchesOAuthCallbackUrl(url, MOBILE_REDIRECT_URIS[region])).toBe(true);
    const callback = parseOAuthCallbackUrl(url);
    expect(callback.state).toBe(pending.state);
    const outcome = await auth.exchangeAuthorizationCode(callback.code, pending.pair.codeVerifier);
    if (outcome.status !== "ok") throw new Error("合成登录未完成");
    return outcome;
  }
  return { origin, store, sessions, client, http, authorize, submit, login, advance: (ms: number) => { time += ms; } };
}

describe("手机实际消费者与 OLUME 回环账户服务", () => {
  it.each(["cn", "global"] as const)("%s 区域：原 PKCE/回跳消费、刷新与注销闭环", async (region) => {
    const f = await fixture(region);
    const auth = f.client();
    expect((await auth.getProviders()).region).toBe(region);
    const tokens = await f.login(auth);
    const principal = await createCloudAuthenticate(f.sessions)(tokens.accessToken);
    expect(principal.deviceId).toBe("mobile-device");
    expect((await auth.getMe(tokens.accessToken)).membership).toEqual(tokens.membership);
    const refreshed = await auth.refresh(tokens.refreshToken);
    expect((await createCloudAuthenticate(f.sessions)(refreshed.accessToken)).sessionId).toBe(principal.sessionId);
    await auth.logout(refreshed.accessToken);
    await expect(auth.getMe(tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
    await expect(auth.refresh(refreshed.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
  });

  it("拒绝官方/跨区域/伪装/任意回跳以及重复参数；桌面只保留 loopback", async () => {
    const f = await fixture();
    for (const redirect of ["cindycn://auth", "olume://auth", "olumecn://auth/", "olumecn://auth.evil",
      "olumecn://user@auth", "olumecn://auth:123", "olumecn://auth?code=x", "olumecn://auth#x",
      "https://evil.invalid/auth", "http://127.0.0.1:1234/auth/callback", "olumecn://auth/../auth"]) {
      expect((await f.authorize(f.client(), redirect)).response.status).toBe(400);
    }
    expect((await f.authorize(f.client("desktop", "desktop"), "olumecn://auth")).response.status).toBe(400);
    expect((await f.authorize(f.client("desktop", "desktop"), "http://127.0.0.1:49152/auth/callback")).response.status).toBe(200);
    const pending = await f.authorize();
    expect((await fetch(pending.url + "&client_type=desktop")).status).toBe(400);
    await expect(f.client("mobile", "mobile", "global").getProviders()).rejects.toMatchObject({ code: "REGION_MISMATCH" });
  });

  it("一次性码绑定 verifier/设备/部署；错误兑换不消费正确码，重放失败", async () => {
    const f = await fixture();
    const foreign = await fixture("global");
    const pending = await f.authorize();
    const response = await f.submit(pending);
    const callback = parseOAuthCallbackUrl(response.headers.get("location")!);
    await expect(f.client().exchangeAuthorizationCode(callback.code, "x".repeat(64))).rejects.toMatchObject({ statusCode: 401, code: "INVALID_AUTH_CODE" });
    await expect(f.client("other-device").exchangeAuthorizationCode(callback.code, pending.pair.codeVerifier)).rejects.toMatchObject({ statusCode: 401, code: "INVALID_AUTH_CODE" });
    await expect(foreign.client().exchangeAuthorizationCode(callback.code, pending.pair.codeVerifier)).rejects.toMatchObject({ statusCode: 401, code: "INVALID_AUTH_CODE" });
    expect((await f.client().exchangeAuthorizationCode(callback.code, pending.pair.codeVerifier)).status).toBe("ok");
    await expect(f.client().exchangeAuthorizationCode(callback.code, pending.pair.codeVerifier)).rejects.toMatchObject({ statusCode: 401, code: "INVALID_AUTH_CODE" });
    expect((await f.submit(pending)).status).toBe(403);
  });

  it("失败/过期保留 mobile 重试上下文；CSRF、授权与码过期均不签发会话", async () => {
    const f = await fixture();
    const pending = await f.authorize();
    expect((await f.submit(pending, { csrf: "wrong" })).status).toBe(403);
    const failed = await f.submit(pending, { password: "wrong" });
    expect(failed.headers.get("content-type")).toContain("text/html");
    f.advance(300_001);
    const expired = await f.submit(pending);
    expect(expired.status).toBe(403);
    const html = await expired.text();
    expect(html).toContain("client_type=mobile");
    expect(html).toContain(encodeURIComponent(MOBILE_REDIRECT_URIS.cn));
    expect(Object.keys(f.store.read().sessions)).toHaveLength(0);
    const retry = await f.authorize();
    const callback = parseOAuthCallbackUrl((await f.submit(retry)).headers.get("location")!);
    f.advance(60_001);
    await expect(f.client().exchangeAuthorizationCode(callback.code, retry.pair.codeVerifier)).rejects.toMatchObject({ statusCode: 401, code: "INVALID_AUTH_CODE" });
  });

  it("兑换前原登录身份已撤销，返回手机能清理 PendingOAuth 的终止错误", async () => {
    const f = await fixture();
    const pending = await f.authorize();
    const callback = parseOAuthCallbackUrl((await f.submit(pending)).headers.get("location")!);
    await f.store.transaction((state) => {
      for (const account of Object.values(state.accounts)) account.loginIdentities = [];
    });
    await expect(f.client().exchangeAuthorizationCode(callback.code, pending.pair.codeVerifier))
      .rejects.toMatchObject({ statusCode: 401, code: "INVALID_AUTH_CODE" });
    expect(Object.keys(f.store.read().sessions)).toHaveLength(0);
  });

  it("取消的 verifier 不兑换；跨设备刷新和区域令牌不通过，重建服务后刷新保留 owner", async () => {
    const f = await fixture();
    const abandoned = await f.authorize();
    const callback = parseOAuthCallbackUrl((await f.submit(abandoned)).headers.get("location")!);
    expect(callback.state).toBe(abandoned.state);
    // 原手机取消会删除 PendingOAuth/verifier；服务器未收到 token 请求就不会创建会话。
    expect(Object.keys(f.store.read().sessions)).toHaveLength(0);
    const tokens = await f.login();
    await expect(f.client("another-device").refresh(tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    const foreign = await fixture("global");
    await expect(foreign.client().getMe(tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
    const restarted = createSessions({ store: createStateStore(f.store.read()), signingKey: new Uint8Array(32).fill(5),
      issuer: f.origin, region: "cn", deployment: { id: "synthetic", url: "https://gateway.example.invalid" } });
    const renewed = await restarted.refresh(tokens.refreshToken, "mobile-device");
    expect((await restarted.authenticate(renewed.accessToken)).session.accountId)
      .toBe((await f.sessions.authenticate(tokens.accessToken)).session.accountId);
  });
});

describe("H5 托管 HTTPS 回跳", () => {
  const callback = "https://h5.olume.cn/auth/callback";
  const mobileCallback = "https://m.olume.cn/auth/callback";

  it("缺配置关闭 Web，且请求来源和转发头不能提供回跳地址", async () => {
    const f = await fixture();
    const pending = await f.authorize(f.client("web-device", "web"), callback);
    expect(pending.response.status).toBe(400);
    expect(JSON.parse(pending.html)).toMatchObject({ error: { code: "INVALID_REDIRECT_URI" } });
    expect((await fetch(pending.url, { headers: {
      Origin: "https://h5.olume.cn", "X-Forwarded-Host": "h5.olume.cn", "X-Forwarded-Proto": "https",
    } })).status).toBe(400);
  });

  it("配置只接受完全一致的 HTTPS 地址；同域其他地址及旧客户端身份无法借用", async () => {
    const f = await fixture("cn", callback);
    const web = f.client("web-device", "web");
    for (const uri of [
      "https://evil.invalid/auth/callback", "https://h5.olume.cn.evil.invalid/auth/callback",
      "http://h5.olume.cn/auth/callback", "https://h5.olume.ai/auth/callback",
      "https://another.olume.cn/auth/callback", "https://h5.olume.cn/auth/callback/",
      "https://h5.olume.cn/auth/callback?redirect=https://evil.invalid",
      "https://h5.olume.cn/auth/callback#fragment", "https://h5.olume.cn:443/auth/callback",
      "https://h5.olume.cn/auth/%63allback", "https://h5.olume.cn@evil.invalid/auth/callback",
      "http://127.0.0.1:49152/auth/callback", "olumecn://auth",
      mobileCallback,
    ]) {
      const pending = await f.authorize(web, uri);
      expect(pending.response.status, uri).toBe(400);
    }
    expect((await f.authorize(f.client(), callback)).response.status).toBe(400);
    expect((await f.authorize(f.client("desktop-device", "desktop"), callback)).response.status).toBe(400);
    expect((await f.authorize(f.client())).response.status).toBe(200);
    expect((await f.authorize(f.client("desktop-device", "desktop"), "http://127.0.0.1:49152/auth/callback")).response.status).toBe(200);
    expect((await f.authorize(web, callback)).response.status).toBe(200);
  });

  it("并行域名各自完成一次性 PKCE，表单只允许本次精确匹配的回跳", async () => {
    const f = await fixture("cn", callback, mobileCallback);
    for (const [domain, target, other] of [["h5", callback, mobileCallback], ["m", mobileCallback, callback]] as const) {
      const web = f.client(`web-device-${domain}`, "web");
      const pending = await f.authorize(web, target);
      expect(pending.response.status).toBe(200);
      const policy = pending.response.headers.get("content-security-policy");
      expect(policy).toContain(`form-action 'self' ${target};`);
      expect(policy).not.toContain(other);
      const response = await f.submit(pending);
      expect(response.status).toBe(303);
      const redirected = new URL(response.headers.get("location")!);
      expect(redirected.origin + redirected.pathname).toBe(target);
      expect(redirected.searchParams.get("state")).toBe(pending.state);
      const code = redirected.searchParams.get("code")!;
      const tokens = await web.exchangeAuthorizationCode(code, pending.pair.codeVerifier);
      expect(tokens.status).toBe("ok");
      await expect(web.exchangeAuthorizationCode(code, pending.pair.codeVerifier)).rejects.toMatchObject({ code: "INVALID_AUTH_CODE" });
    }
    for (const target of [mobileCallback + "/", mobileCallback + "#x", "https://m.olume.ai/auth/callback"]) {
      expect((await f.authorize(f.client("web-device", "web"), target)).response.status).toBe(400);
    }
  });

  it("浏览器表单及重试只放行已经核准的当前回跳", async () => {
    const f = await fixture("cn", callback);
    const web = await f.authorize(f.client("web-device", "web"), callback);
    const header = "content-security-policy";
    expect(web.response.headers.get(header)).toContain(`form-action 'self' ${callback};`);

    const failedLogin = await f.submit(web, { method: "password", username: "unknown" });
    expect(failedLogin.status).toBe(401);
    expect(failedLogin.headers.get(header)).toBe(web.response.headers.get(header));
    const invalidForm = await f.submit(web, { csrf: "wrong" });
    expect(invalidForm.headers.get(header)).toContain("form-action 'self';");

    const loopback = "http://127.0.0.1:49152/auth/callback";
    const desktop = await f.authorize(f.client("desktop-device", "desktop"), loopback);
    expect(desktop.response.headers.get(header)).toContain(`form-action 'self' ${loopback};`);
    expect(desktop.response.headers.get(header)).not.toContain(callback);
    const native = await f.authorize();
    expect(native.response.headers.get(header)).toContain("form-action 'self';");
  });

  it("HTTPS 回跳保留 state，登录要求原表单 CSRF 和设备 PKCE，授权码一次有效", async () => {
    const f = await fixture("cn", callback);
    const web = f.client("web-device", "web");
    const pending = await f.authorize(web, callback);
    expect(pending.response.status).toBe(200);
    expect((await f.submit(pending, { csrf: "synthetic-wrong" })).status).toBe(403);
    const response = await f.submit(pending);
    expect(response.status).toBe(303);
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    const redirected = new URL(response.headers.get("location")!);
    expect(redirected.origin + redirected.pathname).toBe(callback);
    expect(redirected.searchParams.get("state")).toBe(pending.state);
    const code = redirected.searchParams.get("code")!;
    await expect(web.exchangeAuthorizationCode(code, "x".repeat(64))).rejects.toMatchObject({ code: "INVALID_AUTH_CODE" });
    await expect(f.client("other-device", "web").exchangeAuthorizationCode(code, pending.pair.codeVerifier))
      .rejects.toMatchObject({ code: "INVALID_AUTH_CODE" });
    const tokens = await web.exchangeAuthorizationCode(code, pending.pair.codeVerifier);
    if (tokens.status !== "ok") throw new Error("H5 登录未完成");
    expect((await createCloudAuthenticate(f.sessions)(tokens.accessToken)).deviceId).toBe("web-device");
    const refreshed = await web.refresh(tokens.refreshToken);
    expect(refreshed.membership).toEqual(tokens.membership);
    await expect(web.exchangeAuthorizationCode(code, pending.pair.codeVerifier)).rejects.toMatchObject({ code: "INVALID_AUTH_CODE" });
  });
});

describe("伙伴只读账户资料注入", () => {
  it("只读四字段，立即看到改名/头像，不随模型换绑漂移，不修改存储", async () => {
    const f = await fixture();
    const tokens = await f.login();
    const actor = await createCloudAuthenticate(f.sessions)(tokens.accessToken);
    const readProfile = createCloudReadAccountProfile(f.sessions);
    const before = f.store.read();
    expect(await readProfile(actor)).toEqual({ ownerId: actor.ownerId, region: "cn", displayName: "合成姓名", avatarUrl: null });
    expect(f.store.read()).toEqual(before);
    const avatarUrl = f.origin + "/assets/avatars/notionists-cleo.png";
    const update = await f.http("/api/me/profile", { method: "PATCH", headers: {
      Authorization: `Bearer ${tokens.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ displayName: "新姓名", avatarUrl }) });
    expect(update.status).toBe(200);
    await f.store.transaction((state) => { state.bindings = {}; state.sessions[actor.sessionId].bindingId = null; });
    expect(await readProfile(actor)).toEqual({ ownerId: actor.ownerId, region: "cn", displayName: "新姓名", avatarUrl });
  });
  it("错 owner/region/device、过期或撤销的 actor 不能读取；同设备新登录使旧 actor 失效", async () => {
    const f = await fixture();
    const tokens: AuthTokenPair = await f.login();
    const actor = await createCloudAuthenticate(f.sessions)(tokens.accessToken);
    const readProfile = createCloudReadAccountProfile(f.sessions);
    for (const invalid of [{ ...actor, ownerId: "other" }, { ...actor, region: "global" as const },
      { ...actor, deviceId: "other" }, { ...actor, expiresAt: 0 }, { ...actor, expiresAt: NaN }]) {
      await expect(readProfile(invalid)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    const next = await f.login();
    await expect(readProfile(actor)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const current = await createCloudAuthenticate(f.sessions)(next.accessToken);
    expect((await readProfile(current)).ownerId).toBe(actor.ownerId);
    await f.client().logout(next.accessToken);
    await expect(readProfile(current)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  });
});
