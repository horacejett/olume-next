import { randomBytes, randomUUID } from "node:crypto";
import { request as httpRequest } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createAccountService } from "../apps/account-service/src/service.ts";
import { ServiceError, type GatewayAdapter } from "../apps/account-service/src/contracts.ts";
import { createStateStore } from "../apps/account-service/src/store.ts";
import { createSessions } from "../apps/account-service/src/sessions.ts";
import { startModelAuthBridge, type ModelAuthBridgeOptions } from "./model-auth-bridge.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
const gateway = { id: 7, username: "synthetic-user", displayName: "合成用户",
  cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_NEW_API_KEY" };
const grant = { deploymentId: "domestic", sessionId: "legacy-session-is-not-required-to-be-uuid",
  bindingId: randomUUID(), gateway };

async function bridge(options: Partial<ModelAuthBridgeOptions> = {}) {
  const key = randomBytes(32).toString("base64url");
  const authorize = vi.fn(async () => grant);
  const host = await startModelAuthBridge({ key, authorize, ...options, port: 0 });
  cleanup.push(host.close);
  const address = host.server.address();
  if (!address || typeof address === "string") throw new Error("fixture not listening");
  const base = `http://127.0.0.1:${address.port}`;
  const headers = { Authorization: "Bearer " + key, "Content-Type": "application/json" };
  const input = { kind: "inference", token: "SYNTHETIC_INFERENCE_TOKEN" };
  const request = (body: unknown = input, extra: RequestInit = {}) => fetch(base + "/internal/model-authorize", {
    method: "POST", headers, body: typeof body === "string" ? body : JSON.stringify(body), ...extra,
  });
  return { host, key, authorize, base, headers, input, request };
}

async function accountFixture(international = false) {
  const store = createStateStore();
  const signingKey = new Uint8Array(32).fill(22);
  const publicUrl = "https://auth.synthetic.invalid";
  const deployment = { id: "domestic", url: "https://cn.synthetic.invalid" };
  const internationalDeployment = { id: "olume-international", url: "https://global.synthetic.invalid" };
  const sessions = createSessions({ store, signingKey, issuer: publicUrl, region: "cn", deployment,
    internationalDeployment: international ? internationalDeployment : undefined });
  const unexpected = vi.fn(async (): Promise<never> => { throw new Error("NETWORK_MUST_NOT_RUN"); });
  const adapter: GatewayAdapter = { login: unexpected, models: unexpected, usage: unexpected, infer: unexpected };
  const accountId = international
    ? await sessions.registerIdentity(gateway, Date.now() + 10_000, undefined, internationalDeployment.id)
    : await sessions.register(gateway);
  if (international) await store.transaction(state => {
    const id = randomUUID(); state.bindings[id] = { id, accountId, deploymentId: internationalDeployment.id, gateway };
  });
  const tokens = await sessions.issue(accountId, "synthetic-device");
  const session = Object.values(store.read().sessions)[0];
  const options = { store, signingKey, publicUrl, region: "cn" as const, deployment, gateway: adapter,
    ...(international ? { internationalGateway: { deployment: internationalDeployment, adapter, modelsEnabled: false } } : {}) };
  const service = createAccountService(options);
  return { store, sessions, tokens, session, accountId, options, service, unexpected };
}

describe("本机模型鉴权桥", () => {
  it("只监听精确 IPv4 回环，独立密钥通过后只回单次绑定白名单", async () => {
    const app = await bridge({ authorize: async () => ({ ...grant, unintended: "PRIVATE_ACCOUNT_STATE" }) });
    expect(app.host.server.address()).toMatchObject({ address: "127.0.0.1" });
    const response = await app.request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual(grant);
    const wrongKey = await app.request(undefined, { headers: { ...app.headers, Authorization: "Bearer " + randomBytes(32).toString("base64url") } });
    expect(wrongKey.status).toBe(401);
    expect(await wrongKey.json()).toEqual({ error: { code: "BRIDGE_UNAUTHORIZED" } });
    const foreignHost = await new Promise<number>((resolve, reject) => {
      const request = httpRequest(app.base + "/internal/model-authorize", { method: "POST",
        headers: { ...app.headers, Host: "other.invalid" } }, response => {
        response.resume(); response.once("end", () => resolve(response.statusCode!));
      });
      request.on("error", reject); request.end(JSON.stringify(app.input));
    });
    expect(foreignHost).toBe(401);
    expect((await fetch(app.base + "/internal/model-authorize?token=secret", { method: "POST", headers: app.headers, body: JSON.stringify(app.input) })).status).toBe(401);
    expect((await fetch(app.base + "/api/auth/me", { headers: app.headers })).status).toBe(401);
  });

  it("拒绝超限、压缩、未知字段和非协议令牌，错误不含输入或底层秘密", async () => {
    const app = await bridge();
    for (const input of ["not json", { ...app.input, region: "global" }, { kind: "unknown", token: "secret" },
      { kind: "account", token: "x".repeat(8193) }, { kind: "inference", token: "x".repeat(257) },
      { kind: "account", token: "white space" }, "x".repeat(20 * 1024 + 1)]) {
      const response = await app.request(input);
      expect(response.status).toBe(401);
      expect(await response.json()).toEqual({ error: { code: "BRIDGE_UNAUTHORIZED" } });
    }
    expect((await app.request(undefined, { headers: { ...app.headers, "Content-Encoding": "gzip" } })).status).toBe(401);
    expect(app.authorize).not.toHaveBeenCalled();
    const broken = await bridge({ authorize: async () => { throw new Error("PRIVATE_GATEWAY_COOKIE"); } });
    expect(await (await broken.request()).json()).toEqual({ error: { code: "SERVICE_UNAVAILABLE" } });
  });

  it("有效账户缺绑定或模型未配置保持可识别503，不冒充登录失效", async () => {
    for (const [code, originalStatus, status] of [["GATEWAY_BINDING_REQUIRED", 409, 503],
      ["GATEWAY_NOT_CONFIGURED", 503, 503], ["UNAUTHORIZED", 401, 401]] as const) {
      const app = await bridge({ authorize: async () => { throw new ServiceError(code, originalStatus); } });
      const response = await app.request();
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({ error: { code } });
    }
  });

  it("鉴权超时后仍占并发槽，迟到成功不能发出凭据", async () => {
    let finish!: (value: typeof grant) => void;
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const authorize = vi.fn(() => { entered(); return new Promise<typeof grant>(resolve => { finish = resolve; }); });
    const app = await bridge({ authorize, maxConcurrent: 1, timeoutMs: 40 });
    const first = app.request(); await waiting;
    expect((await app.request()).status).toBe(503);
    const response = await first;
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: { code: "SERVICE_UNAVAILABLE" } });
    expect((await app.request()).status).toBe(503);
    expect(authorize).toHaveBeenCalledTimes(1);
    finish(grant);
    await new Promise(resolve => setTimeout(resolve, 5));
    await app.host.close();
  });

  it("客户端慢正文有截止时间，停机不等待悬挂鉴权", async () => {
    const app = await bridge({ timeoutMs: 40 });
    const result = new Promise<number>((resolve, reject) => {
      const request = httpRequest(app.base + "/internal/model-authorize", { method: "POST", headers: app.headers }, response => {
        response.resume(); response.once("end", () => resolve(response.statusCode!));
      });
      request.on("error", reject); request.write('{"kind":"account",');
    });
    expect(await result).toBe(503);
    expect(app.authorize).not.toHaveBeenCalled();
    let entered!: () => void;
    const waiting = new Promise<void>(resolve => { entered = resolve; });
    const blocked = await bridge({ authorize: () => { entered(); return new Promise(() => {}); }, timeoutMs: 10_000 });
    const request = blocked.request().catch(() => null);
    await waiting;
    await blocked.host.close(); await request;
  });

  it("坏密钥与非法运行预算启动即拒绝", async () => {
    for (const key of ["", "short", "A".repeat(42), "A".repeat(42) + "B", "secret with spaces"])
      await expect(startModelAuthBridge({ key, authorize: async () => grant, port: 0 })).rejects.toThrow("MODEL_AUTH_BRIDGE_KEY_INVALID");
    await expect(startModelAuthBridge({ key: randomBytes(32).toString("base64url"), authorize: async () => grant, port: 0,
      maxConcurrent: 0 })).rejects.toThrow("MODEL_AUTH_BRIDGE_CONFIGURATION_INVALID");
  });
});

