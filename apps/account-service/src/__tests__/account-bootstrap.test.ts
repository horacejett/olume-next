import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { CindyAuthClient } from "@cindy/auth-client";
import { runBootstrapOperation } from "../account-bootstrap.ts";
import { runOperation } from "../operations.ts";
import { readConfig } from "../config.ts";
import { createNewApiAdapter } from "../new-api.ts";
import { createAccountService } from "../service.ts";
import { createSessions, digest } from "../sessions.ts";
import { emptyState, lockDirectory, openFileStore, sealState, unsealState } from "../store.ts";

const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanups.splice(0).reverse()) close(); });
const credentials = { login: "First.Local", password: "SYNTHETIC local password 2026", displayName: "本地身份" };
function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-bootstrap-"));
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const env = {
    OLUME_ACCOUNT_REGION: "cn", OLUME_GATEWAY_MODE: "disabled",
    OLUME_ACCOUNT_PUBLIC_URL: "https://account.test.invalid",
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32), OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
    OLUME_ACCOUNT_DATA_DIR: path.join(directory, "data"),
  };
  const configFile = path.join(directory, "account.env");
  writeFileSync(configFile, Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join("\n"), { mode: 0o600 });
  const config = readConfig(env);
  const stateFile = path.join(config.dataDirectory, "state.enc");
  const run = (input: unknown = credentials) => runBootstrapOperation(["bootstrap-account", configFile], Readable.from([JSON.stringify(input)]));
  return { directory, configFile, env, config, stateFile, run };
}

