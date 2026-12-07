import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, existsSync } from "node:fs";
import { SignJWT, decodeJwt } from "jose";
import { CindyAuthClient } from "@cindy/auth-client";
import os from "node:os";
import path from "node:path";
import {
  createStateStore,
  openFileStore,
  sealState,
  unsealState,
} from "../store.ts";
import { createSessions, digest } from "../sessions.ts";
import { createAccountService } from "../service.ts";
import type { GatewayAdapter, LegacyServiceState, LegacyServiceStateV2 } from "../contracts.ts";
import { createPasswordCredential } from "../passwords.ts";
import { legacyStateSchemaV3 } from "../state-schema.ts";
import { runOperation } from "../operations.ts";
import { LOGIN_FLOW_DIRECTORY, LOGIN_FLOW_FILE } from "../login-flow.ts";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  folders
    .splice(0)
    .forEach((folder) => rmSync(folder, { recursive: true, force: true }));
});
const key = Buffer.alloc(32, 7);
const deployment = { id: "gateway-one", url: "https://gateway.example.invalid" };
const storeOptions = { deployment, region: "cn" as const };
const account = {
  id: 1,
  username: "test",
  displayName: "Test",
  cookie: "session=PRIVATE_COOKIE",
  apiKey: "sk-PRIVATE_KEY",
};
const membership = {
  id: "m",
  passportId: "original-passport",
  kind: "personal" as const,
  role: "owner" as const,
  displayName: "Test",
  email: null,
  orgId: null,
  orgName: null,
};

