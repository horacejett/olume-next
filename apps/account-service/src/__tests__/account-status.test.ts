import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { CindyAuthClient } from "@cindy/auth-client";
import { runAccountLifecycleOperation } from "../account-lifecycle.ts";
import { runOperation } from "../operations.ts";
import { readConfig } from "../config.ts";
import { createPasswordCredential } from "../passwords.ts";
import { createNewApiAdapter } from "../new-api.ts";
import { createAccountService } from "../service.ts";
import { createSessions, digest } from "../sessions.ts";
import { createCloudIsSessionActive } from "../cloud-authenticate.ts";
import { openFileStore, sealState, unsealState } from "../store.ts";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanups.splice(0).reverse()) close(); });
const password = "SYNTHETIC stable password 2026";
const gateway = { id: 1, username: "first", displayName: "首位用户", cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_KEY" };

async function setup() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "olume-status-"));
  cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = {
    OLUME_ACCOUNT_REGION: "cn", OLUME_GATEWAY_URL: "https://gateway.test.invalid", OLUME_GATEWAY_DEPLOYMENT_ID: "synthetic",
    OLUME_ACCOUNT_PUBLIC_URL: "https://account.test.invalid", OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32), OLUME_ACCOUNT_DATA_DIR: path.join(directory, "data"),
  };
  const configFile = path.join(directory, "account.env");
  fs.writeFileSync(configFile, Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join("\n"), { mode: 0o600 });
  const config = readConfig(env);
  const stateFile = path.join(config.dataDirectory, "state.enc");
  const run = (command: string, accountId: string) => runAccountLifecycleOperation([command, configFile], Readable.from([JSON.stringify({ accountId })]));
  const read = () => {
    const state = unsealState(fs.readFileSync(stateFile), config.storageKey);
    if (state.version !== 6) throw new Error("合成版本错误");
    return state;
  };
  function open() {
    const disk = openFileStore(config.dataDirectory, config.storageKey, config);
    cleanups.push(disk.close);
    const sessions = createSessions({ ...config, store: disk.store, issuer: config.publicUrl });
    const adapter = { ...createNewApiAdapter({ baseUrl: config.gatewayUrl, region: config.region, tokenNamespace: config.tokenNamespace }),
      login: vi.fn(async () => gateway), authenticateIdentity: vi.fn(async () => ({ id: gateway.id })) };
    const handle = createAccountService({ ...config, store: disk.store, gateway: adapter });
    const transport: typeof fetch = async (url, init) => handle(new Request(url, init));
    const client = new CindyAuthClient({ baseUrl: config.publicUrl, region: config.region, clientType: "mobile", deviceId: "phone", fetch: transport });
    async function authorize(method = "password") {
      const verifier = "synthetic-verifier-".repeat(4);
      const page = await transport(client.buildAuthorizeUrl({ kind: "account", providerOrConnectionId: "olume",
        redirectUri: "olumecn://auth", codeChallenge: digest(verifier), state: "synthetic-state" }));
      const html = await page.text();
      const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1];
      const response = await transport(config.publicUrl + "/api/auth/account/submit", { method: "POST", headers: {
        Origin: config.publicUrl, Cookie: page.headers.get("set-cookie")!.split(";")[0], "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ method, authorization: field("authorization"), csrf: field("csrf"), username: "first", password,
          login: "replacement", newPassword: password, confirmPassword: password }) });
      return { response, exchange: (target = client) => target.exchangeAuthorizationCode(new URL(response.headers.get("location")!).searchParams.get("code")!, verifier) };
    }
    return { disk, sessions, client, authorize, check: createCloudIsSessionActive(sessions) };
  }
  const app = open();
  const accountId = await app.sessions.register(gateway);
  await app.sessions.enrollPassword(gateway.id, await createPasswordCredential("first", password, Date.now()), Date.now() + 60_000);
  const otherId = await app.sessions.register({ ...gateway, id: 2, username: "second" });
  app.disk.close();
  return { directory, env, configFile, config, stateFile, accountId, otherId, run, read, open };
}

