import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { CindyAuthClient } from "@cindy/auth-client";
import { runBootstrapOperation } from "../account-bootstrap.ts";
import { runAccountLifecycleOperation } from "../account-lifecycle.ts";
import { readConfig } from "../config.ts";
import { createNewApiAdapter } from "../new-api.ts";
import { createAccountService } from "../service.ts";
import { createSessions, digest } from "../sessions.ts";
import { emptyState, lockDirectory, openFileStore, sealState, unsealState } from "../store.ts";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanups.splice(0).reverse()) close(); });
const first = { login: "First.Local", password: "SYNTHETIC first password 2026", displayName: "首位用户" };
const second = { login: "Second.Local", password: "SYNTHETIC second password 2026", displayName: "第二位用户" };
const deployment = { id: "synthetic", url: "https://gateway.test.invalid" };
const gateway = { id: 1, username: "synthetic", displayName: "合成网关", cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_KEY" };
const input = (value: unknown) => Readable.from([JSON.stringify(value)]);

function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "olume-lifecycle-"));
  cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  const env = {
    OLUME_ACCOUNT_REGION: "cn", OLUME_GATEWAY_MODE: "disabled",
    OLUME_ACCOUNT_PUBLIC_URL: "https://account.test.invalid",
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32), OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
    OLUME_ACCOUNT_DATA_DIR: path.join(directory, "data"),
  };
  const configFile = path.join(directory, "account.env");
  fs.writeFileSync(configFile, Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join("\n"), { mode: 0o600 });
  const config = readConfig(env);
  const stateFile = path.join(config.dataDirectory, "state.enc");
  const read = () => {
    const state = unsealState(fs.readFileSync(stateFile), config.storageKey);
    if (state.version !== 5) throw new Error("合成版本错误");
    return state;
  };
  const run = (command: string, value: unknown) => runAccountLifecycleOperation([command, configFile], input(value));
  const bootstrap = () => runBootstrapOperation(["bootstrap-account", configFile], input(first));
  return { directory, env, configFile, config, stateFile, read, run, bootstrap };
}

function application(config: ReturnType<typeof readConfig>) {
  const disk = openFileStore(config.dataDirectory, config.storageKey, config);
  cleanups.push(disk.close);
  const sessions = createSessions({ ...config, store: disk.store, issuer: config.publicUrl });
  const handle = createAccountService({ ...config, store: disk.store, gateway: createNewApiAdapter({
    baseUrl: config.gatewayUrl, region: config.region, tokenNamespace: config.tokenNamespace,
  }) });
  const transport: typeof fetch = async (url, init) => handle(new Request(url, init));
  const client = new CindyAuthClient({ baseUrl: config.publicUrl, region: config.region,
    clientType: "mobile", deviceId: "synthetic-mobile", fetch: transport });
  async function login(credentials: typeof first) {
    const verifier = "synthetic-verifier-".repeat(4);
    const page = await transport(client.buildAuthorizeUrl({ kind: "account", providerOrConnectionId: "olume",
      redirectUri: "olumecn://auth", codeChallenge: digest(verifier), state: "synthetic-state" }));
    const html = await page.text();
    const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1];
    const response = await transport(config.publicUrl + "/api/auth/account/submit", { method: "POST", headers: {
      Origin: config.publicUrl, Cookie: page.headers.get("set-cookie")!.split(";")[0],
      "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ method: "password", authorization: field("authorization"), csrf: field("csrf"),
        username: credentials.login, password: credentials.password }) });
    expect(response.status).toBe(303);
    const tokens = await client.exchangeAuthorizationCode(new URL(response.headers.get("location")!).searchParams.get("code")!, verifier);
    if (tokens.status !== "ok") throw new Error("合成登录失败");
    return tokens;
  }
  return { disk, sessions, client, login };
}