function application(config: ReturnType<typeof readConfig>) {
  const disk = openFileStore(config.dataDirectory, config.storageKey, config);
  cleanups.push(disk.close);
  const handle = createAccountService({ ...config, store: disk.store, gateway: createNewApiAdapter({
    baseUrl: config.gatewayUrl, region: config.region, tokenNamespace: config.tokenNamespace,
  }) });
  const transport: typeof fetch = async (input, init) => handle(new Request(input, init));
  const client = new CindyAuthClient({ baseUrl: config.publicUrl, region: config.region,
    clientType: "mobile", deviceId: "synthetic-mobile", fetch: transport });
  const request = (route: string, token: string, method = "GET", body?: unknown) => transport(config.publicUrl + route, {
    method, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  async function login(method = "password", password = credentials.password) {
    const verifier = "synthetic-verifier-".repeat(4);
    const page = await transport(client.buildAuthorizeUrl({ kind: "account", providerOrConnectionId: "olume",
      redirectUri: "olumecn://auth", codeChallenge: digest(verifier), state: "synthetic-state" }));
    const html = await page.text();
    expect(html).toContain('name="method" value="password"');
    expect(html).not.toContain('name="method" value="gateway"');
    expect(html).not.toContain('name="method" value="enroll"');
    const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1];
    const response = await transport(config.publicUrl + "/api/auth/account/submit", { method: "POST", headers: {
      Origin: config.publicUrl, Cookie: page.headers.get("set-cookie")!.split(";")[0],
      "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ method, authorization: field("authorization"), csrf: field("csrf"), username: credentials.login, password }) });
    return { response, exchange: () => client.exchangeAuthorizationCode(new URL(response.headers.get("location")!).searchParams.get("code")!, verifier) };
  }
  return { disk, client, request, login };
}

describe("空库离线初始化与明确禁用网关", () => {
  it("显式 disabled 不伪造网关地址，预检如实可用且错误配置不能静默降级", async () => {
    const f = fixture();
    expect(f.config).toMatchObject({ gatewayMode: "disabled", gatewayUrl: undefined, deployment: undefined });
    expect(runOperation(["preflight", f.configFile], {})).toMatchObject({ status: "checked", gatewayMode: "disabled", catalogModelCount: 0 });
    expect(existsSync(f.config.dataDirectory)).toBe(false);
    for (const change of [
      { OLUME_GATEWAY_MODE: "" }, { OLUME_GATEWAY_MODE: "new-api" }, { OLUME_GATEWAY_MODE: "invalid" },
      { OLUME_GATEWAY_URL: "https://old.invalid" }, { OLUME_GATEWAY_DEPLOYMENT_ID: "old" },
      { OLUME_ACCOUNT_MIGRATE_V1_FROM: "https://old.invalid" }, { OLUME_MODEL_CATALOG_FILE: "unexpected.json" },
    ]) expect(() => readConfig({ ...f.env, ...change })).toThrow();
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("禁止网络"));
    const adapter = createNewApiAdapter({ region: "cn", tokenNamespace: f.config.tokenNamespace });
    await expect(adapter.login("ignored", "ignored")).rejects.toMatchObject({ code: "GATEWAY_NOT_CONFIGURED", status: 503 });
    expect(network).not.toHaveBeenCalled();
  });

  it("本地密码经浏览器合同登录、重启刷新与注销；所有模型入口明确拒绝且不访问网关", async () => {
    const f = fixture();
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("禁止网络"));
    expect(await f.run()).toMatchObject({ status: "ok", localAccountCreated: true });
    const encrypted = readFileSync(f.stateFile);
    expect(encrypted.toString()).not.toContain(credentials.password);
    const state = unsealState(encrypted, f.config.storageKey);
    expect(state.version).toBe(6);
    if (state.version !== 6) throw new Error("合成版本错误");
    const ownerId = Object.keys(state.accounts)[0];
    expect(state.accounts[ownerId]).toMatchObject({ loginIdentities: [], passwordCredential: { login: "first.local", algorithm: "scrypt-v1" } });
    expect(state.bindings).toEqual({});
    expect(state.deployments).toEqual({});
    const app = application(f.config);
    const denied = await app.login("gateway");
    expect(denied.response.status).toBe(503);
    expect(denied.response.headers.get("X-Auth-Error")).toBe("GATEWAY_NOT_CONFIGURED");
    expect((await app.login("password", "incorrect")).response.status).toBe(401);
    const attempt = await app.login();
    expect(attempt.response.status).toBe(303);
    const tokens = await attempt.exchange();
    if (tokens.status !== "ok") throw new Error("本地登录失败");
    expect((await app.client.getMe(tokens.accessToken)).membership.displayName).toBe(credentials.displayName);
    expect(await (await app.request("/api/olume/gateway-binding", tokens.accessToken)).json())
      .toEqual({ deploymentId: null, binding: null, configured: false });
    const inference = Object.values(app.disk.store.read().sessions)[0].inferenceToken;
    for (const [route, method, token] of [
      ["/api/model-access/credentials", "GET", tokens.accessToken],
      ["/api/model-access/credentials/rotate", "POST", tokens.accessToken],
      ["/api/model-access/models?schemaVersion=5", "GET", tokens.accessToken],
      ["/api/olume/usage", "GET", tokens.accessToken],
      ["/api/olume/gateway-binding", "POST", tokens.accessToken],
      ["/gateway/v1/chat/completions", "POST", inference],
    ]) {
      const response = await app.request(route, token, method, method === "POST" ? {} : undefined);
      expect(response.status).toBe(503);
      expect(await response.json()).toMatchObject({ error: { code: "GATEWAY_NOT_CONFIGURED" } });
    }
    app.disk.close();
    const restarted = application(f.config);
    const refreshed = await restarted.client.refresh(tokens.refreshToken);
    const sessions = createSessions({ ...f.config, store: restarted.disk.store, issuer: f.config.publicUrl });
    expect((await sessions.authenticate(refreshed.accessToken)).session.accountId).toBe(ownerId);
    await restarted.client.logout(refreshed.accessToken);
    await expect(restarted.client.refresh(refreshed.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    expect(network).not.toHaveBeenCalled();
  });

  it("拒绝重复初始化、旧版本、错误密钥或现有锁；拒绝不改原始密文", async () => {
    const f = fixture();
    await f.run();
    const before = readFileSync(f.stateFile);
    await expect(f.run({ ...credentials, login: "second.local" })).rejects.toMatchObject({ code: "BOOTSTRAP_REQUIRES_EMPTY_STATE" });
    expect(readFileSync(f.stateFile)).toEqual(before);
    const unlock = lockDirectory(f.config.dataDirectory);
    try { await expect(f.run()).rejects.toMatchObject({ code: "EEXIST" }); } finally { unlock(); }
    expect(readFileSync(f.stateFile)).toEqual(before);
    for (const bytes of [sealState({ ...emptyState(), version: 3 }, f.config.storageKey), sealState(emptyState(), Buffer.alloc(32, 9))]) {
      writeFileSync(f.stateFile, bytes);
      await expect(f.run()).rejects.toThrow();
      expect(readFileSync(f.stateFile)).toEqual(bytes);
      expect(existsSync(path.join(f.config.dataDirectory, "service.lock"))).toBe(false);
    }
  });

  it("无效或超量输入、弱密码在写入前拒绝，命令参数不能携带凭据", async () => {
    const f = fixture();
    for (const input of [{ ...credentials, password: "weak" }, { ...credentials, login: "bad login" },
      { ...credentials, displayName: "\u0000" }, { ...credentials, admin: true }]) {
      await expect(f.run(input)).rejects.toThrow();
      expect(existsSync(f.stateFile)).toBe(false);
    }
    for (const text of ["invalid-json", "x".repeat(4097)]) {
      await expect(runBootstrapOperation(["bootstrap-account", f.configFile], Readable.from([text]))).rejects.toThrow();
    }
    await expect(runBootstrapOperation(["bootstrap-account", f.configFile, "password-argument"], Readable.from([]))).rejects.toThrow();
    expect(existsSync(f.stateFile)).toBe(false);
  });

  it("持久空 V6 可初始化；接入或再次禁用网关不改变本地身份和旧绑定", async () => {
    const f = fixture();
    mkdirSync(f.config.dataDirectory);
    writeFileSync(f.stateFile, sealState(emptyState(), f.config.storageKey));
    await f.run();
    const disk = openFileStore(f.config.dataDirectory, f.config.storageKey, f.config);
    cleanups.push(disk.close);
    const sessions = createSessions({ ...f.config, store: disk.store, issuer: f.config.publicUrl,
      deployment: { id: "future-test", url: "https://future.invalid" } });
    const local = await sessions.passwordLogin(credentials.login, credentials.password);
    const other = await sessions.register({ id: 1, username: credentials.login, displayName: "同名合成网关账户", cookie: "SYNTHETIC", apiKey: "SYNTHETIC" });
    expect(other).not.toBe(local.accountId);
    expect((await sessions.passwordLogin(credentials.login, credentials.password)).accountId).toBe(local.accountId);
    expect(disk.store.read().accounts[local.accountId].loginIdentities).toEqual([]);
    const pair = await sessions.issue(local.accountId, "synthetic-device", undefined, local.credentialRevision);
    const { session } = await sessions.authenticate(pair.accessToken);
    await sessions.rebind(session.id, null, { id: 2, username: "model-only", displayName: "仅模型账户", cookie: "SYNTHETIC", apiKey: "SYNTHETIC" });
    const before = disk.store.read();
    const disabled = createSessions({ ...f.config, store: disk.store, issuer: f.config.publicUrl });
    expect((await disabled.authenticate(pair.accessToken)).session.accountId).toBe(local.accountId);
    expect(() => disabled.gateway(session.id)).toThrow("GATEWAY_NOT_CONFIGURED");
    expect(disk.store.read()).toEqual(before);
  });

  it("实际 CLI 从管道读入，不继承隐式配置，成功/失败输出均不回显凭据", () => {
    const f = fixture();
    const release = path.join(f.directory, "release");
    const built = spawnSync(process.execPath, [fileURLToPath(new URL("../../scripts/build-release.mjs", import.meta.url)), release], {
      encoding: "utf8", timeout: 15_000,
    });
    expect(built.status).toBe(0);
    const args = [path.join(release, "operations.mjs"), "bootstrap-account", f.configFile];
    const invoke = (input: string, extra: string[] = []) => spawnSync(process.execPath, [...args, ...extra], {
      cwd: f.directory, env: { OLUME_ACCOUNT_DATA_DIR: "/SYNTHETIC_WRONG_ENV" }, input, encoding: "utf8", timeout: 10_000,
    });
    const successful = invoke(JSON.stringify(credentials));
    expect(successful.status).toBe(0);
    expect(JSON.parse(successful.stdout)).toMatchObject({ status: "ok", localAccountCreated: true });
    const rejected = invoke(JSON.stringify(credentials));
    expect(rejected.status).toBe(1);
    const extra = invoke("", [credentials.password]);
    expect(extra.status).toBe(1);
    for (const result of [successful, rejected, extra]) {
      for (const secret of [credentials.password, credentials.login, f.env.OLUME_ACCOUNT_STORAGE_KEY, f.directory])
        expect(result.stdout + result.stderr).not.toContain(secret);
    }
    expect(existsSync(path.join(f.config.dataDirectory, "service.lock"))).toBe(false);
  });
});
