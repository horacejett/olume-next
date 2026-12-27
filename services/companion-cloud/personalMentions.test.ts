import { randomUUID } from "node:crypto";
import { expect, test } from "vitest";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { guestClaim, guestFixture } from "./guestTestHarness.ts";
import { group, stored } from "./sharedPlanTestHarness.ts";
import { validateState, type Message } from "./state.ts";
import { harness } from "./testHarness.ts";

const enabled = { groupSingleSpeaker: true, groupMentionAudiences: true, personalMentionHistory: true };
const content = [{ type: "text", text: "请核对" }];

async function fixture() {
  const bridge = mockAccountBridge();
  const { h, room, direct, guest, human, bot } = await guestFixture({ ...bridge.options, ...enabled });
  const path = "/conversations/" + room;
  const get = (suffix = "", token = "two:a") => h.call(path + "/mentions" + suffix, "GET", undefined, undefined, token);
  const read = (messageIds: string[], operationId = randomUUID(), token = "two:a") =>
    h.call(path + "/mentions/read", "POST", { operationId, messageIds }, undefined, token);
  const send = async (extra: object = {}, token = "one:a") => {
    const response = await h.call(path + "/messages", "POST", {
      operationId: randomUUID(), content, mentions: [guest], ...extra,
    }, undefined, token);
    expect(response.status).toBe(200);
    return response.data as unknown as Message;
  };
  return { bridge, h, room, path, direct, guest, human, bot, send, get, read };
}

test("主线与话题个人点名按序分页；打开、查看、普通已读和纯广播均不替代逐条确认", async () => {
  const { h, path, send, read, get, bot } = await fixture();
  const root = await send();
  const older = await send({ threadRootId: root.id });
  const newer = await send({ threadRootId: root.id });
  const page = await get("?limit=1&scope=personal-history");
  expect(page.data).toMatchObject({ messages: [{ id: newer.id }], hasMore: true });
  await send({ mentionAudience: "humans" });
  const latest = await send();
  expect((await get("?limit=2&scope=personal-history&before=" + newer.seq)).data)
    .toMatchObject({ messages: [{ id: older.id }, { id: root.id }], hasMore: false });
  expect((await get("?before=" + root.seq)).data).toEqual({ messages: [], hasMore: false });
  expect((await get("?limit=1&before=9999999999999999999")).data).toMatchObject({ messages: [{ id: latest.id }] });
  expect((await h.call(path + "/read", "POST", { operationId: randomUUID(), readSeq: latest.seq }, undefined, "two:a")).status).toBe(200);
  const expected = [latest, newer, older, root].map(({ id }) => ({ id }));
  expect((await get("?scope=personal-unread")).data).toMatchObject({ messages: expected });
  const op = randomUUID();
  expect((await read([newer.id, latest.id], op)).status).toBe(200);
  expect((await read([newer.id, latest.id], op, "two:b")).status).toBe(200);
  expect((await read([newer.id])).status).toBe(200);
  expect((await get("", "two:b")).data).toMatchObject({ messages: [{ id: older.id }, { id: root.id }] });
  expect((await h.call(path + "/threads", "GET", undefined, undefined, "two:a")).data)
    .toMatchObject({ threads: [{ lastMention: { id: older.id }, unread: { mentioned: true } }] });
  expect((await h.call(path + "/read", "POST", {
    operationId: randomUUID(), threadRootId: root.id, readSeq: newer.seq,
  }, undefined, "two:a")).status).toBe(200);
  expect((await get()).data).toMatchObject({ messages: [{ id: older.id }, { id: root.id }] });
  expect((await read([root.id, older.id])).status).toBe(200);
  expect((await get()).data).toEqual({ messages: [], hasMore: false });
  expect((await get("?scope=personal-history")).data).toMatchObject({ messages: expected });
  expect((await guestClaim(h, bot)).data.execution).toBeNull();
});

