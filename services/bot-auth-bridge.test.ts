import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCloudAuthenticate } from "../apps/account-service/src/cloud-authenticate.ts";
import { createSessions } from "../apps/account-service/src/sessions.ts";
import { createStateStore } from "../apps/account-service/src/store.ts";
import { BOT_AUTH_MAX_OWNER_KEYS, createBotAuthClient, startBotAuthBridge, type BotAuthBridgeOptions } from "./bot-auth-bridge.ts";
import { botOwnerKey } from "./bot-owner-key.ts";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}

async function fixture(options: Partial<BotAuthBridgeOptions> = {}) {
  const store = createStateStore();
  const issuer = "https://accounts.test.invalid";
  const region = "cn" as const;
  const sessions = createSessions({ store, issuer, region, signingKey: randomBytes(32),
    deployment: { id: "synthetic", url: "https://models.test.invalid" } });
  const register = (id: number, displayName: string) => sessions.register({ id, username: "fixture-" + id, displayName,
    cookie: "COOKIE_MUST_STAY_PRIVATE", apiKey: "MODEL_KEY_MUST_STAY_PRIVATE" });
  const ownerId = await register(7, "合成资料");
  const companionOwnerId = await register(8, "合成跨账户");
  const foreignId = await register(9, "不同区域");
  await store.transaction(state => { state.accounts[foreignId]!.region = "global"; });
  const tokens = await sessions.issue(ownerId, "phone");
  const key = randomBytes(32).toString("base64url");
  const canUseHomeDevice = vi.fn(async (principal, deviceId) => principal.ownerId === ownerId && deviceId === "desktop");
  const readAccountAuthorizations = vi.fn(sessions.readAccountAuthorizations);
  const host = await startBotAuthBridge({ key, authenticate: createCloudAuthenticate(sessions),
    readAccountProfile: sessions.readAccountProfile, readAccountAuthorizations, canUseHomeDevice, ...options, port: 0 });
  cleanup.push(host.close);
  const address = host.server.address();
  if (!address || typeof address === "string") throw new Error("Synthetic bridge did not bind");
  const client = createBotAuthClient({ key, port: address.port, timeoutMs: 2000 });
  const raw = (input: unknown, credential = key) => fetch(`http://127.0.0.1:${address.port}/internal/bot-auth`, {
    method: "POST", headers: { Authorization: `Bearer ${credential}`, "Content-Type": "application/json" },
    body: JSON.stringify(input), signal: AbortSignal.timeout(3000),
  });
  const keyOf = (accountId: string, zone: "cn" | "global" = region) => botOwnerKey({ ownerId: accountId, region: zone });
  return { host, client, port: address.port, key, raw, tokens, sessions, store, ownerId, companionOwnerId,
    contactKey: keyOf(companionOwnerId), ownKey: keyOf(ownerId), foreignKey: keyOf(foreignId, "global"),
    canUseHomeDevice, readAccountAuthorizations };
}

