/** integration：原 v121 broker/flow/accounts/设置页端点连接实际候选 HTTP，凭据与 provider 均为合成。 */
import { afterEach, beforeAll, expect, test } from "vitest";
import { createServer } from "node:http";
import { once } from "node:events";
import { createHash, randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { SignJWT, jwtVerify } from "jose";
import {
  createOAuthBroker,
  BrokerGrantRejected,
  type BrokerProvider,
  type BrokerExchange,
  type BrokerTokenResponse,
} from "./index.ts";

interface Bundle {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
}
type BrokerResult =
  | { ok: true; bundle: Bundle }
  | { ok: false; error: string; invalidGrant: boolean };
interface Client {
  exchange(slug: string, input: BrokerExchange): Promise<BrokerResult>;
  refresh(slug: string, input: { refreshToken: string }): Promise<BrokerResult>;
}
interface Manager {
  connectAccount(
    id: string,
    key: string,
    decl: Record<string, unknown>,
  ): Promise<{ ok: boolean; account?: { id: string } }>;
  getFreshAccessToken(
    id: string,
    key: string,
    decl: Record<string, unknown>,
  ): Promise<{ ok: boolean; error?: string; accessToken?: string }>;
}
interface Consumer {
  createGhostOauthBrokerClient(deps: {
    apiPost(route: string, body: Record<string, unknown>): Promise<unknown>;
    hasLoginToken(): boolean;
  }): Client;
  GhostOauthAccountManager: new (deps: Record<string, unknown>) => Manager;
  handleGhostOauthRequest(
    input: Record<string, unknown>,
  ): Promise<{ status: number; body?: string }>;
  cancelActiveGhostOauthFlow(): void;
}
let consumer: Consumer;
const cleanups: Array<() => Promise<void>> = [];
beforeAll(async () => {
  consumer = (await import(
    pathToFileURL(
      path.resolve(".codex-audit/oauth-broker/consumers/consumer.mjs"),
    ).href
  )) as Consumer;
});
afterEach(async () => {
  consumer.cancelActiveGhostOauthFlow();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}
async function unusedPort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("合成回调端口未就绪");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}
async function fixture(enabled = true) {
  const port = await unusedPort();
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const state = {
    sessionActive: true,
    revokeDuringAuthorization: false,
    allowed: true,
    exchangeCalls: 0,
    refreshCalls: 0,
    mode: "ok" as "ok" | "invalid_grant" | "failure",
    seen: [] as string[],
  };
  const key = randomBytes(32);
  const token = await new SignJWT({ deviceId: "synthetic-device" })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuer("https://synthetic.invalid")
    .setAudience("broker-test")
    .setSubject("synthetic-owner")
    .setJti("synthetic-session")
    .setExpirationTime("5m")
    .sign(key);
  let exchangeImpl = async (
    input: BrokerExchange,
    _signal: AbortSignal,
  ): Promise<BrokerTokenResponse> => {
    state.seen.push(input.codeVerifier ?? "");
    return {
      accessToken: "SYNTHETIC_ACCESS_1",
      refreshToken: "SYNTHETIC_REFRESH_1",
      expiresIn: 1,
      scope: "read",
    };
  };
  let refreshImpl = async (
    refresh: string,
    _signal: AbortSignal,
  ): Promise<BrokerTokenResponse> => {
    state.seen.push(refresh);
    if (state.mode === "invalid_grant")
      throw new BrokerGrantRejected("SYNTHETIC_SECRET_MUST_NOT_ECHO");
    if (state.mode === "failure") throw Error("SYNTHETIC_SECRET_MUST_NOT_ECHO");
    return {
      accessToken: "SYNTHETIC_ACCESS_" + (state.refreshCalls + 1),
      refreshToken: "SYNTHETIC_REFRESH_" + (state.refreshCalls + 1),
      expiresIn: 1,
    };
  };
  const provider: BrokerProvider = {
    redirectUris: [redirectUri],
    requirePkce: true,
    exchange(input, signal) {
      state.exchangeCalls++;
      return exchangeImpl(input, signal);
    },
    refresh(refresh, signal) {
      state.refreshCalls++;
      return refreshImpl(refresh, signal);
    },
  };
  const broker = createOAuthBroker({
    authenticate: async (access) => {
      const { payload } = await jwtVerify(access, key, {
        issuer: "https://synthetic.invalid",
        audience: "broker-test",
        algorithms: ["HS256"],
      });
      if (!state.sessionActive) throw Error("合成会话已撤销");
      return {
        ownerId: payload.sub!,
        region: "cn",
        sessionId: payload.jti!,
        deviceId: "synthetic-device",
        expiresAt: payload.exp! * 1000,
      };
    },
    ...(enabled
      ? {
          authorize: async () => {
            if (state.revokeDuringAuthorization) state.sessionActive = false;
            return state.allowed;
          },
          providers: {
            feishu: provider,
            jira: { ...provider, requirePkce: false },
          },
        }
      : {}),
  });
  const server = createServer((request, response) => {
    void broker.handle(request, response).then((handled) => {
      if (!handled) {
        response.statusCode = 404;
        response.end();
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw Error("合成broker入口未就绪");
  const origin = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    broker.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections();
    });
  });
  async function post(
    route: string,
    body: unknown,
    bearer: string | undefined = token,
  ) {
    return fetch(origin + route, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(bearer ? { authorization: "Bearer " + bearer } : {}),
      },
      body: JSON.stringify(body),
    });
  }
  const client = consumer.createGhostOauthBrokerClient({
    hasLoginToken: () => true,
    apiPost: async (route, body) => {
      const response = await post(route, body);
      const value = (await response.json()) as {
        error?: { code: string; message: string };
      };
      if (!response.ok)
        throw Object.assign(Error(value.error?.message), {
          code: value.error?.code,
          statusCode: response.status,
        });
      return value;
    },
  });
  return {
    state,
    client,
    post,
    redirectUri,
    port,
    broker,
    setExchange: (fn: typeof exchangeImpl) => {
      exchangeImpl = fn;
    },
    setRefresh: (fn: typeof refreshImpl) => {
      refreshImpl = fn;
    },
  };
}
const refreshPath = "/api/integrations/feishu/oauth/refresh";
const exchangePath = "/api/integrations/feishu/oauth/exchange";