describe("加密事务存储", () => {
  it("密文不含凭据，错误密钥与字节篡改都拒绝恢复", () => {
    const state: LegacyServiceState = {
      version: 1, accounts: { "cn:1": { gateway: account, membership } }, sessions: {},
    };
    const bytes = sealState(state, key);
    expect(bytes.toString()).not.toContain("PRIVATE_");
    expect(unsealState(bytes, key)).toEqual(state);
    expect(() => unsealState(bytes, Buffer.alloc(32, 8))).toThrow();
    bytes[bytes.length - 1] ^= 1;
    expect(() => unsealState(bytes, key)).toThrow();
  });
  it("失败写盘不污染内存；并发事务不丢失更新", async () => {
    const [a, b] = [randomUUID(), randomUUID()];
    let fail = true;
    const store = createStateStore(undefined, () => {
      if (fail) throw new Error("disk full");
    });
    await expect(
      store.transaction((state) => {
        state.accounts[a] = { status: "active", statusChangedAt: 0, region: "cn", membership, loginIdentities: [] };
      }),
    ).rejects.toThrow();
    expect(store.read().accounts).toEqual({});
    fail = false;
    await Promise.all(
      [a, b].map((id) =>
        store.transaction(async (state) => {
          await Promise.resolve();
          state.accounts[id] = { status: "active", statusChangedAt: 0, region: "cn", membership, loginIdentities: [] };
        }),
      ),
    );
    expect(Object.keys(store.read().accounts)).toEqual([a, b]);
    const snapshot = store.read();
    delete snapshot.accounts[a];
    expect(store.read().accounts[a]).toBeDefined();
  });
  it("持久化后重启可续期；锁阻止第二实例；退出清锁且幂等", async () => {
    const folder = mkdtempSync(path.join(os.tmpdir(), "olume-account-"));
    folders.push(folder);
    const first = openFileStore(folder, key, storeOptions);
    try {
      expect(() => openFileStore(folder, key, storeOptions)).toThrow();
      const options = {
        store: first.store,
        signingKey: key,
        issuer: "https://account.example.invalid",
        region: "cn" as const,
        deployment,
      };
      const sessions = createSessions(options);
      const tokens = await sessions.issue(
        await sessions.register(account),
        "device",
      );
      first.close();
      first.close();
      const next = openFileStore(folder, key, storeOptions);
      try {
        const restored = createSessions({ ...options, store: next.store });
        expect(
          restored.gateway((await restored.authenticate(tokens.accessToken)).session.id),
        ).toEqual(account);
        expect(
          (await restored.refresh(tokens.refreshToken, "device")).refreshToken,
        ).not.toBe(tokens.refreshToken);
        expect(
          readFileSync(path.join(folder, "state.enc")).toString(),
        ).not.toContain("PRIVATE_");
        expect(statSync(path.join(folder, "state.enc")).mode & 0o777).toBe(
          0o600,
        );
      } finally {
        next.close();
      }
      expect(() => openFileStore(folder, Buffer.alloc(32, 8), storeOptions)).toThrow();
      const recover = openFileStore(folder, key, storeOptions);
      recover.close();
    } finally {
      first.close();
    }
  });
  it("不同区域、签发者和密钥均不能恢复另一个部署的访问凭证", async () => {
    const store = createStateStore();
    const options = {
      store,
      signingKey: key,
      issuer: "https://account.example.invalid",
      region: "cn" as const,
        deployment,
    };
    const sessions = createSessions(options);
    const tokens = await sessions.issue(
      await sessions.register(account),
      "device",
    );
    for (const changes of [
      { region: "global" as const },
      { issuer: "https://other.example.invalid" },
      { signingKey: Buffer.alloc(32, 9) },
    ]) {
      await expect(
        createSessions({ ...options, ...changes }).authenticate(
          tokens.accessToken,
        ),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
  });
});

// 保护生产启动迁移和既有客户端归属；V1 密文是真实旧合同的合成 fixture。
// 原有 store 测试只覆盖同版本重启，无法捕捉更换 sub 后旧令牌/owner 丢失。
const issuer = "https://account.example.invalid";
async function legacyFixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-identity-"));
  folders.push(directory);
  const now = Date.now();
  const sid = "legacy-session";
  const refreshToken = `${sid}.SYNTHETIC_REFRESH`;
  const input: LegacyServiceState = {
    version: 1,
    accounts: { "cn:1": { gateway: account, membership } },
    sessions: { [sid]: {
      id: sid, accountId: "cn:1", deviceId: "device", issuer,
      expiresAt: now + 30 * 24 * 60 * 60_000,
      refreshHash: digest(refreshToken), inferenceToken: "olume_SYNTHETIC_INFERENCE",
    } },
  };
  const accessToken = await new SignJWT({ sid, region: "cn" })
    .setProtectedHeader({ alg: "HS256", typ: "JWT" })
    .setIssuer(issuer).setAudience("olume-desktop").setSubject("cn:1")
    .setIssuedAt(Math.floor(now / 1000)).setExpirationTime(Math.floor(now / 1000) + 3600)
    .sign(key);
  const previousRefreshToken = `${sid}.SYNTHETIC_PREVIOUS_REFRESH`;
  input.sessions[sid].previousRefreshHash = digest(previousRefreshToken);
  input.sessions[sid].previousRefreshUntil = now + 30_000;
  input.sessions[sid].rotatedTokens = { accessToken, refreshToken };
  const bytes = sealState(input, key);
  const file = path.join(directory, "state.enc");
  writeFileSync(file, bytes, { mode: 0o600 });
  return { directory, file, bytes, now, input, accessToken, refreshToken, previousRefreshToken, sid };
}

it("V1 启动迁移保留 owner 和旧 JWT/refresh/sid，重启不重复分配身份", async () => {
  const fixture = await legacyFixture();
  const options = {
    ...storeOptions, legacyGatewayUrl: deployment.url, now: () => fixture.now,
  };
  const first = openFileStore(fixture.directory, key, options);
  const migrated = first.store.read();
  const subject = Object.keys(migrated.accounts)[0];
  expect(subject).toMatch(/^[0-9a-f-]{36}$/);
  expect(migrated.sessions[fixture.sid].accountId).toBe(subject);
  expect(migrated.accounts[subject].membership).toEqual(membership);
  expect(readFileSync(path.join(fixture.directory, "state.v1-backup.enc"))).toEqual(fixture.bytes);
  first.close();
  const once = readFileSync(fixture.file);
  const next = openFileStore(fixture.directory, key, storeOptions);
  try {
    expect(readFileSync(fixture.file)).toEqual(once);
    const gateway: GatewayAdapter = {
      login: async () => account,
      models: async () => ({ schemaVersion: 5, accountTier: "not_applicable", models: [] }),
      usage: async () => ({}),
      infer: async () => new Response("offline"),
    };
    const handle = createAccountService({
      ...storeOptions, store: next.store, gateway, signingKey: key, publicUrl: issuer,
      now: () => fixture.now,
    });
    const client = new CindyAuthClient({
      baseUrl: issuer, deviceId: "device", region: "cn", clientType: "desktop",
      fetch: (url, init) => handle(new Request(url, init)),
    });
    expect((await client.getMe(fixture.accessToken)).membership).toEqual(membership);
    expect(await client.refresh(fixture.previousRefreshToken)).toEqual({
      accessToken: fixture.accessToken, refreshToken: fixture.refreshToken, membership,
    });
    const pair = await client.refresh(fixture.refreshToken);
    expect(pair.membership).toEqual(membership);
    expect(decodeJwt(pair.accessToken).sub).toBe(subject);
    expect(pair.refreshToken.split(".")[0]).toBe(fixture.sid);
    const request = () => handle(new Request(issuer + "/gateway/v1/messages", {
      method: "POST", headers: { Authorization: "Bearer olume_SYNTHETIC_INFERENCE" }, body: "{}",
    }));
    expect(await (await request()).text()).toBe("offline");
    await client.logout(pair.accessToken);
    expect((await request()).status).toBe(401);
    await expect(client.getMe(fixture.accessToken)).rejects.toMatchObject({ statusCode: 401 });
    await expect(client.refresh(pair.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
  } finally { next.close(); }
});

it("迁移缺少原网关确认或持久化失败时保留 V1，解除故障后可重试", async () => {
  const fixture = await legacyFixture();
  expect(() => openFileStore(fixture.directory, key, storeOptions)).toThrow("MIGRATE_V1_FROM");
  expect(readFileSync(fixture.file)).toEqual(fixture.bytes);
  const options = { ...storeOptions, legacyGatewayUrl: deployment.url };
  const rename = vi.mocked(fs.renameSync).mockImplementationOnce(() => {
    throw new Error("合成磁盘故障");
  });
  expect(() => openFileStore(fixture.directory, key, options)).toThrow("合成磁盘故障");
  expect(readFileSync(fixture.file)).toEqual(fixture.bytes);
  expect(existsSync(path.join(fixture.directory, "service.lock"))).toBe(false);
  rename.mockClear();
  const recovered = openFileStore(fixture.directory, key, options);
  try { expect(recovered.store.read().version).toBe(5); }
  finally { recovered.close(); }
});

it("已登记部署不能改指新地址，旧 sub 的兼容窗口不会随重启延长", async () => {
  const fixture = await legacyFixture();
  const opened = openFileStore(fixture.directory, key, {
    ...storeOptions, legacyGatewayUrl: deployment.url, now: () => fixture.now,
  });
  opened.close();
  expect(() => openFileStore(fixture.directory, key, {
    ...storeOptions, deployment: { ...deployment, url: "https://changed.example.invalid" },
  })).toThrow("部署 ID");
  const next = openFileStore(fixture.directory, key, { ...storeOptions, now: () => fixture.now + 3_600_001 });
  try {
    expect(next.store.read().sessions[fixture.sid].legacyAccessUntil).toBe(fixture.now + 3_600_000);
    const sessions = createSessions({
      ...storeOptions, store: next.store, signingKey: key, issuer,
      now: () => fixture.now + 3_600_001,
    });
    await expect(sessions.authenticate(fixture.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const beyondCompatibility = await new SignJWT({ sid: fixture.sid, region: "cn" })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(issuer).setAudience("olume-desktop").setSubject("cn:1")
      .setExpirationTime(Math.floor(fixture.now / 1000) + 7200).sign(key);
    await expect(sessions.authenticate(beyondCompatibility)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    expect((await sessions.refresh(fixture.refreshToken, "device")).membership).toEqual(membership);
  } finally { next.close(); }
});

it("即使误用同一存储，另一区域或签发域名也不能刷新或使用推理凭据", async () => {
  const store = createStateStore();
  const options = {
    store,
    signingKey: key,
    issuer: "https://account.example.invalid",
    region: "cn" as const,
        deployment,
  };
  const sessions = createSessions(options);
  const tokens = await sessions.issue(
    await sessions.register(account),
    "device",
  );
  const inferenceToken = Object.values(store.read().sessions)[0].inferenceToken;
  for (const changes of [
    { region: "global" as const },
    { issuer: "https://other.example.invalid" },
  ]) {
    const foreign = createSessions({ ...options, ...changes });
    await expect(
      foreign.refresh(tokens.refreshToken, "device"),
    ).rejects.toMatchObject({ code: "INVALID_REFRESH_TOKEN" });
    expect(() => foreign.inference(inferenceToken)).toThrow();
  }
  expect(
    sessions.gateway((await sessions.authenticate(tokens.accessToken)).session.id).id,
  ).toBe(1);
});

it("同号网关用户与同名用户不合并，OLUME subject 独立稳定", async () => {
  const store = createStateStore();
  const options = {
    store, signingKey: key, issuer: "https://account.example.invalid",
    region: "cn" as const, deployment,
  };
  const first = createSessions(options);
  const subject = await first.register(account);
  expect(subject).toMatch(/^[0-9a-f-]{36}$/);
  expect(await first.register({ ...account, username: "renamed" })).toBe(subject);
  expect(await first.register({ ...account, id: 2 })).not.toBe(subject);
  const other = createSessions({
    ...options, deployment: { id: "gateway-two", url: "https://other.example.invalid" },
  });
  expect(await other.register(account)).not.toBe(subject);
});

it("离线配置检查、加密备份与恢复保留身份资料，且不复活已退出会话", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-operations-"));
  folders.push(directory);
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: issuer, OLUME_GATEWAY_URL: deployment.url,
    OLUME_GATEWAY_DEPLOYMENT_ID: deployment.id,
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: key.toString("hex"),
    OLUME_ACCOUNT_REGION: "cn", OLUME_ACCOUNT_DATA_DIR: directory,
  };
  expect(runOperation(["check"], env)).toMatchObject({ status: "ok", mode: "single-instance" });
  expect(existsSync(path.join(directory, "state.enc"))).toBe(false);
  const opened = openFileStore(directory, key, storeOptions);
  const sessions = createSessions({ ...storeOptions, store: opened.store, signingKey: key, issuer });
  const pair = await sessions.issue(await sessions.register(account), "device");
  const { session } = await sessions.authenticate(pair.accessToken);
  await sessions.updateProfile(session.id, { displayName: "独立名称" });
  const expected = opened.store.read();
  const backup = path.join(directory, "offline-backup.enc");
  const loginFlowFile = path.join(directory, LOGIN_FLOW_DIRECTORY, LOGIN_FLOW_FILE);
  const codeHash = digest("synthetic authorization code");
  opened.store.openLoginFlow!(issuer).issueCode(codeHash, {
    accountId: session.accountId, deviceId: "device", expiresAt: Date.now() + 60_000, challenge: digest("verifier"),
  });
  expect(() => runOperation(["backup", backup], env)).toThrow();
  expect(() => runOperation(["restore", backup], env)).toThrow();
  expect(existsSync(loginFlowFile)).toBe(true);
  opened.close();
  expect(runOperation(["backup", backup], env)).toMatchObject({ status: "ok", encrypted: true });
  expect(readFileSync(backup).toString()).not.toContain("PRIVATE_");
  expect(() => runOperation(["backup", backup], env)).toThrow();
  const original = readFileSync(path.join(directory, "state.enc"));
  expect(() => runOperation(["restore", backup], { ...env, OLUME_ACCOUNT_STORAGE_KEY: "33".repeat(32) })).toThrow();
  expect(readFileSync(path.join(directory, "state.enc"))).toEqual(original);
  vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("恢复写盘失败"); });
  expect(() => runOperation(["restore", backup], env)).toThrow("恢复写盘失败");
  expect(readFileSync(path.join(directory, "state.enc"))).toEqual(original);
  expect(runOperation(["restore", backup], env)).toMatchObject({ sessionsRevoked: true, rollbackCreated: true });
  expect(existsSync(loginFlowFile)).toBe(false);
  const recovered = openFileStore(directory, key, storeOptions);
  try {
    expect(recovered.store.read().accounts).toEqual(expected.accounts);
    expect(recovered.store.read().bindings).toEqual(expected.bindings);
    expect(recovered.store.read().sessions).toEqual({});
    const restored = createSessions({ ...storeOptions, store: recovered.store, signingKey: key, issuer });
    await expect(restored.authenticate(pair.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const newPair = await restored.issue(await restored.register(account), "device");
    expect(newPair.membership.id).toBe(pair.membership.id);
    expect(newPair.membership.displayName).toBe("独立名称");
  } finally { recovered.close(); }
  expect(fs.readdirSync(directory).some((file) => file.startsWith("state.pre-restore-"))).toBe(true);
});


// V2 迁移缺少历史凭据来源：只能冻结当前事实，不能声称恢复曾换绑前的身份。
// 生产 openFileStore；既有 V1 测试未覆盖 V2；临时密文/坏备份/rename 失败；db tier。
it("V2 冻结现存映射且保留 owner，备份或提交失败不修改原密文", async () => {
  const store = createStateStore();
  const sessions = createSessions({ ...storeOptions, store, signingKey: key, issuer });
  const pair = await sessions.issue(await sessions.register(account), "device");
  const { session } = await sessions.authenticate(pair.accessToken);
  await sessions.rebind(session.id, session.bindingId, { ...account, id: 2 });
  const current = store.read();
  const v2: LegacyServiceStateV2 = {
    ...current, version: 2,
    accounts: Object.fromEntries(Object.entries(current.accounts).map(([id, record]) => {
      const { loginIdentities: _identities, ...legacy } = record;
      return [id, legacy];
    })),
    sessions: { [session.id]: { ...current.sessions[session.id], bindingId: current.sessions[session.id].bindingId! } },
  };
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-v2-identity-"));
  folders.push(directory);
  const file = path.join(directory, "state.enc");
  const backup = path.join(directory, "state.v2-backup.enc");
  const original = sealState(v2, key);
  writeFileSync(file, original, { mode: 0o600 });
  writeFileSync(backup, "SYNTHETIC_CONFLICT", { mode: 0o600 });
  expect(() => openFileStore(directory, key, storeOptions)).toThrow();
  expect(readFileSync(file)).toEqual(original);
  expect(existsSync(path.join(directory, "service.lock"))).toBe(false);
  rmSync(backup);
  vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("合成 V2 迁移写盘失败"); });
  expect(() => openFileStore(directory, key, storeOptions)).toThrow("迁移写盘失败");
  expect(readFileSync(file)).toEqual(original);
  expect(readFileSync(backup)).toEqual(original);
  const opened = openFileStore(directory, key, storeOptions);
  try {
    const record = opened.store.read().accounts[session.accountId];
    expect(record.membership).toEqual(pair.membership);
    expect(record.loginIdentities).toEqual([{ deploymentId: deployment.id, gatewayUserId: 2 }]);
    const restored = createSessions({ ...storeOptions, store: opened.store, signingKey: key, issuer });
    expect((await restored.authenticate(pair.accessToken)).session.accountId).toBe(session.accountId);
  } finally { opened.close(); }
});

// 串行事务并发入口 register/rebind：认证依据不能随模型写入时序漂移；unit。
it("并发换绑与原身份登录不分裂 owner，重复换绑不能转移认证锚点", async () => {
  const store = createStateStore();
  const sessions = createSessions({ ...storeOptions, store, signingKey: key, issuer });
  const subject = await sessions.register(account);
  const pair = await sessions.issue(subject, "device");
  const { session } = await sessions.authenticate(pair.accessToken);
  const results = await Promise.allSettled([
    sessions.rebind(session.id, session.bindingId, { ...account, id: 2 }),
    sessions.register(account),
    sessions.rebind(session.id, session.bindingId, { ...account, id: 3 }),
  ]);
  expect(results[0].status).toBe("fulfilled");
  expect(results[1]).toEqual({ status: "fulfilled", value: subject });
  expect(results[2]).toMatchObject({ status: "rejected", reason: { code: "GATEWAY_BINDING_CHANGED" } });
  expect(store.read().accounts[subject].loginIdentities).toEqual([{ deploymentId: deployment.id, gatewayUserId: 1 }]);
  await expect(sessions.register({ ...account, id: 2 })).rejects.toMatchObject({ code: "LOGIN_IDENTITY_NOT_ENROLLED" });
  expect((await sessions.issue(subject, "another", 1)).membership).toEqual(pair.membership);
  expect(Object.keys(store.read().accounts)).toHaveLength(1);
});


// 真实密码 KDF + 生产加密文件/恢复：已有测试没有持久认证器；db，合成文件均位于 mkdtemp。
it("独立密码在 V3 升级、加密重启和备份恢复后仍归属原 owner，不复活旧会话", async () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-password-restore-"));
  folders.push(directory);
  const memory = createStateStore();
  const sessions = createSessions({ ...storeOptions, store: memory, signingKey: key, issuer });
  const subject = await sessions.register(account);
  const first = await sessions.issue(subject, "old-device");
  const v3 = { ...memory.read(), version: 3 as const };
  const bytes = sealState(v3, key);
  writeFileSync(path.join(directory, "state.enc"), bytes, { mode: 0o600 });
  const opened = openFileStore(directory, key, storeOptions);
  expect(readFileSync(path.join(directory, "state.v3-backup.enc"))).toEqual(bytes);
  const current = createSessions({ ...storeOptions, store: opened.store, signingKey: key, issuer });
  const password = "SYNTHETIC Unicode 密码 with spaces";
  const credential = await createPasswordCredential("persisted.owner", password, Date.now());
  expect(await current.enrollPassword(account, credential, Date.now() + 60_000)).toBe(subject);
  const proof = await current.passwordLogin("PERSISTED.OWNER", password);
  const pair = await current.issue(proof.accountId, "new-device", undefined, proof.credentialRevision);
  expect(pair.membership).toEqual(first.membership);
  await expect(current.authenticate(first.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
  expect(legacyStateSchemaV3.safeParse(opened.store.read()).success).toBe(false);
  expect(readFileSync(path.join(directory, "state.enc")).toString()).not.toContain(password);
  opened.close();
  const env = {
    OLUME_ACCOUNT_PUBLIC_URL: issuer, OLUME_GATEWAY_URL: deployment.url,
    OLUME_GATEWAY_DEPLOYMENT_ID: deployment.id,
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32), OLUME_ACCOUNT_STORAGE_KEY: key.toString("hex"),
    OLUME_ACCOUNT_REGION: "cn", OLUME_ACCOUNT_DATA_DIR: directory,
  };
  const backup = path.join(directory, "password-backup.enc");
  runOperation(["backup", backup], env);
  runOperation(["restore", backup], env);
  const recovered = openFileStore(directory, key, storeOptions);
  try {
    const restored = createSessions({ ...storeOptions, store: recovered.store, signingKey: key, issuer });
    expect(recovered.store.read().sessions).toEqual({});
    const login = await restored.passwordLogin("persisted.owner", password);
    expect(login).toEqual(proof);
    expect((await restored.issue(login.accountId, "restored", undefined, login.credentialRevision)).membership).toEqual(first.membership);
    await expect(restored.authenticate(pair.accessToken)).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    const foreign = createSessions({ ...storeOptions, region: "global", store: recovered.store, signingKey: key, issuer });
    await expect(foreign.passwordLogin("persisted.owner", password)).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
  } finally { recovered.close(); }
});

it("凭据持久化失败保留旧会话，并发绑定仅一次成功且不合并同名 owner", async () => {
  let fail = false;
  const store = createStateStore(undefined, () => { if (fail) throw new Error("合成磁盘故障"); });
  const sessions = createSessions({ ...storeOptions, store, signingKey: key, issuer });
  const subject = await sessions.register(account);
  const pair = await sessions.issue(subject, "device");
  const otherSubject = await sessions.register({ ...account, id: 2 });
  const credential = await createPasswordCredential("same.login", "SYNTHETIC concurrent credential", Date.now());
  fail = true;
  await expect(sessions.enrollPassword(account, credential, Date.now() + 60_000)).rejects.toThrow("磁盘故障");
  expect(store.read().accounts[subject].passwordCredential).toBeUndefined();
  expect((await sessions.authenticate(pair.accessToken)).session.accountId).toBe(subject);
  fail = false;
  await expect(sessions.enrollPassword(account, credential, Date.now() - 1)).rejects.toMatchObject({ code: "AUTHORIZATION_EXPIRED" });
  await expect(sessions.enrollPassword(account, credential, Date.now() + 60_000, AbortSignal.abort())).rejects.toMatchObject({ code: "AUTHORIZATION_EXPIRED" });
  expect(store.read().accounts[subject].passwordCredential).toBeUndefined();
  const results = await Promise.allSettled([
    sessions.enrollPassword(account, credential, Date.now() + 60_000),
    sessions.enrollPassword(account, credential, Date.now() + 60_000),
    sessions.enrollPassword({ ...account, id: 2 }, credential, Date.now() + 60_000),
  ]);
  expect(results[0]).toEqual({ status: "fulfilled", value: subject });
  expect(results[1]).toMatchObject({ status: "rejected", reason: { code: "PASSWORD_ALREADY_ENROLLED" } });
  expect(results[2]).toMatchObject({ status: "rejected", reason: { code: "LOGIN_NAME_UNAVAILABLE" } });
  expect(store.read().accounts[otherSubject].passwordCredential).toBeUndefined();
  await expect(sessions.issue(subject, "forged", undefined, "old-revision")).rejects.toMatchObject({ code: "INVALID_GRANT" });
});
