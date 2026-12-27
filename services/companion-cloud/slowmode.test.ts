import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { mockAccountBridge } from "./authorizationTestHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import { act, group, sharedFixture, stored, written, type H } from "./sharedPlanTestHarness.ts";
import { validateState } from "./state.ts";

const enabled = { groupSingleSpeaker: true, groupTopicMode: true, groupSlowmode: true };
const content = [{ type: "text", text: "进度说明" }];
function actions(h: H, room: string) {
  const path = "/conversations/" + room;
  const snapshot = async () => (await h.call(path + "/snapshot")).data as unknown as {
    room: { revision: number }; messages: unknown[];
  };
  const update = async (settings: object, token = "one:a") => h.call(path, "PATCH", {
    operationId: randomUUID(), expectedRevision: (await snapshot()).room.revision, ...settings,
  }, undefined, token);
  const send = (fields: object = {}, token = "two:a") =>
    h.call(path + "/messages", "POST", { operationId: randomUUID(), content, ...fields }, undefined, token);
  return { path, snapshot, update, send };
}

test("默认群不声明慢速，普通发言不计时，未开放的修改和附带设置均不生效", async () => {
  const { h, room } = await guestFixture();
  const { send, update, snapshot } = actions(h, room);
  expect((await h.call("/me")).data).not.toHaveProperty("capabilities.groupSlowmode");
  const before = await snapshot();
  expect((await update({ slowmodeSeconds: 10, name: "拒绝变更" })).data.error.code).toBe("UNSUPPORTED_CAPABILITY");
  expect((await snapshot()).room).toEqual(before.room);
  for (let i = 0; i < 2; i++) expect((await send()).status).toBe(200);
  expect(JSON.stringify(await stored(h))).not.toContain("lastSlow");
});

test("只接受授权管理员与合法整数秒，更新校验版本，豁免角色不计时", async () => {
  const { h, room, guest } = await guestFixture(enabled);
  const { path, snapshot, update, send } = actions(h, room);
  const expectedRevision = (await snapshot()).room.revision;
  expect((await update({ slowmodeSeconds: 10 }, "two:a")).status).toBe(403);
  for (const invalid of ["10", null, false, -1, 0.1, 86401]) {
    expect((await update({ slowmodeSeconds: 31, topicPostSlowmodeSeconds: invalid })).status).toBe(400);
  }
  expect((await update({ slowmodeSeconds: 31, topicPostSlowmodeSeconds: 86400, expectedRevision })).data)
    .toMatchObject({ slowmode_seconds: 31, topic_post_slowmode_seconds: 86400, revision: expectedRevision + 1 });
  expect((await update({ slowmodeSeconds: 0, expectedRevision })).data.error.code).toBe("REVISION_CONFLICT");
  const role = (role: string) => h.call(path + "/members", "POST", {
    operationId: randomUUID(), action: "role", actorId: guest, role,
  });
  expect((await role("admin")).status).toBe(200);
  expect((await update({ slowmodeSeconds: 17 }, "two:a")).status).toBe(200);
  for (const token of ["one:a", "two:a", "one:a", "two:a"]) expect((await send({}, token)).status).toBe(200);
  expect((await role("member")).status).toBe(200);
  expect((await send()).status).toBe(200);
  expect((await send()).status).toBe(429);
  expect(JSON.stringify(await snapshot())).not.toContain("lastSlow");
  const state = await stored(h);
  validateState(state);
  group(state, room).members.find(m => m.actorId === guest)!.lastSlowMessageAt = -1;
  expect(() => validateState(state)).toThrow();
});

