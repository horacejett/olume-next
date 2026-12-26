import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { Execution, State } from "./state.ts";
import { createModel, type Context } from "./model.ts";
import { openJsonModelStorage, openSqliteModelStorage, type ModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import { readPlan, sharedFixture, written } from "./sharedPlanTestHarness.ts";
import { harness, setup } from "./testHarness.ts";
import { guestFixture, guestPost } from "./guestTestHarness.ts";
import { change, claim, externalBot } from "./externalCompanionTestHarness.ts";
import { ownerKey } from "./sharedGroups.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function directory() {
  const dir = mkdtempSync(path.join(tmpdir(), "olume-bot-model-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function principal(ownerId: string): CloudPrincipal {
  return { ownerId, region: "cn", deviceId: "synthetic", sessionId: "synthetic", expiresAt: Date.now() + 60_000 };
}

function model(dir: string, storage?: ModelStorage) {
  const api = createModel(dir, Date.now, undefined, true, undefined,
    () => ({ active: true, generation: 1 }), storage);
  cleanups.push(api.close);
  function call(principal: CloudPrincipal, route: string, body?: object, extra?: Omit<Context, "principal">) {
    return api.request({ principal, ...extra }, route, body ? "POST" : "GET", body, new URLSearchParams());
  }
  return { ...api, call };
}

function migrate(dir: string, initial: State) {
  const storage = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try { storage.importState(initial); }
  finally { storage.close(); }
}

/** 回归测试令热点函数中的 Object.values/entries(owners) 立即失败。 */
function requireIndexedReads(storage: ModelStorage): ModelStorage {
  function guard(state: State) {
    return new Proxy(state, {
      get(target, key) {
        if (key === "owners") return new Proxy(target.owners, {
          ownKeys() { throw new Error("未按索引读取 BOT 账号"); },
        });
        return Reflect.get(target, key);
      },
    });
  }
  return {
    ...storage,
    read: () => guard(storage.read()),
    transaction: write => storage.transaction((state, scope) => write(guard(state), scope)),
  };
}

test("SQLite 导入后按成员索引同步新加入者与房间事件，关停后保留读取和幂等", () => {
  const dir = directory();
  const inviter = principal("owner");
  const guest = principal("guest");
  const proof = { ownerId: inviter.ownerId, region: inviter.region, generation: 1 };
  const legacy = model(dir);
  const room = legacy.call(inviter, "/conversations", {
    operationId: "make-group", kind: "group", name: "测试群", participants: [],
  }) as { id: string };
  const roomRoute = "/conversations/" + room.id;
  const scope = "conversation:" + room.id;
  const { token } = legacy.call(inviter, roomRoute + "/invite-links", { operationId: "make-invitation" },
    { invitationAccountProof: proof }) as { token: string };
  const before = legacy.changes({ principal: inviter }, scope, "0");
  legacy.close();
  migrate(dir, readLegacyCompanionState(path.join(dir, "state.json")));
  expect(() => openJsonModelStorage(dir)).toThrow("SQLITE_MODEL_STORAGE_REQUIRED");

  const guestProfile = { ...guest, displayName: "访客", avatarUrl: null };
  let sqlite = model(dir, requireIndexedReads(openSqliteModelStorage(dir)));
  expect(() => openSqliteModelStorage(dir)).toThrow(/EEXIST/);
  expect(() => sqlite.call(guest, roomRoute)).toThrow("CONVERSATION_NOT_FOUND");
  expect(sqlite.invitationAccount({ principal: guest }, "/invite-links/accept", "POST", { token }))
    .toEqual({ ownerId: inviter.ownerId, region: "cn" });
  const body = { operationId: "accept-invitation", token };
  const expected = sqlite.call(guest, "/invite-links/accept", body,
    { invitationAccountProof: proof, inviteeProfile: guestProfile });
  expect(expected).toEqual({ groupId: room.id });
  expect(sqlite.call(guest, "/conversations")).toEqual([expect.objectContaining({ id: room.id })]);
  const events = sqlite.changes({ principal: inviter }, scope, before.cursor);
  expect(events.changes.map(change => change.type)).toEqual([
    "message.system.created", "membership.changed", "conversation.updated",
  ]);
  sqlite.close();

  sqlite = model(dir, requireIndexedReads(openSqliteModelStorage(dir)));
  expect(sqlite.call(guest, "/invite-links/accept", body,
    { invitationAccountProof: proof, inviteeProfile: guestProfile })).toEqual(expected);
  expect(sqlite.changes({ principal: inviter }, scope, before.cursor)).toEqual(events);
  expect(sqlite.call(guest, "/me")).toMatchObject({ actor: { name: guestProfile.displayName } });
  expect(() => sqlite.call(principal("outsider"), roomRoute)).toThrow("CONVERSATION_NOT_FOUND");
});

test("缺失或未导入的 SQLite 不会启动，也不会遗留写锁", () => {
  const dir = directory();
  expect(() => openSqliteModelStorage(dir)).toThrow("SQLITE_MODEL_STORAGE_REQUIRED");
  openCompanionSqliteStore(path.join(dir, "state.sqlite")).close();
  expect(() => openSqliteModelStorage(dir)).toThrow("SQLITE_MODEL_STORAGE_REQUIRED");
  migrate(dir, { version: 1, owners: {} });
  const storage = openSqliteModelStorage(dir);
  try { expect(Object.keys(storage.read().owners)).toEqual([]); }
  finally { storage.close(); }
});

test("外部 BOT 心跳只续期精确行，拒绝过期、旧会话、撤权和正在停止的执行", async () => {
  const { h, room } = await guestFixture();
  const bot = await externalBot(h);
  expect((await change(h, room, bot)).status).toBe(200);
  expect((await guestPost(h, room, bot, "one:a")).status).toBe(200);
  const claimed = await claim(h, bot);
  expect(claimed.status).toBe(200);
  const execution = claimed.data.execution as Execution;
  const route = `/conversations/${room}/executions/${execution.id}`;
  await h.close();

  const imported = readLegacyCompanionState(path.join(h.root, "state.json"));
  const caller = { ...principal("two"), deviceId: "a", sessionId: "two:a" };
  const host = { ...principal("one"), deviceId: "a", sessionId: "one:a" };
  const storedExecution = imported.owners[ownerKey(host)]!.rooms.find(value => value.id === room)!
    .executions.find(value => value.id === execution.id)!;
  let clock = storedExecution.leaseUntil - 40_000;
  let generation = 1;
  migrate(h.root, imported);
  const storage = openSqliteModelStorage(h.root);
  const api = createModel(h.root, () => clock, undefined, true, undefined,
    () => ({ active: true, generation }), {
      ...storage,
      read() { throw new Error("心跳读取了整份账号资料"); },
    });
  cleanups.push(api.close);
  const query = new URLSearchParams();
  const beat = (heartbeatCaller = caller, epoch = execution.epoch) => api.request(
    { principal: heartbeatCaller, actorId: bot }, route, "POST", {
      operationId: "renew-lease", action: "heartbeat", executorId: "external-worker", epoch,
    }, query,
  );
  expect(beat()).toEqual({ id: execution.id, status: "running", epoch: execution.epoch });
  expect(() => beat(caller, execution.epoch + 1)).toThrow("STALE_EXECUTOR");
  expect(() => beat({ ...caller, sessionId: "different" })).toThrow("STALE_EXECUTOR");
  generation++;
  expect(() => beat()).toThrow("STALE_EXECUTOR");
  generation--;
  clock += 61_000;
  expect(() => beat()).toThrow("STALE_EXECUTOR");
  clock -= 61_000;
  api.close();

  const db = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
  try {
    const renewed = db.snapshot();
    storedExecution.leaseUntil = clock + 60_000;
    storedExecution.updated_at = new Date(clock).toISOString();
    expect(renewed).toEqual(imported);
  } finally { db.close(); }

  const stopped = openSqliteModelStorage(h.root);
  const stoppedModel = createModel(h.root, () => clock, undefined, true, undefined,
    () => ({ active: true, generation }), stopped);
  cleanups.push(stoppedModel.close);
  stoppedModel.request({ principal: host }, route + "/control", "POST", {
    operationId: "stop-execution", action: "stop",
  }, query);
  expect(() => stoppedModel.request({ principal: caller, actorId: bot }, route, "POST", {
    operationId: "post-stop-heartbeat", action: "heartbeat", executorId: "external-worker", epoch: execution.epoch,
  }, query)).toThrow("STOP_REQUESTED");
});

test("SQLite 空闲订阅、身份刷新和空领取不载入整份账户，也不启动写事务", async () => {
  const h = await harness();
  const { room, bot, human } = await setup(h);
  await h.close();
  const state = readLegacyCompanionState(path.join(h.root, "state.json"));
  const user = { ...principal("one"), deviceId: "a" };
  const stored = state.owners[ownerKey(user)]!;
  migrate(h.root, state);
  const storage = openSqliteModelStorage(h.root);
  const api = model(h.root, {
    ...storage,
    read() { throw Error("轮询不应读取完整账户"); },
    transaction() { throw Error("空轮询不应写入"); },
  });
  const ctx = { principal: user };
  const head = String(stored.seq);
  expect(api.changes(ctx, "conversation:" + room, head)).toEqual({ cursor: head, changes: [] });
  expect(api.changes(ctx, "actor:" + human, head)).toEqual({ cursor: head, changes: [] });
  expect(api.call(user, "/me")).toMatchObject({ actor: stored.human });
  expect(api.call(user, "/actors")).toEqual([stored.human, ...stored.actors]);
  expect(api.refreshProfile(ctx, { ownerId: user.ownerId, region: user.region,
    displayName: stored.human.name, avatarUrl: stored.human.avatar })).toEqual({ actor: stored.human });
  const probe = "/executions/availability";
  const request = { botIds: ["unknown", bot] };
  expect(api.authorizationKeys(ctx, probe, "POST", request)).toEqual([ownerKey(user)]);
  expect(api.call(user, probe, request)).toEqual({ items: [
    { botId: "unknown", enabled: false, pending: false },
    { botId: bot, enabled: true, pending: false },
  ] });
  expect(api.call({ ...user, deviceId: "b" }, probe, { botIds: [bot] })).toEqual({
    items: [{ botId: bot, enabled: false, pending: false }],
  });
  expect(() => api.call(user, probe, request, { actorId: bot })).toThrow("PERMISSION_DENIED");
  const body = { operationId: "empty", executorId: "worker", directRoomVersion: 1 };
  expect(api.call(user, "/executions/claim", body, { actorId: bot })).toEqual({ execution: null });
  expect(() => api.call({ ...user, deviceId: "b" }, "/executions/claim", body, { actorId: bot })).toThrow("NOT_HOME");
  expect(() => api.call(user, "/executions/claim", { ...body, operationId: "" }, { actorId: bot })).toThrow("INVALID_INPUT");
  expect(() => api.changes({ principal: principal("outsider") }, "conversation:" + room, "0")).toThrow("PERMISSION_DENIED");
});

test("SQLite 增量只取所属范围，分页游标、历史缺口和越界沿用原合同", async () => {
  const { h, room, human } = await guestFixture();
  await h.close();
  const state = readLegacyCompanionState(path.join(h.root, "state.json"));
  const user = principal("one");
  const guest = principal("two");
  const stored = state.owners[ownerKey(user)]!;
  const scope = "conversation:" + room;
  stored.seq = 6000;
  stored.changes = [4000, 4001, 4500, 5800].map((seq, i) => ({
    seq: String(seq), scope: i % 2 ? scope : "actor:" + human, entityId: room, type: "membership.changed", data: {},
  }));
  migrate(h.root, state);
  const storage = openSqliteModelStorage(h.root);
  const api = model(h.root, { ...storage, read() { throw Error("增量不应读取完整账户"); } });
  const ctx = { principal: guest };
  const query = new URLSearchParams({ scope, after: "3999", limit: "1" });
  const page = () => api.request(ctx, "/changes", "GET", undefined, query);
  expect(page()).toEqual({ cursor: "4001", head: "6000", changes: [stored.changes[1]], hasMore: true });
  query.set("after", "4001");
  expect(page()).toEqual({ cursor: "6000", head: "6000", changes: [stored.changes[3]], hasMore: false });
  expect(api.changes(ctx, scope, "0").changes).toEqual([stored.changes[1], stored.changes[3]]);
  expect(() => api.changes(ctx, scope, "3998")).toThrow("RESET_REQUIRED");
  expect(() => api.changes(ctx, scope, "6001")).toThrow("INVALID_INPUT");
  query.set("after", "6001");
  expect(page).toThrow("CURSOR_AHEAD");
  expect(() => api.changes(ctx, "actor:" + human, "0")).toThrow("PERMISSION_DENIED");
});

function freshSqlite(dir: string) {
  migrate(dir, { version: 1, owners: {} });
  return openSqliteModelStorage(dir);
}

test("SQLite 跨账户的延期消息到期后仍能领取，退出群后不能继续订阅", async () => {
  const { h, room } = await guestFixture({ openStorage: freshSqlite });
  const bot = await externalBot(h);
  expect((await change(h, room, bot)).status).toBe(200);
  expect((await guestPost(h, room, bot, "one:a", { deferExecution: true })).status).toBe(200);
  expect((await claim(h, bot)).data.execution).toBeNull();
  const probe = () => h.call("/executions/availability", "POST", { botIds: [bot] }, undefined, "two:a");
  expect((await probe()).data).toMatchObject({ items: [{ enabled: true, pending: false }] });
  h.advance(120001);
  expect((await probe()).data).toMatchObject({ items: [{ enabled: true, pending: true }] });
  expect((await claim(h, bot)).data.execution).toMatchObject({ bot_id: bot, status: "running" });
  const scope = encodeURIComponent("conversation:" + room);
  const read = () => h.call("/changes?scope=" + scope, "GET", undefined, bot, "two:a");
  expect((await read()).status).toBe(200);
  expect((await change(h, room, bot, "remove", "one:a")).status).toBe(200);
  expect((await read()).status).toBe(403);
  expect((await probe()).data).toMatchObject({ items: [{ enabled: true, pending: false }] });
});

test("SQLite 领取时回收过期租约，重启后即使队列已空也要核对回执", async () => {
  const h = await harness(undefined, { openStorage: freshSqlite });
  const { bot, room } = await setup(h);
  expect((await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: "queued", content: [{ type: "text", text: "合成任务" }],
  })).status).toBe(200);
  const route = "/executions/claim";
  const body = { operationId: "first", executorId: "worker", directRoomVersion: 1 };
  const claimed = await h.call(route, "POST", body, bot);
  expect(claimed.data.execution.status).toBe("running");
  const probe = () => h.call("/executions/availability", "POST", { botIds: [bot] });
  expect((await probe()).data).toMatchObject({ items: [{ enabled: true, pending: false }] });
  h.advance(61000);
  expect((await probe()).data).toMatchObject({ items: [{ enabled: true, pending: true }] });
  const expired = await h.call(route, "POST", { ...body, operationId: "expired" }, bot);
  expect(expired.data.execution).toBeNull();
  await h.close();
  const db = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
  try {
    expect(db.readOwner(ownerKey(principal("one")))!.rooms[0]!.executions[0]).toMatchObject({
      status: "failed", failure_code: "RUNTIME_TIMEOUT",
    });
  } finally { db.close(); }
  const again = await harness(h.root, { openStorage: openSqliteModelStorage });
  expect(await again.call(route, "POST", body, bot)).toEqual(claimed);
  const conflict = await again.call(route, "POST", { ...body, executorId: "different" }, bot);
  expect(conflict.data.error.code).toBe("OPERATION_CONFLICT");
});

test("SQLite 尚未启动的计划在创建者撤权后，空领取仍会停止计划", async () => {
  let generation = 1;
  const f = await sharedFixture({
    openStorage: freshSqlite,
    readAccountAuthorization: ref => ({ active: true, generation: ref.ownerId === "two" ? generation : 1 }),
  });
  const plan = await written(f, "two:a", [f.bot]);
  expect(plan.status).toBe("proposed");
  generation++;
  expect((await claim(f.h, f.bot, "one:a")).data.execution).toBeNull();
  expect((await readPlan(f.h, f.room, plan.id, "one:a")).status).toBe("stopped");
});