describe("V6 持久停用与明确恢复", () => {
  it("停用在重启后阻断全部身份入口，恢复保留原密码但不复活任何旧会话", async () => {
    const f = await setup();
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("禁止网络"));
    const app = f.open();
    const auth = await app.authorize();
    expect(auth.response.status).toBe(303);
    const tokens = await auth.exchange();
    if (tokens.status !== "ok") throw new Error("合成登录失败");
    const identity = { ownerId: f.accountId, region: "cn" as const, deviceId: "phone", sessionId: tokens.refreshToken.split(".")[0] };
    const otherTokens = await app.sessions.issue(f.otherId, "other-phone");
    const otherIssuer = createSessions({ ...f.config, store: app.disk.store, issuer: "https://old.test.invalid" });
    await otherIssuer.issue(f.accountId, "old-device");
    const pending = await app.authorize();
    const before = app.disk.store.read();
    const inference = before.sessions[identity.sessionId].inferenceToken;
    expect(app.sessions.inference(inference).gateway.id).toBe(1);
    app.disk.close();
    expect(await f.run("account-disable", f.accountId)).toMatchObject({ accountStatus: "disabled", revokedSessionCount: 2 });
    const disabled = f.read();
    expect(disabled.accounts[f.accountId]).toEqual({ ...before.accounts[f.accountId], status: "disabled", statusChangedAt: expect.any(Number) });
    expect(disabled.accounts[f.otherId]).toEqual(before.accounts[f.otherId]);
    expect(disabled.bindings).toEqual(before.bindings);
    const bytes = fs.readFileSync(f.stateFile);
    expect(await f.run("account-disable", f.accountId)).toMatchObject({ revokedSessionCount: 0 });
    expect(fs.readFileSync(f.stateFile)).toEqual(bytes);
    await expect(runAccountLifecycleOperation(["account-create", f.configFile], Readable.from([JSON.stringify({
      login: "FIRST", password, displayName: "不能替代停用账户",
    })]))).rejects.toMatchObject({ code: "LOGIN_NAME_UNAVAILABLE" });
    const restarted = f.open();
    await expect(restarted.sessions.passwordLogin("first", password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(restarted.sessions.register(gateway)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    await expect(restarted.sessions.issue(f.accountId, "new-device")).rejects.toMatchObject({ code: "INVALID_GRANT" });
    await expect(restarted.client.getMe(tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
    await expect(restarted.client.refresh(tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    expect(() => restarted.sessions.inference(inference)).toThrow("UNAUTHORIZED");
    await expect(restarted.check(identity)).resolves.toBe(false);
    for (const method of ["password", "gateway", "enroll"])
      expect((await restarted.authorize(method)).response.status).toBe(401);
    await expect(restarted.sessions.authenticate(otherTokens.accessToken)).resolves.toHaveProperty("session.accountId", f.otherId);
    await expect(pending.exchange(restarted.client)).rejects.toMatchObject({ statusCode: 401 });
    expect(Object.keys(restarted.disk.store.read().accounts)).toHaveLength(2);
    restarted.disk.close();
    expect(await f.run("account-enable", f.accountId)).toMatchObject({ accountStatus: "active", revokedSessionCount: 0 });
    const enabled = f.open();
    expect((await enabled.sessions.passwordLogin("first", password)).accountId).toBe(f.accountId);
    expect(enabled.disk.store.read().accounts[f.accountId].passwordCredential).toEqual(before.accounts[f.accountId].passwordCredential);
    await expect(enabled.check(identity)).resolves.toBe(false);
    await expect(enabled.client.refresh(tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    const fresh = await (await enabled.authorize()).exchange();
    expect(fresh.status).toBe("ok");
    expect(network).not.toHaveBeenCalled();
  });

  it("即使持久快照残留会话，所有鉴权与 refresh 重试仍拒绝 disabled", async () => {
    const f = await setup();
    const app = f.open();
    const tokens = await app.sessions.issue(f.accountId, "phone");
    const refreshed = await app.sessions.refresh(tokens.refreshToken, "phone");
    const sessionId = tokens.refreshToken.split(".")[0];
    const session = app.disk.store.read().sessions[sessionId];
    const pending = await app.authorize();
    await app.disk.store.transaction((state) => { state.accounts[f.accountId].status = "disabled"; });
    await expect(pending.exchange()).rejects.toMatchObject({ statusCode: 401 });
    for (const token of [tokens.accessToken, refreshed.accessToken])
      await expect(app.sessions.authenticate(token)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    for (const token of [tokens.refreshToken, refreshed.refreshToken])
      await expect(app.sessions.refresh(token, "phone")).rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    expect(() => app.sessions.inference(session.inferenceToken)).toThrow("UNAUTHORIZED");
    await expect(app.check({ ownerId: f.accountId, region: "cn", deviceId: "phone", sessionId })).resolves.toBe(false);
    const actor = { ownerId: f.accountId, region: "cn" as const, deviceId: "phone", sessionId, expiresAt: Date.now() + 60_000 };
    await expect(app.sessions.readAccountProfile(actor)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.sessions.updateProfile(sessionId, { displayName: "不能改名" })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.sessions.rebind(sessionId, session.bindingId, { ...gateway, id: 3 })).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.sessions.rotateInference(sessionId)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.sessions.revokeDeviceSessions(actor, "phone")).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(app.sessions.enrollPassword(1, await createPasswordCredential("replacement", password, Date.now()), Date.now() + 60_000))
      .rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    app.disk.close();
    expect(await f.run("account-enable", f.accountId)).toMatchObject({ revokedSessionCount: 1 });
    expect(f.read().sessions).toEqual({});
  });

  it("停用或恢复写盘失败保持旧密文和会话，解除故障后可重试", async () => {
    const f = await setup();
    const app = f.open();
    await app.sessions.issue(f.accountId, "phone");
    app.disk.close();
    for (const command of ["account-disable", "account-enable"]) {
      const before = fs.readFileSync(f.stateFile);
      vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("合成磁盘故障"); });
      await expect(f.run(command, f.accountId)).rejects.toThrow("合成磁盘故障");
      expect(fs.readFileSync(f.stateFile)).toEqual(before);
      expect(fs.existsSync(path.join(f.config.dataDirectory, "service.lock"))).toBe(false);
      await expect(f.run(command, f.accountId)).resolves.toMatchObject({ status: "ok" });
    }
  });

  it("原地恢复不能解除当前停用、遗失账号或释放其密码名/固定锚点", async () => {
    const f = await setup();
    const old = f.read();
    await f.run("account-disable", f.accountId);
    const disabled = f.read();
    const before = fs.readFileSync(f.stateFile);
    const missing = structuredClone(disabled);
    delete missing.accounts[f.accountId];
    missing.bindings = {};
    const missingAnchor = structuredClone(disabled);
    missingAnchor.accounts[f.accountId].loginIdentities = [];
    const missingLogin = structuredClone(disabled);
    delete missingLogin.accounts[f.accountId].passwordCredential;
    for (const state of [old, missing, missingAnchor, missingLogin]) {
      const snapshot = path.join(f.directory, "snapshot.enc");
      fs.writeFileSync(snapshot, sealState(state, f.config.storageKey));
      expect(() => runOperation(["restore", snapshot], f.env)).toThrow("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS");
      expect(fs.readFileSync(f.stateFile)).toEqual(before);
    }
    const changedDeployment = structuredClone(disabled);
    changedDeployment.deployments.synthetic.url = "https://other.test.invalid";
    const changedSnapshot = path.join(f.directory, "changed-deployment.enc");
    fs.writeFileSync(changedSnapshot, sealState(changedDeployment, f.config.storageKey));
    expect(() => runOperation(["restore", changedSnapshot], { ...f.env, OLUME_GATEWAY_URL: "https://other.test.invalid" }))
      .toThrow("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS");
    expect(fs.readFileSync(f.stateFile)).toEqual(before);
    const snapshot = path.join(f.directory, "disabled.enc");
    fs.writeFileSync(snapshot, before);
    expect(runOperation(["restore", snapshot], f.env)).toMatchObject({ sessionsRevoked: true });
    expect(f.read().accounts[f.accountId].status).toBe("disabled");
    const restarted = f.open();
    await expect(restarted.sessions.passwordLogin("first", password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  });

  it("停用再恢复后，原地旧快照不能回退代次而复活持久分享授权", async () => {
    const f = await setup();
    const old = fs.readFileSync(f.stateFile);
    await f.run("account-disable", f.accountId);
    await f.run("account-enable", f.accountId);
    const current = fs.readFileSync(f.stateFile);
    const snapshot = path.join(f.directory, "before-disable.enc");
    fs.writeFileSync(snapshot, old);
    expect(() => runOperation(["restore", snapshot], f.env)).toThrow("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS");
    expect(fs.readFileSync(f.stateFile)).toEqual(current);
    // 也不能先抹掉已恢复账户，再从更旧快照带回相同UUID和旧代次。
    const missing = f.read();
    delete missing.accounts[f.accountId];
    missing.bindings = Object.fromEntries(Object.entries(missing.bindings).filter(([, value]) => value.accountId !== f.accountId));
    fs.writeFileSync(snapshot, sealState(missing, f.config.storageKey));
    expect(() => runOperation(["restore", snapshot], f.env)).toThrow("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS");
    expect(fs.readFileSync(f.stateFile)).toEqual(current);
  });

  it("独立产物 CLI 停用/恢复可重复执行，输入不能夹带密码或额外权限", async () => {
    const f = await setup();
    const release = path.join(f.directory, "release");
    const built = spawnSync(process.execPath, [fileURLToPath(new URL("../../scripts/build-release.mjs", import.meta.url)), release], { encoding: "utf8", timeout: 15_000 });
    expect(built.status).toBe(0);
    const invoke = (command: string, value: unknown) => spawnSync(process.execPath, [path.join(release, "operations.mjs"), command, f.configFile], {
      input: JSON.stringify(value), encoding: "utf8", timeout: 10_000,
    });
    const rejected = invoke("account-disable", { accountId: f.accountId, password, admin: true });
    expect(rejected.status).toBe(1);
    const disabled = invoke("account-disable", { accountId: f.accountId });
    expect(disabled.status).toBe(0);
    expect(f.read().accounts[f.accountId].status).toBe("disabled");
    const enabled = invoke("account-enable", { accountId: f.accountId });
    expect(enabled.status).toBe(0);
    expect(f.read().accounts[f.accountId].status).toBe("active");
    for (const result of [rejected, disabled, enabled])
      for (const secret of [password, f.directory, f.env.OLUME_ACCOUNT_STORAGE_KEY, gateway.apiKey])
        expect(result.stdout + result.stderr).not.toContain(secret);
  });
});
