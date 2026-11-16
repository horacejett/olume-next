import { beforeEach, describe, expect, it, vi } from "vitest";
import { CindyAuthClient, tokenPairSchema } from "@cindy/auth-client";
import { createAccountService } from "../service.ts";
import { createStateStore } from "../store.ts";
import { digest } from "../sessions.ts";
import { ServiceError, TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, type GatewayAdapter } from "../contracts.ts";

const publicUrl = "https://account.example.invalid";
const codeVerifier = "v".repeat(64);
const deviceId = "desktop-test";
const account = {
  id: 1,
  username: "test",
  displayName: "<测试>",
  cookie: "session=PRIVATE_COOKIE",
  apiKey: "sk-PRIVATE_KEY",
};
function testGateway(): GatewayAdapter {
  return {
    authenticateIdentity: vi.fn(async () => account),
    login: vi.fn(async () => account),
    models: vi.fn<GatewayAdapter["models"]>(async () => ({
      schemaVersion: 5,
      accountTier: "not_applicable",
      models: [
        {
          id: "test-model",
          name: "test-model",
          availability: "available",
          agents: ["pi"],
          contextWindow: 4096,
        },
      ],
    })),
    usage: vi.fn(async () => ({
      remainingUnits: 200,
      usedUnits: 20,
      requestCount: 2,
    })),
    infer: vi.fn(
      async (_account, request) =>
        new Response(await request.text(), {
          headers: { "Content-Type": "text/event-stream" },
        }),
    ),
  };
}

function setup(internationalGateway?: Parameters<typeof createAccountService>[0]["internationalGateway"]) {
  let time = Date.now();
  const gateway = testGateway();
  const store = createStateStore();
  const handle = createAccountService({
    deployment: { id: "gateway-one", url: "https://gateway.example.invalid" },
    publicUrl,
    region: "cn",
    signingKey: new Uint8Array(32).fill(5),
    gateway,
    internationalGateway,
    store,
    now: () => time,
  });
  const transport = async (url: string, init?: RequestInit) =>
    handle(new Request(url, init));
  const client = new CindyAuthClient({
    baseUrl: publicUrl,
    region: "cn",
    clientType: "desktop",
    deviceId,
    fetch: transport,
  });
  const req = (path: string, body?: unknown, token?: string) =>
    handle(
      new Request(publicUrl + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
  async function authorize() {
    const url = client.buildAuthorizeUrl({
      kind: "account",
      providerOrConnectionId: "olume",
      redirectUri: "http://127.0.0.1:49152/auth/callback",
      codeChallenge: digest(codeVerifier),
      state: "client-state",
    });
    const response = await transport(url);
    expect(response.status).toBe(200);
    const text = await response.text();
    const authorization = /name="authorization" value="([^"]+)"/.exec(text)![1];
    const csrf = /name="csrf" value="([^"]+)"/.exec(text)![1];
    const cookie = response.headers.get("set-cookie")!.split(";")[0];
    return { authorization, csrf, cookie, text, response };
  }
  async function submit(
    input: Awaited<ReturnType<typeof authorize>>,
    overrides: Record<string, string> = {},
    fields: Record<string, string> = {},
  ) {
    return transport(publicUrl + "/api/auth/account/submit", {
      method: "POST",
      headers: {
        Origin: publicUrl,
        Cookie: input.cookie,
        "Content-Type": "application/x-www-form-urlencoded",
        ...overrides,
      },
      body: new URLSearchParams({
        authorization: input.authorization,
        csrf: input.csrf,
        username: "test",
        password: "private-password",
        ...fields,
      }),
    });
  }
  async function code() {
    const input = await authorize();
    const result = await submit(input);
    expect(result.status).toBe(303);
    const redirect = new URL(result.headers.get("location")!);
    expect(redirect.searchParams.get("state")).toBe("client-state");
    return redirect.searchParams.get("code")!;
  }
  async function login() {
    const result = await client.exchangeAuthorizationCode(
      await code(),
      codeVerifier,
    );
    expect(result.status).toBe("ok");
    const pair = tokenPairSchema.parse(result);
    const { binding, deploymentId, configured } = await (await req("/api/olume/gateway-binding", undefined, pair.accessToken)).json();
    if (configured !== false && deploymentId && !binding) {
      const bound = await req("/api/olume/gateway-binding", {
        deploymentId, expectedBindingId: null, username: "test", password: "SYNTHETIC",
      }, pair.accessToken);
      expect(bound.status).toBe(200);
    }
    return pair;
  }
  return {
    client,
    req,
    authorize,
    submit,
    code,
    login,
    gateway,
    store,
    handle,
    advance: (ms: number) => {
      time += ms;
    },
  };
}