describe("已初始化账户库的离线生命周期", () => {
  it("第二位独立用户获得新 UUID，经原 PKCE 入口登录并在重启后刷新，不访问网关", async () => {
    const f = fixture();
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("禁止网络"));
    await f.bootstrap();
    const seeded = application(f.config);
    const seedTokens = await seeded.login(first);
    const seedSession = (await seeded.sessions.authenticate(seedTokens.accessToken)).session;
    await createSessions({ ...f.config, store: seeded.disk.store, issuer: f.config.publicUrl, deployment })
      .rebind(seedSession.id, null, gateway);
    seeded.disk.close();
    const before = f.read();
    const firstId = Object.keys(before.accounts)[0];
    const result = await f.run("account-create", second);
    expect(result).toMatchObject({ operation: "account-create", status: "ok", region: "cn" });
    const after = f.read();
    const secondId = Object.keys(after.accounts).find((id) => id !== firstId)!;
    expect(result.accountId).toBe(secondId);
    expect(after.accounts[firstId]).toEqual(before.accounts[firstId]);
    expect(after.accounts[secondId]).toMatchObject({ loginIdentities: [], passwordCredential: { login: "second.local" } });
    expect(new Set(Object.entries(after.accounts).flatMap(([id, account]) => [id, account.membership.id, account.membership.passportId])).size).toBe(6);
    expect(after.bindings).toEqual(before.bindings);
    expect(after.deployments).toEqual(before.deployments);
    expect(after.sessions).toEqual(before.sessions);
    expect(fs.readFileSync(f.stateFile).toString()).not.toContain(second.password);
    const app = application(f.config);
    const firstTokens = await app.login(first);
    const secondTokens = await app.login(second);
    expect((await app.sessions.authenticate(firstTokens.accessToken)).session.accountId).toBe(firstId);
    expect((await app.sessions.authenticate(secondTokens.accessToken)).session.accountId).toBe(secondId);
    expect((await app.client.getMe(secondTokens.accessToken)).membership.displayName).toBe(second.displayName);
    await expect(app.sessions.passwordLogin(second.login, first.password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    app.disk.close();
    const restarted = application(f.config);
    const refreshed = await restarted.client.refresh(secondTokens.refreshToken);
    expect((await restarted.sessions.authenticate(refreshed.accessToken)).session.accountId).toBe(secondId);
    expect(network).not.toHaveBeenCalled();
  });

  it("按 UUID 撤销跨设备和 issuer 的全部会话，其他账户不受影响；原密码仍可重新登录", async () => {
    const f = fixture();
    await f.bootstrap();
    const secondId = (await f.run("account-create", second)).accountId;
    const firstId = Object.keys(f.read().accounts).find((id) => id !== secondId)!;
    const app = application(f.config);
    const firstTokens = await app.login(first);
    const secondTokens = await app.login(second);
    const bound = createSessions({ ...f.config, store: app.disk.store, issuer: f.config.publicUrl, deployment });
    await bound.rebind((await app.sessions.authenticate(firstTokens.accessToken)).session.id, null, gateway);
    await bound.rebind((await app.sessions.authenticate(secondTokens.accessToken)).session.id, null, { ...gateway, id: 2 });
    const otherIssuer = createSessions({ ...f.config, store: app.disk.store, issuer: "https://other.test.invalid", deployment });
    const otherTokens = await otherIssuer.issue(firstId, "another-device");
    const before = app.disk.store.read();
    const targetSessions = Object.values(before.sessions).filter((session) => session.accountId === firstId);
    for (const session of targetSessions)
      expect((session.issuer === f.config.publicUrl ? bound : otherIssuer).inference(session.inferenceToken).gateway.id).toBe(1);
    const secondInference = Object.values(before.sessions).find((session) => session.accountId === secondId)!.inferenceToken;
    app.disk.close();
    expect(await f.run("account-revoke-sessions", { accountId: firstId })).toMatchObject({ status: "ok", accountId: firstId, revokedSessionCount: 2 });
    const revoked = f.read();
    expect(revoked.accounts).toEqual(before.accounts);
    expect(revoked.bindings).toEqual(before.bindings);
    expect(revoked.deployments).toEqual(before.deployments);
    expect(revoked.sessions).toEqual(Object.fromEntries(Object.entries(before.sessions).filter(([, session]) => session.accountId === secondId)));
    const bytes = fs.readFileSync(f.stateFile);
    expect(await f.run("account-revoke-sessions", { accountId: firstId })).toMatchObject({ revokedSessionCount: 0 });
    expect(fs.readFileSync(f.stateFile)).toEqual(bytes);
    const restarted = application(f.config);
    await expect(restarted.client.getMe(firstTokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
    await expect(restarted.client.refresh(firstTokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    const restartedBound = createSessions({ ...f.config, store: restarted.disk.store, issuer: f.config.publicUrl, deployment });
    const restartedOther = createSessions({ ...f.config, store: restarted.disk.store, issuer: "https://other.test.invalid", deployment });
    await expect(restartedOther.authenticate(otherTokens.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    await expect(restartedOther.refresh(otherTokens.refreshToken, "another-device")).rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    for (const session of targetSessions)
      expect(() => (session.issuer === f.config.publicUrl ? restartedBound : restartedOther).inference(session.inferenceToken)).toThrow("UNAUTHORIZED");
    expect(restartedBound.inference(secondInference).gateway.id).toBe(2);
    expect((await restarted.client.getMe(secondTokens.accessToken)).membership.displayName).toBe(second.displayName);
    await expect(restarted.client.refresh(secondTokens.refreshToken)).resolves.toHaveProperty("accessToken");
    const newLogin = await restarted.login(first);
    expect((await restarted.sessions.authenticate(newLogin.accessToken)).session.accountId).toBe(firstId);
  });

  it("拒绝同名覆盖、弱密码、额外字段、未知 UUID 和错误输入，密文保持原样", async () => {
    const f = fixture();
    await f.bootstrap();
    const before = fs.readFileSync(f.stateFile);
    for (const value of [
      { ...second, login: " first.LOCAL " }, { ...second, password: "weak" }, { ...second, login: "invalid login" },
      { ...second, displayName: "\u0000" }, { ...second, admin: true }, { ...second, accountId: randomUUID() },
    ]) await expect(f.run("account-create", value)).rejects.toThrow();
    for (const value of [{ accountId: randomUUID() }, { accountId: first.login }, { accountId: "__proto__" },
      { accountId: Object.keys(f.read().accounts)[0], all: true }])
      await expect(f.run("account-revoke-sessions", value)).rejects.toThrow();
    for (const value of ["invalid-json", "x".repeat(4097)])
      await expect(runAccountLifecycleOperation(["account-create", f.configFile], Readable.from([value]))).rejects.toThrow();
    await expect(runAccountLifecycleOperation(["account-create", f.configFile, second.password], input(second))).rejects.toThrow();
    await expect(f.run("account-reset-password", { accountId: randomUUID() })).rejects.toThrow();
    expect(fs.readFileSync(f.stateFile)).toEqual(before);
    expect(fs.existsSync(path.join(f.config.dataDirectory, "service.lock"))).toBe(false);
  });

  it("拒绝未初始化、空库、旧格式、错误密钥或不同区域，不自动迁移或清理残留锁", async () => {
    const f = fixture();
    await expect(f.run("account-create", second)).rejects.toThrow();
    expect(fs.existsSync(f.config.dataDirectory)).toBe(false);
    await f.bootstrap();
    const original = fs.readFileSync(f.stateFile);
    const changedRegion = f.read();
    Object.values(changedRegion.accounts)[0].region = "global";
    for (const bytes of [sealState(emptyState(), f.config.storageKey),
      sealState({ ...emptyState(), version: 3 }, f.config.storageKey),
      sealState(emptyState(), Buffer.alloc(32, 9)), sealState(changedRegion, f.config.storageKey)]) {
      fs.writeFileSync(f.stateFile, bytes);
      await expect(f.run("account-create", second)).rejects.toThrow();
      expect(fs.readFileSync(f.stateFile)).toEqual(bytes);
    }
    fs.writeFileSync(f.stateFile, original);
    const unlock = lockDirectory(f.config.dataDirectory);
    const lock = path.join(f.config.dataDirectory, "service.lock");
    const lockBytes = fs.readFileSync(lock);
    try {
      await expect(f.run("account-create", second)).rejects.toMatchObject({ code: "EEXIST" });
      await expect(f.run("account-revoke-sessions", { accountId: Object.keys(f.read().accounts)[0] })).rejects.toMatchObject({ code: "EEXIST" });
      expect(fs.readFileSync(lock)).toEqual(lockBytes);
    } finally { unlock(); }
    expect(fs.readFileSync(f.stateFile)).toEqual(original);
    expect(fs.readdirSync(f.config.dataDirectory)).toEqual(["state.enc"]);
  });

  it("原子写入失败不产生账户或撤销，释放锁后可重试", async () => {
    const f = fixture();
    await f.bootstrap();
    const app = application(f.config);
    const tokens = await app.login(first);
    const firstId = Object.keys(app.disk.store.read().accounts)[0];
    app.disk.close();
    const before = fs.readFileSync(f.stateFile);
    const inventory = fs.readdirSync(f.config.dataDirectory);
    for (const [command, value] of [["account-create", second], ["account-revoke-sessions", { accountId: firstId }]] as const) {
      vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("合成写入失败"); });
      await expect(f.run(command, value)).rejects.toThrow("合成写入失败");
      expect(fs.readFileSync(f.stateFile)).toEqual(before);
      expect(fs.readdirSync(f.config.dataDirectory)).toEqual(inventory);
    }
    const restarted = application(f.config);
    await expect(restarted.client.getMe(tokens.accessToken)).resolves.toHaveProperty("membership");
    restarted.disk.close();
    await expect(f.run("account-create", second)).resolves.toMatchObject({ status: "ok" });
    await expect(f.run("account-revoke-sessions", { accountId: firstId })).resolves.toMatchObject({ revokedSessionCount: 1 });
  });

  it("独立 CLI 通过管道开通和撤销，显式配置优先且所有结果均不回显秘密", async () => {
    const f = fixture();
    await f.bootstrap();
    const release = path.join(f.directory, "release");
    const built = spawnSync(process.execPath, [fileURLToPath(new URL("../../scripts/build-release.mjs", import.meta.url)), release], {
      encoding: "utf8", timeout: 15_000,
    });
    expect(built.status).toBe(0);
    const invoke = (command: string, value: unknown, extra: string[] = []) => spawnSync(process.execPath,
      [path.join(release, "operations.mjs"), command, f.configFile, ...extra], {
        cwd: f.directory, env: { OLUME_ACCOUNT_DATA_DIR: "/SYNTHETIC_WRONG_ENV" },
        input: JSON.stringify(value), encoding: "utf8", timeout: 10_000,
      });
    const created = invoke("account-create", second);
    expect(created.status).toBe(0);
    const result: { accountId: string; status: string } = JSON.parse(created.stdout);
    expect(result.status).toBe("ok");
    expect(f.read().accounts[result.accountId].passwordCredential?.login).toBe("second.local");
    const revoked = invoke("account-revoke-sessions", { accountId: result.accountId });
    expect(revoked.status).toBe(0);
    expect(JSON.parse(revoked.stdout)).toMatchObject({ revokedSessionCount: 0 });
    const duplicate = invoke("account-create", second);
    const extra = invoke("account-create", second, [second.password]);
    expect(duplicate.status).toBe(1);
    expect(extra.status).toBe(1);
    for (const run of [created, revoked, duplicate, extra]) {
      for (const secret of [first.password, second.password, second.login, second.displayName,
        f.env.OLUME_ACCOUNT_STORAGE_KEY, f.directory]) expect(run.stdout + run.stderr).not.toContain(secret);
    }
  });
});
