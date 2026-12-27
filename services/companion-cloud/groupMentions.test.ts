import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { grant, guestClaim, guestFixture } from "./guestTestHarness.ts";
import { group, stored, type H } from "./sharedPlanTestHarness.ts";
import { validateState } from "./state.ts";
import { harness, setup } from "./testHarness.ts";

const enabled = { groupSingleSpeaker: true, groupMentionAudiences: true };

function api(h: H, id: string) {
  const room = "/conversations/" + id;
  const snapshot = async () => (await h.call(room + "/snapshot")).data as unknown as {
    room: { revision: number }; messages: unknown[];
  };
  const update = async (fields: object, token = "one:a") =>
    h.call(room, "PATCH", { operationId: randomUUID(), expectedRevision: (await snapshot()).room.revision, ...fields }, undefined, token);
  const post = (audience: unknown, fields: object = {}, token = "two:a") =>
    h.call(room + "/messages", "POST", {
      operationId: randomUUID(), content: [{ type: "text", text: "请查收" }], mentionAudience: audience, ...fields,
    }, undefined, token);
  return { room, snapshot, update, post };
}

test("只有群主可开放全体 BOT，管理员可允许全员提醒真人，普通成员点名单人始终可用", async () => {
  const { h, room, guest, human, bot } = await guestFixture(enabled);
  const a = api(h, room);
  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupMentionAudiences: 1, groupMemberMentionAll: 1 } });
  expect((await a.update({ allowMemberMentionAll: true }, "two:a")).status).toBe(403);
  expect((await a.post("humans")).data.error.code).toBe("ALL_HUMANS_MENTION_FORBIDDEN");
  expect((await a.post("bots", {}, "one:a")).data.error.code).toBe("ALL_BOTS_MENTION_DISABLED");
  expect((await a.post("other")).status).toBe(400);
  expect((await a.update({ allowMemberMentionAll: true, allowMentionAllBots: 1 })).status).toBe(400);
  expect((await a.post("humans")).data.error.code).toBe("ALL_HUMANS_MENTION_FORBIDDEN");
  expect((await a.post(undefined, { mentions: [human] })).status).toBe(200);
  const role = (role: string) => h.call(a.room + "/members", "POST", {
    operationId: randomUUID(), action: "role", actorId: guest, role,
  });
  expect((await role("admin")).status).toBe(200);
  expect((await a.post("humans")).data).toMatchObject({ mentions: [human], mentionAudience: "humans" });
  expect((await a.update({ allowMentionAllBots: true }, "two:a")).data.error.code).toBe("OWNER_REQUIRED");
  expect((await a.update({ allowMemberMentionAll: true }, "two:a")).data).toMatchObject({ allow_member_mention_all: true });
  expect((await role("member")).status).toBe(200);
  expect((await a.post("everyone")).data.error.code).toBe("ALL_BOTS_MENTION_DISABLED");
  expect((await a.update({ allowMentionAllBots: true })).data).toMatchObject({ allow_mention_all_bots: true });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
  const everyone = await a.post("everyone", { mentions: [human, human] });
  expect(everyone.data).toMatchObject({ mentionAudience: "everyone", mentions: [human, bot] });
  expect((await guestClaim(h, bot)).data.execution).toMatchObject({ source_message_id: everyone.data.id, access_mode: "chat" });
  const state = await stored(h);
  validateState(state);
  const record = group(state, room).messages.find(m => m.id === everyone.data.id)!;
  Object.assign(record, { mentionAudience: "bad" });
  expect(() => validateState(state)).toThrow();
});

test("仅一名真人时 @所有人不误触发 BOT，额外点名 BOT 仍可发起任务", async () => {
  const h = await harness(undefined, enabled);
  const { bot } = await setup(h);
  const id = (await h.call("/conversations", "POST", {
    operationId: randomUUID(), kind: "group", name: "单人群", participants: [bot],
  })).data.id;
  const a = api(h, id);
  expect((await a.post("humans", {}, "one:a")).data).toMatchObject({ mentionAudience: "humans", mentions: [] });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
  const targeted = await a.post("humans", { mentions: [bot] }, "one:a");
  expect((await guestClaim(h, bot)).data.execution).toMatchObject({ source_message_id: targeted.data.id });
});

test("群广播不替代访客权限，移除访问后不排队也不写半条消息", async () => {
  const { h, room, bot } = await guestFixture(enabled);
  const a = api(h, room);
  expect((await a.update({ allowMentionAllBots: true })).status).toBe(200);
  expect((await grant(h, room, bot, "none", 1)).status).toBe(200);
  const before = await a.snapshot();
  expect((await a.post("bots")).data.error.code).toBe("GUEST_ACCESS_DENIED");
  expect((await a.post("bots", { mentions: [bot] })).data.error.code).toBe("GUEST_ACCESS_DENIED");
  expect((await a.snapshot()).messages).toEqual(before.messages);
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
});

test("旧端逐个点名保持原有行为，兼容期仅处理已开放设置与在途重放", async () => {
  const { h, room, bot } = await guestFixture({ groupSingleSpeaker: true });
  const before = api(h, room);
  expect((await h.call("/me")).data).not.toHaveProperty("capabilities.groupMentionAudiences");
  expect((await before.update({ allowMentionAllBots: true })).status).toBe(501);
  expect((await before.post("bots")).status).toBe(501);
  expect((await before.post(undefined, { mentions: [bot] })).status).toBe(200);
  await h.close();
  const next = await harness(h.root, enabled);
  const active = api(next, room);
  expect((await active.update({ allowMentionAllBots: true })).status).toBe(200);
  const fields = { operationId: randomUUID() };
  const first = await active.post("bots", fields);
  expect(first.data).toMatchObject({ mentions: [bot], mentionAudience: "bots" });
  await next.close();
  const back = await harness(h.root, { groupSingleSpeaker: true, groupMentionAudiences: "accept" });
  const fallback = api(back, room);
  expect((await back.call("/me")).data).not.toHaveProperty("capabilities.groupMentionAudiences");
  expect((await fallback.post("bots")).status).toBe(200);
  expect((await fallback.update({ allowMentionAllBots: false })).status).toBe(200);
  expect((await fallback.post("bots", fields)).data).toEqual(first.data);
  expect((await fallback.post("bots")).data.error.code).toBe("ALL_BOTS_MENTION_DISABLED");
  expect((await fallback.update({ allowMentionAllBots: true })).status).toBe(501);
  validateState(await stored(back));
});