test("原设置页→state/PKCE callback→真实broker→保险库轮换/重建→本地断开；页面永不读回凭据", async () => {
  const f = await fixture();
  const vault = new Map<string, string>();
  let challenge = "";
  const decl = {
    authorizeUrl: "https://synthetic.invalid/authorize",
    tokenUrl: "https://synthetic.invalid/token",
    clientId: "synthetic-client",
    scopes: ["read"],
    redirectPort: f.port,
    tokenBroker: "feishu",
  };
  const makeManager = () =>
    new consumer.GhostOauthAccountManager({
      vault: {
        read: (id: string, key: string) => vault.get(id + " " + key) ?? null,
        store: (id: string, key: string, value: string) => {
          vault.set(id + " " + key, value);
          return true;
        },
        remove: (id: string, key: string) => {
          vault.delete(id + " " + key);
        },
      },
      broker: f.client,
      isTokenBrokerAuthorized: () => true,
      captureConnectTarget: () => "synthetic-approved-install",
      isConnectTargetCurrent: () => true,
      sleep: async () => {},
      fetchImpl: async () => {
        throw Error("不得直连第三方token端点");
      },
      openExternal: async (raw: string) => {
        const url = new URL(raw);
        challenge = url.searchParams.get("code_challenge")!;
        const callback = new URL(url.searchParams.get("redirect_uri")!);
        callback.searchParams.set("code", "SYNTHETIC_CODE");
        callback.searchParams.set("state", "stale");
        const stale = await fetch(callback);
        expect(stale.status).toBe(400);
        await stale.body?.cancel();
        callback.searchParams.set("state", url.searchParams.get("state")!);
        const response = await fetch(callback);
        expect(response.status).toBe(200);
        await response.body?.cancel();
      },
    });
  let manager = makeManager();
  const endpoint = (method: string, pathname: string) =>
    consumer.handleGhostOauthRequest({
      method,
      pathname,
      readBodyText: async () => "{}",
      oauthSecrets: new Map([["api", decl]]),
      manager,
      ghostId: "synthetic-plugin",
      isCurrent: () => true,
      isTokenBrokerAuthorized: () => true,
    });
  const connected = await endpoint("POST", "/oauth/api/connect");
  expect(connected.status).toBe(200);
  expect(JSON.parse(connected.body!).ok, connected.body).toBe(true);
  expect(createHash("sha256").update(f.state.seen[0]).digest("base64url")).toBe(
    challenge,
  );
  expect(f.state.exchangeCalls).toBe(1);
  const view = await endpoint("GET", "/oauth");
  expect(view.body).not.toMatch(/SYNTHETIC_(ACCESS|REFRESH|CODE)/);
  expect((await endpoint("PUT", "/oauth/api/client")).status).toBe(405);
  expect(
    (await manager.getFreshAccessToken("synthetic-plugin", "api", decl)).ok,
  ).toBe(true);
  manager = makeManager();
  expect(
    (await manager.getFreshAccessToken("synthetic-plugin", "api", decl)).ok,
  ).toBe(true);
  expect(f.state.seen.slice(1)).toEqual([
    "SYNTHETIC_REFRESH_1",
    "SYNTHETIC_REFRESH_2",
  ]);
  const accountId = JSON.parse(connected.body!).account.id;
  expect(
    (await endpoint("DELETE", "/oauth/api/accounts/" + accountId)).status,
  ).toBe(204);
  expect([...vault.values()].join("")).not.toContain("SYNTHETIC_REFRESH");
  expect(
    await manager.getFreshAccessToken("synthetic-plugin", "api", decl),
  ).toMatchObject({ ok: false, error: "NO_ACCOUNT" });
  expect(f.state.refreshCalls).toBe(2);
});

