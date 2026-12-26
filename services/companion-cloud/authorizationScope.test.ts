import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "vitest";
import { guestClaim, guestFinish, guestFixture, guestPost } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import type { Execution } from "./state.ts";
import { harness } from "./testHarness.ts";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";

test.each(["JSON", "SQLite"])("%s 群执行仅读取房间授权，账号停用后拒绝旧执行交付", async mode => {
  const bridge = mockAccountBridge();
  const { h, room, bot } = await guestFixture({ ...bridge.options, readAccountProfile: undefined });
  expect((await h.call("/me", "GET", undefined, undefined, "three:a")).status).toBe(200);
  let active = h;
  if (mode === "SQLite") {
    await h.close();
    const state = readLegacyCompanionState(path.join(h.root, "state.json"));
    const unrelated = state.owners[key("three")]!;
    for (let index = 0; index < 2049; index++) {
      const externalId = `unrelated-${index}`;
      state.owners[key(externalId)] = {
        human: { ...unrelated.human, id: randomUUID(), externalId },
        actors: [], rooms: [], preferences: {}, receipts: {}, seq: 0, changes: [],
      };
    }
    const sqlite = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
    try { sqlite.importState(state); }
    finally { sqlite.close(); }
    active = await harness(h.root, { ...bridge.options, openStorage: openSqliteModelStorage });
  }
  expect((await active.call(`/conversations/${room}/snapshot`, "GET", undefined, undefined, "two:a")).status).toBe(200);
  expect(bridge.calls.at(-1)).toEqual([key("two")]);
  expect((await guestPost(active, room, bot)).status).toBe(200);
  const roomKeys = [key("one"), key("two")].sort();
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  const probe = await active.call("/executions/availability", "POST", { botIds: [bot] });
  expect(probe.data).toEqual({ items: [{ botId: bot, enabled: true, pending: true }] });
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  const result = await guestClaim(active, bot);
  expect(result.status).toBe(200);
  expect(result.data.execution).toMatchObject({ bot_id: bot, status: "running" });
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  const execution = result.data.execution as Execution;
  expect((await guestFinish(active, execution, "heartbeat")).status).toBe(200);
  expect(bridge.calls.at(-1)).toEqual(roomKeys);
  bridge.disabled.add(key("two"));
  const delivery = await guestFinish(active, execution);
  expect(delivery.status).toBe(409);
  expect(delivery.data.error.code).toBe("STALE_EXECUTOR");
});

test("查询桥期间有新成员入群时，在实际写入前重新读取房间授权", async () => {
  const bridge = mockAccountBridge();
  const { h, room, bot } = await guestFixture(bridge.options);
  const invitation = await h.call(`/conversations/${room}/invite-links`, "POST", { operationId: randomUUID() });
  const { token } = invitation.data as unknown as { token: string };
  const start = bridge.calls.length;
  bridge.beforeNextReply(async () => {
    const result = await h.call("/invite-links/accept", "POST", { operationId: randomUUID(), token }, undefined, "three:a");
    expect(result.status).toBe(200);
  });
  const reply = await guestPost(h, room, bot, "one:a");
  expect(reply.status).toBe(200);
  const before = [key("one"), key("two")].sort();
  const after = [key("one"), key("two"), key("three")].sort();
  expect(bridge.calls.slice(start)).toEqual([before, after, after]);
});

test("补扫按当前主力的群成员请求授权，访客撤权后不再提示旧任务", async () => {
  const bridge = mockAccountBridge();
  const { h, bot, room } = await guestFixture(bridge.options);
  expect((await guestPost(h, room, bot)).status).toBe(200);
  const probe = (token: string) => h.call("/executions/availability", "POST", { botIds: [bot] }, undefined, token);
  expect((await probe("two:a")).data).toEqual({ items: [{ botId: bot, enabled: false, pending: false }] });
  expect(bridge.calls.at(-1)).toEqual([key("two")]);
  expect((await probe("one:a")).data).toEqual({ items: [{ botId: bot, enabled: true, pending: true }] });
  expect(bridge.calls.at(-1)).toEqual([key("one"), key("two")].sort());
  bridge.disabled.add(key("two"));
  expect((await probe("one:a")).data).toEqual({ items: [{ botId: bot, enabled: true, pending: false }] });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
});

test("写完标记后授权桥返回当前账户已停用，不能完成删除或读取补扫结果", async () => {
  const bridge = mockAccountBridge();
  const { h, bot } = await guestFixture(bridge.options);
  const marker = "companion.deleted.v2:" + bot;
  const request = { key: marker, operationId: marker, expectedRevision: 0, value: { actorId: bot, disposition: "keep_project" } };
  expect((await h.call("/preferences", "POST", request)).status).toBe(200);
  bridge.disabled.add(key("one"));
  const patch = { disabled: true, homeDeviceId: null, deleteDisposition: "keep_project" };
  expect((await h.call(`/actors/${bot}`, "PATCH", patch)).status).toBe(401);
  expect((await h.call("/executions/availability", "POST", { botIds: [bot] })).status).toBe(401);
  bridge.disabled.clear();
  expect((await h.call("/actors")).data).toContainEqual(expect.objectContaining({ id: bot, disabled: false }));
});

test("暂停签发时已领取的群任务可交付，访客或伙伴主人撤权仍阻止回执与续租", async () => {
  const bridge = mockAccountBridge();
  let paused = false;
  const { h, room, bot } = await guestFixture({ ...bridge.options, claimsPaused: () => paused });
  expect((await guestPost(h, room, bot)).status).toBe(200);
  const operation = randomUUID();
  paused = true;
  expect((await guestClaim(h, bot, operation)).data.execution).toBeNull();
  paused = false;
  const first = (await guestClaim(h, bot, operation)).data.execution as Execution;
  paused = true;
  expect((await guestFinish(h, first, "heartbeat")).status).toBe(200);
  const result = await guestFinish(h, first, "complete", {
    content: [{ type: "text", text: "在途结果" }],
  });
  expect(result.data).toMatchObject({ id: first.id, status: "succeeded" });
  paused = false;
  expect((await guestPost(h, room, bot)).status).toBe(200);
  const next = (await guestClaim(h, bot)).data.execution as Execution;
  paused = true;
  bridge.disabled.add(key("two"));
  expect((await guestFinish(h, next, "heartbeat")).status).toBe(409);
  expect((await guestFinish(h, next)).status).toBe(409);
  bridge.disabled.clear();
  bridge.disabled.add(key("one"));
  expect((await guestFinish(h, next, "heartbeat")).status).toBe(401);
  expect((await guestFinish(h, next)).status).toBe(401);
});