test("提醒私有且整批校验，不能替他人确认或借广播追加另一位收件人", async () => {
  const { h, path, direct, guest, bot, human, send, read, get } = await fixture();
  const a = await send();
  const b = await send({ mentions: [human] }, "two:a");
  const c = await send({ mentionAudience: "humans" });
  const other = await send({ mentionAudience: "humans", namedMentions: [guest] });
  expect((await get("", "one:b")).data).toMatchObject({ messages: [{ id: b.id }] });
  expect((await read([a.id, b.id])).status).toBe(404);
  expect((await read([c.id])).status).toBe(404);
  expect((await read([a.id], randomUUID(), "one:a")).status).toBe(404);
  expect((await read([a.id, randomUUID()])).status).toBe(404);
  expect((await read([])).status).toBe(400);
  expect((await read(Array(101).fill(a.id))).status).toBe(400);
  expect((await get()).data).toMatchObject({ messages: [{ id: other.id }, { id: a.id }] });
  expect((await h.call(path + "/mentions", "GET", undefined, bot)).status).toBe(403);
  expect((await h.call("/conversations/" + direct + "/mentions")).status).toBe(400);
  expect((await get("", "three:a")).status).toBe(404);
  for (const suffix of ["?limit=0", "?limit=101", "?scope=all", "?before=x", "?limit=1&limit=1", "?actorId=" + human])
    expect((await get(suffix)).status).toBe(400);
  for (const extra of [{ mentions: [guest] }, { mentionAudience: "humans", mentions: [] }])
    expect((await h.call(path + "/messages", "POST", {
      operationId: randomUUID(), content, namedMentions: [guest], ...extra,
    })).status).toBe(400);
  expect((await read([a.id])).status).toBe(200);
  const mine = await h.call(path + "/snapshot", "GET", undefined, undefined, "two:b");
  expect(mine.data).toMatchObject({ mentionReadIds: [a.id] });
  const host = await h.call(path + "/snapshot");
  expect(host.data).not.toHaveProperty("mentionReadIds");
  expect(JSON.stringify(host.data)).not.toContain("readMentionSeqs");
});

test("宿主或请求者停用、授权等待中退出群聊，旧消息和已成功的确认均不可重放", async () => {
  const { h, bridge, path, guest, send, get, read } = await fixture();
  const m = await send();
  const op = randomUUID();
  expect((await read([m.id], op)).status).toBe(200);
  for (const [account, status] of [["one", 403], ["two", 401]] as const) {
    bridge.disabled.add(key(account));
    expect((await get("?scope=personal-history")).status).toBe(status);
    expect((await read([m.id], op)).status).toBe(status);
    bridge.disabled.clear();
  }
  bridge.beforeNextReply(async () => {
    expect((await h.call(path + "/members", "POST", {
      operationId: randomUUID(), actorId: guest, action: "leave",
    }, undefined, "two:a")).status).toBe(200);
  });
  expect((await get("?scope=personal-history")).status).toBe(403);
  expect((await read([m.id], op)).status).toBe(403);
});

test("冷启动校验个人确认归属，兼容阶段保留记录且不宣告，未启用不接受请求", async () => {
  const { h, room, path, guest, send, read } = await fixture();
  const a = await send();
  const broadcast = await send({ mentionAudience: "humans" });
  await read([a.id]);
  const saved = await stored(h);
  validateState(saved);
  const membership = group(saved, room).members.find(m => m.actorId === guest)!;
  for (const bad of [[Number(a.seq), Number(a.seq)], [Number(broadcast.seq)], [Number.MAX_SAFE_INTEGER]]) {
    membership.readMentionSeqs = bad;
    expect(() => validateState(saved)).toThrow();
  }
  await h.close();
  const legacy = await harness(h.root);
  expect((await legacy.call("/me")).data).not.toHaveProperty("capabilities.personalMentionHistory");
  expect((await legacy.call(path + "/mentions")).status).toBe(501);
  await legacy.close();
  const back = await harness(h.root, { ...enabled, personalMentionHistory: "accept" });
  expect((await back.call("/me")).data).not.toHaveProperty("capabilities.personalMentionHistory");
  expect((await back.call(path + "/mentions", "GET", undefined, undefined, "two:a")).data)
    .toEqual({ messages: [], hasMore: false });
});

test("两端并发确认后，个人事件只发生一次，其他成员与整群变更流均收不到", async () => {
  const { h, room, human, guest, send, read } = await fixture();
  const row = await send();
  const poll = async (scope: string, token: string, after = "0") => {
    const response = await h.call("/changes?scope=" + scope + "&after=" + after, "GET", undefined, undefined, token);
    expect(response.status).toBe(200);
    return response.data as unknown as { head: string; changes: { type: string }[] };
  };
  const owner = "actor:" + human;
  const recipient = "actor:" + guest;
  const groupScope = "conversation:" + room;
  const before = await poll(recipient, "two:a");
  const ownerBefore = await poll(owner, "one:a");
  const groupBefore = await poll(groupScope, "one:a");
  const receipts = await Promise.all(["two:a", "two:b"].map(token => read([row.id], randomUUID(), token)));
  expect(receipts.map(r => r.status)).toEqual([200, 200]);
  expect((await poll(recipient, "two:b", before.head)).changes).toMatchObject([{ type: "read.changed" }]);
  expect((await poll(owner, "one:a", ownerBefore.head)).changes).toEqual([]);
  expect((await poll(groupScope, "one:a", groupBefore.head)).changes).toEqual([]);
});
