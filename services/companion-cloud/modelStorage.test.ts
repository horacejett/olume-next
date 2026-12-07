import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { CloudPrincipal } from "../cloud-contract.ts";
import type { Execution, State } from "./state.ts";
import { createModel, type Context } from "./model.ts";
import { openJsonModelStorage, openSqliteModelStorage, type ModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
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
