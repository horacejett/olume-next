import { randomBytes, randomUUID } from "node:crypto";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { createBotWorker, createScopedBotWorkerAuthorization, readBotWorkerConfiguration } from "./bot-worker.ts";
import { migrateBotStorage } from "./companion-cloud/storage-migration.ts";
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
  it("独立 BOT 使用真实授权桥，启用审核再退回兼容版本仍能撤回与批准", async () => {
    const f = await fixture();
    const guest = await f.sessions.issue(f.companionOwnerId, "phone");
    const directory = await mkdtemp(path.join(await realpath(tmpdir()), "olume-private-join-"));
    cleanup.push(() => rm(directory, { recursive: true, force: true }));
    const keyFile = path.join(directory, "bridge.key");
    await writeFile(keyFile, f.key, { mode: 0o600 });
    const env = {
      OLUME_BOT_REGION: "cn", OLUME_BOT_PUBLIC_URL: "https://fixture.olume.cn",
      OLUME_BOT_DATA_DIR: path.join(directory, "data"), OLUME_BOT_AUTH_BRIDGE_KEY_FILE: keyFile,
    };
    await mkdir(env.OLUME_BOT_DATA_DIR, { mode: 0o700 });
    let port = 0;
    const start = async (config: NodeJS.ProcessEnv, mode?: "existing" | "enabled", chat?: "compatible" | "enabled") => {
      const { bridgeKey, ...options } = readBotWorkerConfiguration(config, mode, chat);
      const client = createBotAuthClient({ key: bridgeKey, port: f.port });
      const authorization = createScopedBotWorkerAuthorization(client, botOwnerKey);
      const worker = await createBotWorker({ ...options, authorization, port });
      cleanup.push(worker.close);
      const address = worker.server.address();
      if (!address || typeof address === "string") throw new Error("隔离服务未启动");
      // 首次仅分配临时端口。其余各轮均以同一非零端口运行正式分支。
      port = address.port;
      const call = (token: string) => async (route: string, body?: object, method = body ? "POST" : "GET", status = 200) => {
        const response = await fetch(`http://127.0.0.1:${address.port}/v1${route}`, {
          method, headers: { Connection: "close", Authorization: "Bearer " + token, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        expect(response.status, route).toBe(status);
        return response.json();
      };
      return { close: worker.close, owner: call(f.tokens.accessToken), guest: call(guest.accessToken) };
    };
    const legacy = await start(env);
    const group = (name: string) => ({ operationId: randomUUID(), kind: "group", name, participants: [] });
    const create = async (name: string) => {
      const room = "/conversations/" + (await legacy.owner("/conversations", group(name))).id;
      const { token } = await legacy.owner(room + "/invite-links", { operationId: randomUUID() });
      return { room, token };
    };
    const ordinary = await create("普通群");
    const protectedRoom = await create("审核群");
    const { room, token } = protectedRoom;
    await legacy.close();
    migrateBotStorage("import", env.OLUME_BOT_DATA_DIR);
    const sqlite = { ...env, OLUME_BOT_STORAGE: "sqlite" };
    const rule = { joinVerification: "approval_required", expectedRevision: 1, operationId: randomUUID() };
    const first = await start(sqlite);
    const readOnly = { groupJoinControl: 1, groupJoinControlReadOnly: 1 };
    expect((await first.owner("/me")).capabilities).toMatchObject(readOnly);
    expect(await first.owner(room, rule, "PATCH", 409)).toMatchObject({ error: { code: "JOIN_POLICY_READ_ONLY" } });
    await first.close();

    const enabled = await start(sqlite, "enabled", "enabled");
    const features = (await enabled.owner("/me")).capabilities;
    const groupFlags = ["independentReplies", "groupMentionAudiences", "groupMemberMentionAll",
      "groupBotReplyInThread", "groupSlowmode", "groupTopicMode", "groupTopicLock"];
    for (const feature of groupFlags) expect(features[feature]).toBe(1);
    expect(features.groupJoinControl).toBe(1);
    expect(features.groupJoinControlReadOnly).toBeUndefined();
    await enabled.owner(room, rule, "PATCH");
    const apply = () => ({ operationId: randomUUID(), token, note: "申请协作" });
    const submitted = await enabled.guest("/invite-links/request", apply());
    await enabled.close();

    const paused = await start(sqlite, "existing");
    const compatible = (await paused.guest("/me")).capabilities;
    for (const feature of groupFlags) expect(compatible).not.toHaveProperty(feature);
    expect((await paused.guest("/me")).capabilities).toMatchObject(readOnly);
    await paused.owner("/conversations", { ...group("新审核群"), joinVerification: "approval_required" }, "POST", 409);
    await paused.owner(ordinary.room, rule, "PATCH", 409);
    await paused.owner(room, { operationId: randomUUID(), expectedRevision: 2, joinVerification: "open" }, "PATCH", 409);
    await paused.owner("/conversations", group("新普通群"));
    await paused.guest("/invite-links/accept", { token: ordinary.token, operationId: randomUUID() });
    const bypass = await paused.guest("/invite-links/accept", { token, operationId: randomUUID() }, "POST", 409);
    expect(bypass).toMatchObject({ error: { code: "JOIN_APPROVAL_REQUIRED" } });
    expect(await paused.guest("/invite-links/preview", { token })).toMatchObject({
      requiresApproval: true, pendingRequest: { id: submitted.requestId },
    });
    const requests = room + "/join-requests";
    expect(await paused.owner(requests)).toMatchObject({ requests: [{ id: submitted.requestId }] });
    await paused.guest(requests + "/mine", { operationId: randomUUID() }, "DELETE");
    expect(await paused.owner(requests)).toMatchObject({ requests: [] });
    const next = await paused.guest("/invite-links/request", apply());
    expect(next.requestId).not.toBe(submitted.requestId);
    await paused.close();

    const fallback = await start(sqlite);
    const approve = { operationId: randomUUID(), decision: "approve" };
    await fallback.owner(requests + "/" + submitted.requestId + "/decide", approve, "POST", 409);
    const route = requests + "/" + next.requestId + "/decide";
    expect(await fallback.owner(route, approve)).toMatchObject({ status: "approved" });
    expect(await fallback.guest("/invite-links/preview", { token })).toMatchObject({ joined: true, pendingRequest: null });
    await fallback.close();

    const resumed = await start(sqlite, "enabled");
    expect(await resumed.owner(route, approve)).toMatchObject({ status: "approved" });
    const history = await resumed.guest(room + "/snapshot");
    expect(history.room.join_verification).toBe("approval_required");
    expect(JSON.stringify(history).match(/member\.joined/g)).toHaveLength(1);
  }, 20_000);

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
