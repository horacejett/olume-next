import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { LegacyServiceStateV4 } from "../contracts.ts";
import { createStateStore, openFileStore, sealState, unsealState } from "../store.ts";
import { createSessions } from "../sessions.ts";
import { createPasswordCredential } from "../passwords.ts";
import { legacyStateSchemaV4, legacyStateSchemaV5, stateSchema } from "../state-schema.ts";
import { runOperation } from "../operations.ts";
import { runAccountLifecycleOperation } from "../account-lifecycle.ts";
import { Readable } from "node:stream";

vi.mock("node:fs", async (original) => {
  const actual = await original<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});
const cleanups: Array<() => void> = [];
afterEach(() => { vi.restoreAllMocks(); for (const close of cleanups.splice(0).reverse()) close(); });

async function fixture() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "olume-v5-"));
  cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }));
  const key = Buffer.alloc(32, 21);
  const deployment = { id: "synthetic", url: "https://gateway.test.invalid" };
  const options = { region: "cn" as const, deployment, now: () => 1234 };
  const issuer = "https://account.test.invalid";
  const store = createStateStore();
  const sessions = createSessions({ store, deployment, region: "cn", issuer, signingKey: key });
  const accountId = await sessions.register({ id: 1, username: "first", displayName: "合成用户", cookie: "SYNTHETIC_COOKIE", apiKey: "SYNTHETIC_KEY" });
  const password = "SYNTHETIC password preserved 2026";
  await sessions.enrollPassword({ id: 1, displayName: "合成用户" }, await createPasswordCredential("first", password, Date.now()), Date.now() + 60_000);
  const tokens = await sessions.issue(accountId, "phone");
  const current = store.read();
  const v4: LegacyServiceStateV4 = { ...current, version: 4, accounts: Object.fromEntries(Object.entries(current.accounts).map(([id, account]) => {
    const { status: _status, statusChangedAt: _changed, ...legacy } = account;
    return [id, legacy];
  })) };
  const bytes = sealState(v4, key);
  const file = path.join(directory, "state.enc");
  fs.writeFileSync(file, bytes, { mode: 0o600 });
  const env = { OLUME_ACCOUNT_REGION: "cn", OLUME_GATEWAY_URL: deployment.url, OLUME_GATEWAY_DEPLOYMENT_ID: deployment.id,
    OLUME_ACCOUNT_PUBLIC_URL: issuer, OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: key.toString("hex"), OLUME_ACCOUNT_DATA_DIR: directory };
  const configFile = path.join(directory, "account.env");
  fs.writeFileSync(configFile, Object.entries(env).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join("\n"), { mode: 0o600 });
  const open = () => {
    const disk = openFileStore(directory, key, options);
    cleanups.push(disk.close);
    return disk;
  };
  return { directory, key, options, issuer, accountId, password, tokens, v4, bytes, file, env, configFile, open };
}