test("新话题与回复独立，普通发言与各话题回复共享，切换模式不重置冷却，显式关闭后清空", async () => {
  const { h, room } = await guestFixture(enabled);
  const { update, send } = actions(h, room);
  expect((await update({ chatMode: "topic", slowmodeSeconds: 17, topicPostSlowmodeSeconds: 61 })).status).toBe(200);
  const first = await send({ title: "发布" });
  const reply = { threadRootId: first.data.id };
  expect((await send(reply)).status).toBe(200);
  const other = await send({ title: "其他" }, "one:a");
  expect((await send({ threadRootId: other.data.id })).data.error)
    .toMatchObject({ code: "SLOWMODE_LIMITED", details: { scope: "message", retryAfterMs: 17000 } });
  expect((await send()).data.error).toMatchObject({ details: { scope: "topic_post", retryAfterMs: 61000 } });
  expect((await update({ chatMode: "standard" })).data).toMatchObject({ topic_post_slowmode_seconds: 61 });
  h.advance(16999);
  expect((await send()).data.error).toMatchObject({ details: { scope: "message", retryAfterMs: 1 } });
  h.advance(1);
  expect((await send()).status).toBe(200);
  expect((await update({ chatMode: "topic", slowmodeSeconds: 0 })).status).toBe(200);
  expect((await send(reply)).status).toBe(200);
  expect((await update({ slowmodeSeconds: 17 })).status).toBe(200);
  expect((await send(reply)).status).toBe(200);
  expect((await send()).data.error).toMatchObject({ details: { scope: "topic_post", retryAfterMs: 44000 } });
});

test("同账号双设备同时发言只入库一次，重放不延长，另一账号和另一群不受影响", async () => {
  const { h, room, bot } = await guestFixture({ ...enabled, ...mockAccountBridge().options });
  const { update, send, snapshot } = actions(h, room);
  expect((await update({ slowmodeSeconds: 13 })).status).toBe(200);
  const join = async (id: string, account: string) => {
    const invite = await h.call("/conversations/" + id + "/invite-links", "POST", { operationId: randomUUID() });
    const { token } = invite.data as unknown as { token: string };
    expect((await h.call("/invite-links/accept", "POST", { operationId: randomUUID(), token }, undefined, account)).status).toBe(200);
  };
  await join(room, "three:a");
  const before = (await snapshot()).messages.length;
  const requests = ["two:a", "two:b"].map(token => ({ token, fields: { operationId: randomUUID() } }));
  const both = await Promise.all(requests.map(({ fields, token }) => send(fields, token)));
  expect(both.map(r => r.status).sort()).toEqual([200, 429]);
  expect((await snapshot()).messages).toHaveLength(before + 1);
  const index = both.findIndex(r => r.status === 200);
  const winner = requests[index]!;
  const blocked = requests[1 - index]!;
  h.advance(7000);
  expect((await send(winner.fields, winner.token)).data.id).toEqual(both[index]!.data.id);
  expect((await send(blocked.fields, blocked.token)).data.error).toMatchObject({ details: { retryAfterMs: 6000 } });
  expect((await send({}, "three:a")).status).toBe(200);
  const other = await h.call("/conversations", "POST", {
    operationId: randomUUID(), kind: "group", name: "另一个群", participants: [bot],
  });
  await join(other.data.id, "two:a");
  const alternate = actions(h, other.data.id);
  expect((await alternate.update({ slowmodeSeconds: 13 })).status).toBe(200);
  expect((await alternate.send()).status).toBe(200);
  h.advance(6000);
  expect((await send(blocked.fields, blocked.token)).status).toBe(200);
});

test("计划卡不占用发言间隔，跨账号分工的补充说明走同一个发言计时", async () => {
  const f = await sharedFixture(enabled);
  const { h, room } = f;
  const { path, update } = actions(h, room);
  expect((await update({ slowmodeSeconds: 7 })).status).toBe(200);
  const plan = await written(f);
  expect((await act(h, room, plan, "start")).status).toBe(200);
  const note = () => h.call(path + "/plans/" + plan.id + "/messages", "POST", {
    operationId: randomUUID(), content,
  }, undefined, "two:a");
  expect((await note()).status).toBe(429);
  h.advance(7000);
  expect((await note()).status).toBe(200);
});