let service: ReturnType<typeof setup>;
beforeEach(() => {
  service = setup();
});

describe("独立账户 HTTP 合同", () => {
  it("显式切换部署保留账户归属，普通登录不按同号 ID 或用户名合并", async () => {
    const tokens = await service.login();
    const oldMe = await service.client.getMe(tokens.accessToken);
    const oldCredentials = await (await service.req(
      "/api/model-access/credentials", undefined, tokens.accessToken,
    )).json();
    const handle = createAccountService({
      store: service.store, gateway: service.gateway, signingKey: new Uint8Array(32).fill(5),
      publicUrl, region: "cn",
      deployment: { id: "gateway-two", url: "https://other.example.invalid" },
    });
    const req = (path: string, body?: unknown) => handle(new Request(publicUrl + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { Authorization: `Bearer ${tokens.accessToken}`, "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }));
    expect(await (await req("/api/me")).json()).toEqual(oldMe);
    expect((await req("/api/model-access/credentials")).status).toBe(409);
    expect(await (await req("/api/olume/gateway-binding")).json()).toEqual({
      deploymentId: "gateway-two", binding: null,
    });
    const input = {
      deploymentId: "gateway-two", expectedBindingId: null, username: "test", password: "SYNTHETIC",
    };
    expect((await req("/api/olume/gateway-binding", { ...input, deploymentId: "wrong" })).status).toBe(409);
    const bound = await req("/api/olume/gateway-binding", input);
    expect(bound.status).toBe(200);
    expect(await (await req("/api/me")).json()).toEqual(oldMe);
    const credentials = await (await req("/api/model-access/credentials")).json();
    expect(credentials.apiKey).not.toBe(oldCredentials.apiKey);
    expect((await req("/api/olume/gateway-binding", input)).status).toBe(409);
    expect(Object.keys(service.store.read().accounts)).toHaveLength(1);
    expect(Object.keys(service.store.read().bindings)).toHaveLength(2);
  });

  it.each(["cancel", "logout"])("重新绑定在途时 %s，迟到结果不得更新账户", async (action) => {
    const tokens = await service.login();
    const before = service.store.read();
    const binding = Object.values(before.bindings)[0];
    let started!: () => void;
    let finish!: () => void;
    const running = new Promise<void>((resolve) => { started = resolve; });
    const finished = new Promise<void>((resolve) => { finish = resolve; });
    vi.mocked(service.gateway.login).mockImplementation(async () => {
      started();
      await finished;
      return { ...account, id: 2 };
    });
    const controller = new AbortController();
    const pending = service.handle(new Request(publicUrl + "/api/olume/gateway-binding", {
      method: "POST", signal: controller.signal,
      headers: { Authorization: `Bearer ${tokens.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        deploymentId: "gateway-one", expectedBindingId: binding.id,
        username: "test", password: "SYNTHETIC",
      }),
    }));
    await running;
    if (action === "cancel") controller.abort();
    else await service.client.logout(tokens.accessToken);
    finish();
    expect((await pending).status).toBe(action === "cancel" ? 409 : 401);
    expect(service.store.read().bindings).toEqual(before.bindings);
  });

  it("个人显示名只写 OLUME，重复登录不覆盖；拒绝任意头像 URL", async () => {
    const tokens = await service.login();
    const patch = (body: unknown) => service.handle(new Request(publicUrl + "/api/me/profile", {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokens.accessToken}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }));
    expect((await patch({ avatarUrl: "https://example.invalid/avatar" })).status).toBe(400);
    expect((await patch({ displayName: " \n " })).status).toBe(400);
    const updated = await patch({ displayName: "我的名称" });
    expect((await updated.json()).membership.displayName).toBe("我的名称");
    expect(Object.values(service.store.read().bindings)[0].gateway.displayName).toBe(account.displayName);
    const again = await service.login();
    expect((await service.client.getMe(again.accessToken)).membership.displayName).toBe("我的名称");
    expect((await patch({ displayName: "退出后迟到" })).status).toBe(401);
  });

  it("现有 auth-client 完成 provider → PKCE → me → 模型与推理凭据 → 退出", async () => {
    expect(await service.client.getProviders()).toMatchObject({
      region: "cn",
      account: true,
      social: [],
      phone: false,
      email: false,
    });
    const tokens = await service.login();
    const me = await service.req("/api/me", undefined, tokens.accessToken);
    expect(await me.json()).toMatchObject({
      membership: { displayName: "<测试>", kind: "personal" },
    });
    const models = await service.req(
      "/api/model-access/models?schemaVersion=5",
      undefined,
      tokens.accessToken,
    );
    expect((await models.json()).models).toHaveLength(1);
    const credentials = await (
      await service.req(
        "/api/model-access/credentials",
        undefined,
        tokens.accessToken,
      )
    ).json();
    expect(credentials.endpoint).toBe(publicUrl + "/gateway");
    expect(credentials.apiKey).toMatch(/^olume_/);
    expect(JSON.stringify({ tokens, credentials })).not.toMatch(
      /PRIVATE_COOKIE|PRIVATE_KEY|private-password/,
    );
    const inference = await service.req(
      "/gateway/v1/chat/completions",
      { model: "test-model" },
      credentials.apiKey,
    );
    expect(inference.status).toBe(200);
    expect(await inference.json()).toEqual({ model: "test-model" });
    await service.client.logout(tokens.accessToken);
    expect(
      (await service.req("/api/me", undefined, tokens.accessToken)).status,
    ).toBe(401);
    expect(
      (
        await service.req(
          "/gateway/v1/chat/completions",
          {},
          credentials.apiKey,
        )
      ).status,
    ).toBe(401);
    await expect(
      service.client.refresh(tokens.refreshToken),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("授权码必须匹配 PKCE 和设备，成功后不可重放", async () => {
    const code = await service.code();
    const payload = {
      grantType: "authorization_code",
      code,
      codeVerifier,
      deviceId,
    };
    expect(
      (
        await service.req("/api/auth/token", {
          ...payload,
          codeVerifier: "z".repeat(64),
        })
      ).status,
    ).toBe(401);
    expect(
      (await service.req("/api/auth/token", { ...payload, deviceId: "other" }))
        .status,
    ).toBe(401);
    expect((await service.req("/api/auth/token", payload)).status).toBe(200);
    expect((await service.req("/api/auth/token", payload)).status).toBe(401);
  });

  it("过期授权码失效，不创建会话", async () => {
    const code = await service.code();
    service.advance(61_000);
    expect(
      (
        await service.req("/api/auth/token", {
          grantType: "authorization_code",
          code,
          codeVerifier,
          deviceId,
        })
      ).status,
    ).toBe(401);
    expect(Object.keys(service.store.read().sessions)).toHaveLength(0);
  });

  it.each([
    "https://evil.example/auth/callback",
    "http://127.0.0.1:1234/other",
    "http://127.0.0.1:1234/auth/callback?next=evil",
    "http://user:pass@127.0.0.1:1234/auth/callback",
  ])("拒绝不受支持的回调 %s", async (redirectUri) => {
    const url = service.client.buildAuthorizeUrl({
      kind: "account",
      providerOrConnectionId: "olume",
      redirectUri,
      codeChallenge: digest(codeVerifier),
      state: "state",
    });
    expect((await service.handle(new Request(url))).status).toBe(400);
  });

  it("CSRF、来源与浏览器 Cookie 都必须匹配，失败不会调用网关", async () => {
    const auth = await service.authorize();
    expect(
      (await service.submit(auth, { Origin: "https://evil.example" })).status,
    ).toBe(403);
    expect((await service.submit(auth, { Cookie: "" })).status).toBe(403);
    expect((await service.submit({ ...auth, csrf: "forged" })).status).toBe(
      403,
    );
    expect(service.gateway.authenticateIdentity).not.toHaveBeenCalled();
    expect(service.gateway.login).not.toHaveBeenCalled();
  });

  it("登录页禁止嵌入、外部脚本和缓存，过期表单不能继续", async () => {
    const auth = await service.authorize();
    expect(auth.response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    expect(auth.response.headers.get("set-cookie")).toContain(
      "HttpOnly; SameSite=Lax; Secure",
    );
    expect(auth.text).not.toContain("PRIVATE_");
    service.advance(301_000);
    expect((await service.submit(auth)).status).toBe(403);
  });

  it("连续失败有界，错误不泄露上游内容；二次验证不被绕过", async () => {
    vi.mocked(service.gateway.authenticateIdentity!).mockRejectedValue(
      new ServiceError("MFA_REQUIRED", 403),
    );
    const auth = await service.authorize();
    const mfa = await service.submit(auth);
    expect(mfa.status).toBe(403);
    expect(await mfa.text()).toContain("二次验证");
    vi.mocked(service.gateway.authenticateIdentity!).mockRejectedValue(
      new Error("PRIVATE_COOKIE"),
    );
    const failure = await service.submit(auth);
    expect(failure.status).toBe(503);
    expect(await failure.text()).not.toContain("PRIVATE_COOKIE");
    for (let i = 0; i < 8; i++) await service.submit(auth);
    const limited = await service.submit(auth);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBe("600");
  });

  it("并发续期返回同一令牌对；短暂重试幂等；过期旧令牌撤销会话", async () => {
    const tokens = await service.login();
    const [a, b] = await Promise.all([
      service.client.refresh(tokens.refreshToken),
      service.client.refresh(tokens.refreshToken),
    ]);
    expect(a).toEqual(b);
    expect(a.refreshToken).not.toBe(tokens.refreshToken);
    service.advance(31_000);
    await expect(
      service.client.refresh(tokens.refreshToken),
    ).rejects.toMatchObject({ statusCode: 401 });
    expect(
      (await service.req("/api/me", undefined, a.accessToken)).status,
    ).toBe(401);
  });

  it("跨设备刷新失败但不影响正确设备；独立推理令牌可轮换", async () => {
    const tokens = await service.login();
    expect(
      (
        await service.req("/api/auth/refresh", {
          refreshToken: tokens.refreshToken,
          deviceId: "other",
        })
      ).status,
    ).toBe(401);
    const old = await (
      await service.req(
        "/api/model-access/credentials",
        undefined,
        tokens.accessToken,
      )
    ).json();
    const next = await (
      await service.req(
        "/api/model-access/credentials/rotate",
        {},
        tokens.accessToken,
      )
    ).json();
    expect(next.apiKey).not.toBe(old.apiKey);
    expect(
      (await service.req("/gateway/v1/chat/completions", {}, old.apiKey))
        .status,
    ).toBe(401);
    expect(
      (await service.req("/gateway/v1/chat/completions", {}, next.apiKey))
        .status,
    ).toBe(200);
  });

  it("JWT 超时但刷新会话仍有效；超过会话寿命必须重新登录", async () => {
    const tokens = await service.login();
    service.advance(3_601_000);
    expect(
      (await service.req("/api/me", undefined, tokens.accessToken)).status,
    ).toBe(401);
    const refreshed = await service.client.refresh(tokens.refreshToken);
    expect(
      (await service.req("/api/me", undefined, refreshed.accessToken)).status,
    ).toBe(200);
    service.advance(31 * 24 * 3600_000);
    await expect(
      service.client.refresh(refreshed.refreshToken),
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it("错误模型目录不能以成功响应下发", async () => {
    const tokens = await service.login();
    vi.mocked(service.gateway.models).mockResolvedValue({
      schemaVersion: 5,
      accountTier: "not_applicable",
      models: [
        { id: "a", name: "a", availability: "available" },
        { id: "a", name: "a", availability: "available" },
      ],
    });
    expect(
      (
        await service.req(
          "/api/model-access/models?schemaVersion=5",
          undefined,
          tokens.accessToken,
        )
      ).status,
    ).toBe(502);
  });

  it("超大认证正文先拒绝，未配置能力不伪装成功", async () => {
    expect(
      (await service.req("/api/auth/token", { data: "x".repeat(20000) }))
        .status,
    ).toBe(413);
    const tokens = await service.login();
    expect(
      (await service.req("/api/billing", undefined, tokens.accessToken)).status,
    ).toBe(404);
  });
});


// 认证器绑定只接受本次已验证秘密；unit，合成验证在途时推进时钟，不做真实等待。
it("新密码绑定保留 CSRF，并拒绝迟到与 MFA 验证结果", async () => {
  await service.login();
  const fields = { method: "enroll", login: "fresh.owner",
    newPassword: "SYNTHETIC fresh password", confirmPassword: "SYNTHETIC fresh password" };
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => { entered = resolve; });
  service.gateway.authenticateIdentity = vi.fn(async () => { entered(); await held; return account; });
  const auth = await service.authorize();
  expect((await service.submit(auth, { Cookie: "" }, fields)).status).toBe(403);
  expect(service.gateway.authenticateIdentity).not.toHaveBeenCalled();
  const pending = service.submit(auth, {}, fields);
  await started;
  service.advance(301_000);
  release();
  const expired = await pending;
  expect(expired.status).toBe(401);
  const retryPage = await expired.text();
  expect(retryPage).toContain("登录验证已过期");
  expect(retryPage).toContain('href="/api/auth/account/authorize?');
  expect(Object.values(service.store.read().accounts)[0].passwordCredential).toBeUndefined();
  service.gateway.authenticateIdentity = vi.fn(async () => { throw new ServiceError("MFA_REQUIRED", 403); });
  const mfa = await service.submit(await service.authorize(), {}, fields);
  expect(mfa.status).toBe(403);
  expect(Object.values(service.store.read().accounts)[0].passwordCredential).toBeUndefined();
});

function setupDualGateway(modelsEnabled = true) {
  const international = testGateway();
  international.balance = vi.fn(async () => ({ available: 15, unit: "USD" as const }));
  const dual = setup({ modelsEnabled, adapter: international,
    deployment: { id: TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, url: "https://api.olume.ai" } });
  return { ...dual, international };
}

it("优先验证国际站；同号账号分别签发身份并各自绑定模型", async () => {
  const dual = setupDualGateway();
  const domestic = vi.mocked(dual.gateway.authenticateIdentity!);
  const international = vi.mocked(dual.international.authenticateIdentity!);
  const globalPair = await dual.login();
  expect(international).toHaveBeenCalledTimes(1);
  expect(domestic).not.toHaveBeenCalled();
  expect(dual.gateway.login).not.toHaveBeenCalled();
  expect(await (await dual.req("/api/olume/balance", undefined, globalPair.accessToken)).json())
    .toEqual({ available: 15, unit: "USD" });

  international.mockRejectedValueOnce(new ServiceError("INVALID_CREDENTIALS", 401));
  const domesticPair = await dual.login();
  expect(domestic).toHaveBeenCalledTimes(1);
  expect(domesticPair.membership.id).not.toBe(globalPair.membership.id);
  expect(await (await dual.req("/api/olume/gateway-binding", undefined, domesticPair.accessToken)).json())
    .toMatchObject({ deploymentId: "gateway-one", binding: { gatewayUserId: account.id } });
  expect(await (await dual.req("/api/olume/gateway-binding", undefined, globalPair.accessToken)).json())
    .toMatchObject({ deploymentId: TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, binding: { gatewayUserId: account.id } });
  expect((await dual.req("/api/olume/gateway-binding", {
    deploymentId: "gateway-one", expectedBindingId: null, username: "test", password: "SYNTHETIC",
  }, globalPair.accessToken)).status).toBe(409);
  const globalCredentials = await (await dual.req("/api/model-access/credentials", undefined, globalPair.accessToken)).json();
  expect((await dual.req("/gateway/v1/chat/completions", { stream: true }, globalCredentials.apiKey)).status).toBe(200);
  expect(dual.international.infer).toHaveBeenCalledTimes(1);
  expect(dual.gateway.infer).not.toHaveBeenCalled();
});

it.each([["MFA_REQUIRED", 403], ["RATE_LIMITED", 429], ["GATEWAY_UNAVAILABLE", 502]] as const)(
  "客户端原有原生登录遇到国际站 %s 时保持原错误", async (error, status) => {
    const dual = setupDualGateway();
    vi.mocked(dual.international.authenticateIdentity!).mockRejectedValueOnce(new ServiceError(error, status));
    const attempt = await dual.req("/api/auth/account/native/authorize", {
      method: "gateway", username: "test", password: "SYNTHETIC", deviceId,
      codeChallenge: digest(codeVerifier), codeChallengeMethod: "S256",
    });
    expect(attempt.status).toBe(status);
    expect(dual.gateway.authenticateIdentity).not.toHaveBeenCalled();
  });

it("国际站没有独立目录时仍可登录，模型侧保持关闭", async () => {
  const dual = setupDualGateway(false);
  const code = await (await dual.req("/api/auth/account/native/authorize", {
    method: "gateway", username: "test", password: "SYNTHETIC", deviceId,
    codeChallenge: digest(codeVerifier), codeChallengeMethod: "S256",
  })).json();
  const pair = tokenPairSchema.parse(await dual.client.exchangeAuthorizationCode(code.code, codeVerifier));
  expect(await (await dual.req("/api/olume/gateway-binding", undefined, pair.accessToken)).json())
    .toEqual({ deploymentId: null, binding: null, configured: false });
  expect(dual.gateway.login).not.toHaveBeenCalled();
  expect(dual.international.login).not.toHaveBeenCalled();
});