test("原消费者区分登录401、provider grant拒绝与服务故障；错误不泄露provider原文", async () => {
  const f = await fixture();
  f.state.sessionActive = false;
  expect(
    await f.client.refresh("feishu", { refreshToken: "SYNTHETIC_RT" }),
  ).toMatchObject({ ok: false, invalidGrant: false });
  expect(f.state.refreshCalls).toBe(0);
  f.state.sessionActive = true;
  f.state.mode = "invalid_grant";
  expect(
    await f.client.refresh("feishu", { refreshToken: "SYNTHETIC_RT" }),
  ).toMatchObject({ ok: false, invalidGrant: true });
  f.state.mode = "failure";
  expect(
    await f.client.refresh("feishu", { refreshToken: "SYNTHETIC_RT" }),
  ).toEqual({ ok: false, error: "SERVICE_UNAVAILABLE", invalidGrant: false });
  const response = await f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" });
  expect(await response.text()).not.toContain("SYNTHETIC_SECRET");
});

test("provider处理中会话撤销，成功或invalid_grant均变为登录401，不回token或误删第三方授权", async () => {
  const f = await fixture();
  f.setExchange(async () => {
    f.state.sessionActive = false;
    return { accessToken: "SYNTHETIC_ACCESS_PRIVATE" };
  });
  let response = await f.post(exchangePath, {
    code: "SYNTHETIC_CODE",
    redirectUri: f.redirectUri,
    codeVerifier: "a".repeat(43),
  });
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain("SYNTHETIC_ACCESS");
  f.state.sessionActive = true;
  f.setExchange(async () => {
    f.state.revokeDuringAuthorization = true;
    return { accessToken: "SYNTHETIC_ACCESS_PRIVATE" };
  });
  response = await f.post(exchangePath, {
    code: "SYNTHETIC_CODE",
    redirectUri: f.redirectUri,
    codeVerifier: "a".repeat(43),
  });
  expect(response.status).toBe(401);
  expect(await response.text()).not.toContain("SYNTHETIC_ACCESS");
  f.state.revokeDuringAuthorization = false;
  f.state.sessionActive = true;
  f.setRefresh(async () => {
    f.state.sessionActive = false;
    throw new BrokerGrantRejected("secret");
  });
  expect(
    await f.client.refresh("feishu", { refreshToken: "SYNTHETIC_RT" }),
  ).toMatchObject({ ok: false, invalidGrant: false });
});