describe("账户正本模型授权", () => {
  it("两类令牌取得当前绑定，不执行模型请求；旋转、退出与停用即时失效", async () => {
    const f = await accountFixture();
    const expected = { deploymentId: "domestic", sessionId: f.session.id, bindingId: f.session.bindingId, gateway };
    expect(await f.service.authorizeModel({ kind: "account", token: f.tokens.accessToken })).toEqual(expected);
    expect(await f.service.authorizeModel({ kind: "inference", token: f.session.inferenceToken })).toEqual(expected);
    const next = await f.sessions.rotateInference(f.session.id);
    await expect(f.service.authorizeModel({ kind: "inference", token: f.session.inferenceToken })).rejects.toMatchObject({ status: 401 });
    expect(await f.service.authorizeModel({ kind: "inference", token: next })).toEqual(expected);
    await f.store.transaction(state => { state.accounts[f.accountId].status = "disabled"; state.accounts[f.accountId].statusChangedAt++; });
    await expect(f.service.authorizeModel({ kind: "account", token: f.tokens.accessToken })).rejects.toMatchObject({ status: 401 });
    await expect(f.service.authorizeModel({ kind: "inference", token: next })).rejects.toMatchObject({ status: 401 });
    expect(f.unexpected).not.toHaveBeenCalled();
    const loggedOut = await accountFixture(); await loggedOut.sessions.revoke(loggedOut.session.id);
    await expect(loggedOut.service.authorizeModel({ kind: "account", token: loggedOut.tokens.accessToken })).rejects.toMatchObject({ status: 401 });
  });

  it("真实账户授权经独立HTTP桥即时复核；公开账户handler不挂内部端点", async () => {
    const f = await accountFixture();
    const app = await bridge({ authorize: f.service.authorizeModel });
    expect((await app.request({ kind: "account", token: f.tokens.accessToken })).status).toBe(200);
    await f.sessions.revoke(f.session.id);
    expect((await app.request({ kind: "account", token: f.tokens.accessToken })).status).toBe(401);
    const publicRequest = await f.service(new Request(f.options.publicUrl + "/internal/model-authorize", {
      method: "POST", headers: app.headers, body: JSON.stringify(app.input),
    }));
    expect(publicRequest.status).toBe(401);
    expect(JSON.stringify(await publicRequest.json())).not.toContain(gateway.apiKey);
    const cancelled = await accountFixture();
    const controller = new AbortController();
    const pending = cancelled.service.authorizeModel({ kind: "account", token: cancelled.tokens.accessToken }, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ status: 503 });
  });

  it("国际绑定遵守该区域模型准入，不回落国内；未绑定仍保留账户有效", async () => {
    const f = await accountFixture(true);
    await expect(f.service.authorizeModel({ kind: "account", token: f.tokens.accessToken })).rejects.toMatchObject({ code: "GATEWAY_NOT_CONFIGURED", status: 503 });
    const enabled = createAccountService({ ...f.options, internationalGateway: { ...f.options.internationalGateway!, modelsEnabled: true } });
    expect(await enabled.authorizeModel({ kind: "account", token: f.tokens.accessToken })).toMatchObject({ deploymentId: "olume-international", gateway });
    await f.store.transaction(state => { state.sessions[f.session.id].bindingId = null; });
    await expect(enabled.authorizeModel({ kind: "account", token: f.tokens.accessToken })).rejects.toMatchObject({ code: "GATEWAY_BINDING_REQUIRED", status: 409 });
    expect((await f.sessions.authenticate(f.tokens.accessToken)).session.id).toBe(f.session.id);
  });

  it("发行模型入口只接受固定HTTPS配置，credentials/rotate仍由账户处理", async () => {
    const f = await accountFixture();
    for (const modelGatewayEndpoint of ["http://worker.invalid/gateway", "https://user:secret@worker.invalid/gateway",
      "https://worker.invalid/gateway?token=secret", "https://worker.invalid/gateway#fragment", "https://worker.invalid/other"])
      expect(() => createAccountService({ ...f.options, modelGatewayEndpoint })).toThrow("MODEL_GATEWAY_ENDPOINT_INVALID");
    const service = createAccountService({ ...f.options, modelGatewayEndpoint: "https://models.olume.cn/gateway" });
    const headers = { Authorization: "Bearer " + f.tokens.accessToken };
    const response = await service(new Request(f.options.publicUrl + "/api/model-access/credentials", { headers }));
    expect(await response.json()).toEqual({ endpoint: "https://models.olume.cn/gateway", apiKey: f.session.inferenceToken });
    const rotated = await service(new Request(f.options.publicUrl + "/api/model-access/credentials/rotate", { method: "POST", headers }));
    const credentials = await rotated.json();
    expect(credentials.endpoint).toBe("https://models.olume.cn/gateway"); expect(credentials.apiKey).not.toBe(f.session.inferenceToken);
    await expect(service.authorizeModel({ kind: "inference", token: f.session.inferenceToken })).rejects.toMatchObject({ status: 401 });
  });
});