describe("V6 安全语义迁移与备份边界", () => {
  it("V4 明确迁移 active 并保留 UUID、密码、绑定与会话，原密文只备份一次", async () => {
    const f = await fixture();
    expect(runOperation(["check"], f.env)).toMatchObject({ schemaVersion: 4, migrationRequired: true });
    await expect(runAccountLifecycleOperation(["account-disable", f.configFile], Readable.from([JSON.stringify({ accountId: f.accountId })])))
      .rejects.toMatchObject({ code: "ACCOUNT_OPERATION_REQUIRES_INITIALIZED_STATE" });
    expect(fs.readFileSync(f.file)).toEqual(f.bytes);
    const disk = f.open();
    const state = disk.store.read();
    expect(state.version).toBe(6);
    expect(state.accounts[f.accountId]).toEqual({ ...f.v4.accounts[f.accountId], status: "active", statusChangedAt: 1234 });
    expect(state.bindings).toEqual(f.v4.bindings);
    expect(state.sessions).toEqual(f.v4.sessions);
    expect(fs.readFileSync(path.join(f.directory, "state.v4-backup.enc"))).toEqual(f.bytes);
    const sessions = createSessions({ ...f.options, now: Date.now, store: disk.store, issuer: f.issuer, signingKey: f.key });
    expect((await sessions.passwordLogin("first", f.password)).accountId).toBe(f.accountId);
    await expect(sessions.refresh(f.tokens.refreshToken, "phone")).resolves.toHaveProperty("accessToken");
    expect(legacyStateSchemaV4.safeParse(state).success).toBe(false);
    expect(legacyStateSchemaV5.safeParse(state).success).toBe(false);
    disk.close();
    const before = fs.readFileSync(f.file);
    const reopened = f.open();
    expect(reopened.store.read().accounts[f.accountId].statusChangedAt).toBe(1234);
    expect(fs.readFileSync(f.file)).toEqual(before);
    expect(fs.readFileSync(path.join(f.directory, "state.v4-backup.enc"))).toEqual(f.bytes);
  });

  it("V6 状态字段缺失、未知状态或非法时间不能被默认 active 或静默剥离", async () => {
    const f = await fixture();
    const disk = f.open();
    const state = disk.store.read();
    const original = state.accounts[f.accountId];
    for (const status of [undefined, "unknown", null])
      expect(stateSchema.safeParse({ ...state, accounts: { [f.accountId]: { ...original, status } } }).success).toBe(false);
    for (const statusChangedAt of [undefined, -1, 0.5, Infinity, NaN])
      expect(stateSchema.safeParse({ ...state, accounts: { [f.accountId]: { ...original, statusChangedAt } } }).success).toBe(false);
  });

  it("迁移 rename 失败或备份冲突不覆盖 V4；同字节备份允许安全重试", async () => {
    const f = await fixture();
    const backup = path.join(f.directory, "state.v4-backup.enc");
    fs.writeFileSync(backup, "SYNTHETIC_CONFLICT");
    expect(() => f.open()).toThrow();
    expect(fs.readFileSync(f.file)).toEqual(f.bytes);
    fs.rmSync(backup);
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("合成迁移失败"); });
    expect(() => f.open()).toThrow("合成迁移失败");
    expect(fs.readFileSync(f.file)).toEqual(f.bytes);
    expect(fs.readFileSync(backup)).toEqual(f.bytes);
    expect(fs.existsSync(path.join(f.directory, "service.lock"))).toBe(false);
    expect(f.open().store.read().version).toBe(6);
  });

  it("V4 快照不能覆盖已有停用，坏当前密文不能跳过检查；隔离恢复迁移并清空会话", async () => {
    const f = await fixture();
    const snapshot = path.join(f.directory, "v4-snapshot.enc");
    fs.writeFileSync(snapshot, f.bytes);
    const disk = f.open();
    await disk.store.transaction((state) => { state.accounts[f.accountId].status = "disabled"; });
    disk.close();
    const before = fs.readFileSync(f.file);
    expect(() => runOperation(["restore", snapshot], f.env)).toThrow("RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS");
    expect(fs.readFileSync(f.file)).toEqual(before);
    fs.writeFileSync(f.file, "SYNTHETIC_CORRUPT");
    expect(() => runOperation(["restore", snapshot], f.env)).toThrow();
    expect(fs.readFileSync(f.file, "utf8")).toBe("SYNTHETIC_CORRUPT");
    const isolated = path.join(f.directory, "isolated");
    expect(runOperation(["restore", snapshot], { ...f.env, OLUME_ACCOUNT_DATA_DIR: isolated })).toMatchObject({ sessionsRevoked: true });
    const restored = unsealState(fs.readFileSync(path.join(isolated, "state.enc")), f.key);
    expect(restored.version).toBe(6);
    if (restored.version !== 6) throw new Error("合成版本错误");
    expect(restored.accounts[f.accountId].status).toBe("active");
    expect(restored.accounts[f.accountId].passwordCredential).toEqual(f.v4.accounts[f.accountId].passwordCredential);
    expect(restored.sessions).toEqual({});
  });
});