test("默认关闭、缺登录拒绝、未知slug与revoke没有虚构成功入口", async () => {
  const f = await fixture(false);
  let response = await f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" });
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  await response.body?.cancel();
  response = await f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" }, "");
  expect(response.status).toBe(401);
  await response.body?.cancel();
  for (const route of [
    "/api/integrations/slack/oauth/refresh",
    "/api/integrations/feishu/oauth/revoke",
  ]) {
    response = await f.post(route, {});
    expect(response.status).toBe(404);
    await response.body?.cancel();
  }
  expect(f.state.exchangeCalls + f.state.refreshCalls).toBe(0);
});

test("精确回调、PKCE和字段约束在调用provider前拒绝；不接受请求自报secret或tokenUrl", async () => {
  const f = await fixture();
  const valid = {
    code: "SYNTHETIC_CODE",
    redirectUri: f.redirectUri,
    codeVerifier: "a".repeat(43),
  };
  for (const body of [
    { ...valid, redirectUri: f.redirectUri + "?next=evil" },
    { ...valid, redirectUri: "http://evil.invalid/callback" },
    { ...valid, codeVerifier: "short" },
    { ...valid, codeVerifier: undefined },
    { ...valid, clientSecret: "SYNTHETIC_SECRET" },
    { ...valid, tokenUrl: "http://127.0.0.1/private" },
  ]) {
    const response = await f.post(exchangePath, body);
    expect(response.status).toBe(400);
    await response.body?.cancel();
  }
  f.state.allowed = false;
  const denied = await f.post(exchangePath, valid);
  expect(denied.status).toBe(403);
  await denied.body?.cancel();
  expect(f.state.exchangeCalls).toBe(0);
});

test("同账户并发拒绝且关闭取消provider；释放后无重复刷新", async () => {
  const f = await fixture();
  const entered = deferred<void>();
  f.setRefresh(async (_token, signal) => {
    entered.resolve();
    await new Promise<void>((_resolve, reject) =>
      signal.addEventListener("abort", () => reject(Error("合成取消")), {
        once: true,
      }),
    );
    return { accessToken: "unreachable" };
  });
  const pending = f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" });
  await entered.promise;
  const busy = await f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" });
  expect(busy.status).toBe(429);
  await busy.body?.cancel();
  f.broker.close();
  const cancelled = await pending;
  expect(cancelled.status).toBe(503);
  await cancelled.body?.cancel();
  expect(f.state.refreshCalls).toBe(1);
});

test("provider成功输出只投影公开token合同，不泄露附加secret字段", async () => {
  const f = await fixture();
  f.setRefresh(async () => ({
    accessToken: "SYNTHETIC_ACCESS",
    clientSecret: "SYNTHETIC_SECRET",
  }));
  const response = await f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ accessToken: "SYNTHETIC_ACCESS" });
});

test("大body与坏签名在provider前被拒绝，畸形provider响应不会成为成功token", async () => {
  const f = await fixture();
  let response = await f.post(refreshPath, { refreshToken: "x".repeat(65536) });
  expect(response.status).toBe(413);
  await response.body?.cancel();
  response = await f.post(
    refreshPath,
    { refreshToken: "SYNTHETIC_RT" },
    "invalid.signature.token",
  );
  expect(response.status).toBe(401);
  await response.body?.cancel();
  expect(f.state.refreshCalls).toBe(0);
  f.setRefresh(async () => ({ accessToken: "" }));
  response = await f.post(refreshPath, { refreshToken: "SYNTHETIC_RT" });
  expect(response.status).toBe(502);
  await response.body?.cancel();
});