describe("BOT 进程账户授权桥", () => {
  it("只在 IPv4 回环用独立凭据给出健康与最小账户资料", async () => {
    const f = await fixture();
    expect(f.host.server.address()).toMatchObject({ address: "127.0.0.1" });
    await expect(f.client.check()).resolves.toBeUndefined();
    const unpaired = createBotAuthClient({ key: randomBytes(32).toString("base64url"), port: f.port });
    await expect(unpaired.check()).rejects.toMatchObject({ status: 503 });
    const p = await f.client.authenticate(f.tokens.accessToken);
    expect(p).toEqual({ ownerId: f.ownerId, region: "cn", deviceId: "phone",
      sessionId: expect.any(String), expiresAt: expect.any(Number) });
    await expect(f.client.readAccountProfile(p)).resolves.toEqual({ ownerId: f.ownerId, region: "cn",
      displayName: "合成资料", avatarUrl: null });
    await expect(f.client.canUseHomeDevice(p, "desktop")).resolves.toBe(true);
    await expect(f.client.canUseHomeDevice(p, "unknown")).resolves.toBe(false);
    await expect(f.client.readAccountProfile({ ...p })).rejects.toMatchObject({ status: 401 });
    expect(await (await f.raw({ kind: "identity", token: f.tokens.accessToken })).json()).toEqual({ principal: p });
    expect(await (await f.raw({ kind: "identity", token: f.tokens.accessToken, principal: p })).json())
      .toEqual({ error: { code: "BRIDGE_UNAUTHORIZED" } });
  });

  it("逐请求重验会话与批量跨账号代次，返回匿名键且区域一致", async () => {
    const f = await fixture();
    const token = f.tokens.accessToken;
    const keys = [f.ownKey, f.contactKey, f.foreignKey];
    const initial = await f.client.readAuthorizations(token, keys);
    expect(initial.authorizations).toEqual([
      { ownerKey: f.ownKey, access: { active: true, generation: expect.any(Number) } },
      { ownerKey: f.contactKey, access: { active: true, generation: expect.any(Number) } },
      { ownerKey: f.foreignKey, access: null },
    ]);
    expect(f.readAccountAuthorizations).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(initial)).not.toContain(f.companionOwnerId);
    const generation = initial.authorizations[1]!.access!.generation + 1;
    await f.store.transaction(state => {
      const account = state.accounts[f.companionOwnerId]!;
      account.status = "disabled";
      account.statusChangedAt = generation;
    });
    expect((await f.client.readAuthorizations(token, keys)).authorizations[1])
      .toEqual({ ownerKey: f.contactKey, access: { active: false, generation } });
    await f.store.transaction(state => {
      const account = state.accounts[f.companionOwnerId]!;
      account.status = "active";
      account.statusChangedAt = generation + 1;
    });
    expect((await f.client.readAuthorizations(token, keys)).authorizations[1])
      .toEqual({ ownerKey: f.contactKey, access: { active: true, generation: generation + 1 } });
    await f.sessions.revoke(initial.principal.sessionId);
    await expect(f.client.readAuthorizations(token, keys)).rejects.toMatchObject({ status: 401 });
    await expect(f.client.readAccountProfile(initial.principal)).rejects.toMatchObject({ status: 401 });
    expect(() => f.sessions.readAccountAuthorizations(initial.principal, keys)).toThrow("UNAUTHORIZED");
  });

  it("允许上限内的授权快照并拒绝重复身份、超量和自报区域", async () => {
    const f = await fixture();
    const ownerKeys = Array.from({ length: BOT_AUTH_MAX_OWNER_KEYS }, (_, i) => i.toString(16).padStart(64, "0"));
    ownerKeys[0] = f.ownKey;
    const input = { kind: "authorizations", token: f.tokens.accessToken, ownerKeys };
    const live = await f.client.readAuthorizations(input.token, ownerKeys);
    expect(live.authorizations).toHaveLength(BOT_AUTH_MAX_OWNER_KEYS);
    expect(live.authorizations[0]?.access?.active).toBe(true);
    expect(live.authorizations.at(-1)?.access).toBeNull();
    for (const bad of [{ ...input, ownerKeys: [f.ownKey, f.ownKey] },
      { ...input, ownerKeys: [...ownerKeys, f.contactKey] }, { ...input, region: "global" },
      { ...input, ownerKeys: [f.ownerId] }]) {
      expect((await f.raw(bad)).status).toBe(401);
    }
    expect(f.readAccountAuthorizations).toHaveBeenCalledTimes(1);
  });

  it("等待设备资格期间注销时丢弃迟到结果", async () => {
    const entered = deferred<void>();
    const release = deferred<boolean>();
    const f = await fixture({ canUseHomeDevice: async () => { entered.resolve(); return release.promise; } });
    const principal = await f.client.authenticate(f.tokens.accessToken);
    const reply = f.client.canUseHomeDevice(principal, "desktop");
    await entered.promise;
    await f.sessions.revoke(principal.sessionId);
    const rejected = expect(reply).rejects.toMatchObject({ status: 401 });
    release.resolve(true);
    await rejected;
  });

  it("失联、丢失的快照行和资格超时按不可用处理", async () => {
    const wrong = await fixture({ readAccountAuthorizations: () => [] });
    await expect(wrong.client.readAuthorizations(wrong.tokens.accessToken, [wrong.ownKey]))
      .rejects.toMatchObject({ status: 503 });
    const entered = deferred<void>();
    const release = deferred<boolean>();
    const f = await fixture({ maxConcurrent: 1, timeoutMs: 120,
      canUseHomeDevice: async () => { entered.resolve(); return release.promise; } });
    const p = await f.client.authenticate(f.tokens.accessToken);
    const eligible = f.client.canUseHomeDevice(p, "desktop");
    const rejected = expect(eligible).rejects.toMatchObject({ status: 503 });
    await entered.promise;
    await expect(f.client.check()).rejects.toMatchObject({ status: 503 });
    await rejected;
    await expect(f.client.check()).rejects.toMatchObject({ status: 503 });
    release.resolve(true);
    await f.host.close();
    await expect(f.client.authenticate(f.tokens.accessToken)).rejects.toMatchObject({ status: 503 });
  });
});
