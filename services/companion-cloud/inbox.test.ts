import { once } from "node:events";
import WebSocket from "ws";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { validateState, type State } from "./state.ts";
import { migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";
import type { PeerInboxMessage } from "./upstream/peerInbox.ts";

type Host = Awaited<ReturnType<typeof harness>>;

function client(h: Host, token: string) {
  const call = (route: string, body?: object, actor?: string) =>
    h.call(route, body ? "POST" : "GET", body, actor, token);
  const post = (route: string, body: object = {}) =>
    call("/inbox" + route, { operationId: randomUUID(), ...body });
  const enable = (expectedRevision = 0) =>
    post("/settings", { enabled: true, deviceId: token.split(":")[1], expectedRevision });
  const messages = async (suffix = "box=in") => {
    const reply = await call("/inbox/messages?" + suffix);
    expect(reply.status).toBe(200);
    return reply.data as unknown as { messages: PeerInboxMessage[]; nextBefore: string | null };
  };
  const card = async (rotate = false) => {
    const reply = await post("/card", { rotate });
    expect(reply.status).toBe(200);
    return (reply.data as unknown as { token: string }).token;
  };
  return { call, post, enable, messages, card };
}
async function fixture() {
  const bridge = mockAccountBridge();
  const options = { ...bridge.options, peerInbox: true };
  const h = await harness(undefined, options);
  const a = client(h, "one:a");
  const b = client(h, "two:a");
  const one = (await a.call("/me")).data.actor.id;
  const two = (await b.call("/me")).data.actor.id;
  expect((await a.enable()).status).toBe(200);
  expect((await b.enable()).status).toBe(200);
  const invite = async () => {
    const token = await b.card();
    expect((await a.post("/contacts/request", { token })).status).toBe(200);
    expect((await b.post("/contacts/" + one + "/decide", { accept: true })).status).toBe(200);
  };
  const send = async () => {
    const result = await a.post("/messages", { to: two, text: "仅合成消息" });
    expect(result.status).toBe(200);
    return "/messages/" + result.data.id;
  };
  return { bridge, options, h, a, b, one, two, invite, send };
}

test("缺省不开放，真人设置走单独的偏好白名单、归一化与版本冲突", async () => {
  const old = await harness();
  expect((await old.call("/inbox/settings")).status).toBe(404);
  const { h, a } = await fixture();
  const { bot } = await setup(h);
  const body = {
    operationId: "set",
    expectedRevision: 0,
    key: "peerInbox.settings",
    value: { hourlyCap: 999, arrival: "alien" },
  };
  expect((await old.call("/preferences", "POST", body)).status).toBe(403);
  expect((await a.call("/preferences", body, bot)).status).toBe(403);
  expect((await a.call("/inbox/settings", undefined, bot)).data.error.code).toBe("HUMAN_REQUIRED");
  expect((await a.call("/preferences", body)).data).toMatchObject({
    revision: 1,
    value: { hourlyCap: 20, arrival: "ask" },
  });
  expect((await a.call("/preferences", { ...body, operationId: "retry" })).status).toBe(409);
  expect((await a.call("/inbox/colleagues?query=xx")).data.error.code).toBe("ORGANIZATION_REQUIRED");
  expect((await a.enable()).data.error.code).toBe("REVISION_CONFLICT");
  expect((await a.post("/settings", { enabled: true, expectedRevision: 1, deviceId: "b" })).status).toBe(403);
});

test("名片轮换后旧码失效，确认前或移除后不可发信，撤销联系人会中止处理租约", async () => {
  const { a, b, one, two, send } = await fixture();
  const old = await b.card();
  expect(old).toMatch(/^[\w-]{16}$/);
  const token = await b.card(true);
  expect((await a.call("/inbox/card/preview", { token: old })).status).toBe(404);
  expect((await a.call("/inbox/card/preview", { token })).data).toEqual({
    id: two,
    name: "two",
    avatar: null,
    relation: "none",
  });
  expect((await a.post("/contacts/request", { token })).status).toBe(200);
  expect((await b.call("/inbox/contacts")).data).toMatchObject([{ id: one, relation: "incoming" }]);
  expect((await a.post("/contacts/" + two + "/decide", { accept: true })).status).toBe(409);
  expect((await a.post("/messages", { to: two, text: "未确认" })).status).toBe(403);
  expect((await b.post("/contacts/" + one + "/decide", { accept: false })).status).toBe(200);
  expect((await a.call("/inbox/contacts")).data).toEqual([]);
  await a.post("/contacts/request", { token });
  await b.post("/contacts/" + one + "/decide", { accept: true });
  const m = await send();
  expect((await b.post(m + "/claim")).status).toBe(200);
  await a.post("/contacts/" + two + "/remove");
  expect((await b.post(m + "/claim", { epoch: 1 })).data.error.code).toBe("CLAIM_LOST");
  expect((await a.post("/messages", { to: two, text: "已移除" })).status).toBe(403);
});

test("双端并发只有一台获得租约，续租、释放、到期、切换设备与原子回复均校验代次", async () => {
  const { h, b, a, one, invite, send } = await fixture();
  await invite();
  const m = await send();
  const other = client(h, "two:b");
  expect((await other.post(m + "/claim")).data.error.code).toBe("NOT_HANDLING_DEVICE");
  expect((await b.post(m + "/request")).status).toBe(200);
  const tries = await Promise.all([b.post(m + "/claim"), b.post(m + "/claim")]);
  expect(tries.map((t) => t.status).sort()).toEqual([200, 409]);
  h.advance(80_000);
  expect((await b.post(m + "/claim", { epoch: 1 })).data).toMatchObject({
    epoch: 1,
    message: { attempts: 1 },
  });
  h.advance(80_000);
  expect((await b.post(m + "/release", { epoch: 1 })).status).toBe(200);
  expect((await b.messages()).messages[0]).toMatchObject({ claimed: false, requestedAt: null });
  await b.post(m + "/claim");
  h.advance(120_001);
  expect((await b.post(m + "/claim", { epoch: 2 })).data.error.code).toBe("CLAIM_LOST");
  expect((await b.post(m + "/claim")).data).toMatchObject({ epoch: 3 });
  await other.enable(1);
  const reply = {
    operationId: "reply",
    to: one,
    text: "回复",
    replyToId: m.split("/")[2],
    settle: { epoch: 3 },
  };
  expect((await b.post("/messages", reply)).data.error.code).toBe("CLAIM_LOST");
  expect((await a.messages()).messages).toHaveLength(0);
  expect((await other.post(m + "/claim")).data).toMatchObject({ epoch: 4 });
  reply.settle.epoch = 4;
  const sent = await other.post("/messages", reply);
  expect(sent.status).toBe(200);
  expect((await other.post("/messages", reply)).data).toEqual(sent.data);
  expect((await other.post("/messages", { ...reply, text: "不同" })).data.error.code).toBe(
    "OPERATION_CONFLICT",
  );
  expect((await a.messages()).messages).toHaveLength(1);
  expect((await other.messages()).messages[0]).toMatchObject({
    state: "handled",
    outcome: "replied",
    claimed: false,
  });
  expect((await a.call("/inbox/threads/" + reply.replyToId)).data).toMatchObject({
    messages: [{ id: reply.replyToId }, { id: sent.data.id, threadId: reply.replyToId }],
  });
});

test("未读游标、分页、手动重开与撤回不泄漏正文，损坏的双份快照拒绝导入", async () => {
  const { a, b, h, invite, send, two } = await fixture();
  await invite();
  expect((await a.post("/messages", { to: two, text: "字".repeat(8001) })).status).toBe(400);
  const m = await send();
  await send();
  const latest = await b.messages("box=in&limit=1");
  const earlier = await b.messages("box=in&state=new&before=" + latest.nextBefore);
  expect(earlier.messages.map((row) => row.id)).toEqual([m.split("/")[2]]);
  expect((await b.call("/inbox/settings")).data).toMatchObject({ unseen: 2 });
  await b.post("/seen");
  expect((await b.call("/inbox/settings")).data).toMatchObject({ unseen: 0 });
  await b.post(m + "/state", { state: "handled", outcome: "manual" });
  expect((await b.post(m + "/claim")).data.error.code).toBe("INBOX_MESSAGE_SETTLED");
  await b.post(m + "/state", { state: "new" });
  await b.post(m + "/claim");
  expect((await b.post(m + "/recall")).status).toBe(404);
  expect((await a.post(m + "/recall")).status).toBe(200);
  expect((await b.post(m + "/state", { state: "handled", outcome: "no_reply", epoch: 1 })).status).toBe(409);
  for (const list of [await a.messages("box=out"), await b.messages()])
    expect(list.messages.at(-1)).toMatchObject({ recalled: true, text: null });
  const saved = JSON.parse(await readFile(path.join(h.root, "state.json"), "utf8")) as State;
  validateState(saved);
  for (const o of Object.values(saved.owners))
    expect(JSON.stringify([o.changes, o.receipts])).not.toContain("仅合成消息");
  saved.owners[key("two")]!.inbox!.messages.pop();
  expect(() => validateState(saved)).toThrow();
});

test("等待鉴权期间撤权后不能发送或领取，恢复账户也不能复用旧关系", async () => {
  const { bridge, b, a, invite, send, two } = await fixture();
  await invite();
  const m = await send();
  bridge.beforeNextReply(async () => {
    bridge.disabled.add(key("one"));
  });
  expect((await b.post(m + "/claim")).data.error.code).toBe("CLAIM_LOST");
  expect(bridge.calls.at(-1)).toEqual([key("one"), key("two")].sort());
  bridge.disabled.clear();
  bridge.generations.set(key("one"), 2);
  expect((await b.call("/inbox/contacts")).data).toEqual([]);
  expect((await a.post("/messages", { to: two, text: "旧关系" })).status).toBe(403);
  await invite();
  expect((await b.post(m + "/claim")).status).toBe(409);
  expect((await b.post((await send()) + "/claim")).status).toBe(200);
});

test("JSON 转 SQLite、重启和旧操作重放后仍能结算，双方只保存一个副本", async () => {
  const { h, options, b, invite, send } = await fixture();
  await invite();
  const m = await send();
  await b.post(m + "/claim");
  const root = await realpath(h.root);
  await h.close();
  migrateBotStorage("import", root);
  const open = () => harness(root, { ...options, openStorage: openSqliteModelStorage });
  const next = await open();
  const settlement = { operationId: "finish", state: "handled", outcome: "no_reply", epoch: 1 };
  expect((await client(next, "two:a").post(m + "/state", settlement)).status).toBe(200);
  expect((await client(next, "one:a").post(m + "/recall")).status).toBe(200);
  await next.close();
  migrateBotStorage("check", root);
  const restored = await open();
  const reader = client(restored, "two:a");
  expect((await reader.post(m + "/state", settlement)).status).toBe(200);
  expect((await reader.messages()).messages).toMatchObject([
    { state: "handled", outcome: "no_reply", text: null },
  ]);
});

test("收件人重连按本人游标补收通知，名片、偏好值和信件内容不进 WebSocket", async () => {
  const { h, b, a, two, invite, send } = await fixture();
  await invite();
  const scope = "actor:" + two;
  const { cursor } = (await b.call("/changes?scope=" + scope)).data as unknown as { cursor: string };
  const token = await b.card(true);
  await send();
  await b.call("/preferences", {
    key: "peerInbox.settings",
    operationId: "preference",
    expectedRevision: 0,
    value: { deviceName: "私有设备" },
  });
  expect((await a.call("/changes?scope=" + scope)).status).toBe(403);
  const socket = new WebSocket(h.url.replace("http:", "ws:") + "/v1/ws");
  cleanups.push(async () => socket.terminate());
  await once(socket, "open");
  async function sendFrame(payload: object) {
    const received = once(socket, "message");
    socket.send(JSON.stringify(payload));
    return JSON.parse((await received)[0].toString()) as { type: string; changes: unknown[] };
  }
  expect((await sendFrame({ type: "auth", token: "two:b" })).type).toBe("ready");
  const frame = await sendFrame({ type: "subscribe", scope, after: cursor });
  expect(frame.changes).toMatchObject([
    { type: "inbox.changed", entityId: two, data: {} },
    { type: "preference.changed", entityId: "peerInbox.settings", data: {} },
  ]);
  for (const secret of [token, "私有设备", "仅合成消息"]) expect(JSON.stringify(frame)).not.toContain(secret);
});

test("轮换名片后重放同一操作不会再次轮换，账户代次失效后旧回执不能取回名片", async () => {
  const { a, b, bridge } = await fixture();
  const rotate = { rotate: true, operationId: "rotate" };
  const issued = await a.post("/card", rotate);
  expect((await a.post("/card", rotate)).data).toEqual(issued.data);
  const previous = await a.card();
  bridge.generations.set(key("one"), 2);
  expect((await a.post("/card", rotate)).status).toBe(409);
  expect((await b.call("/inbox/card/preview", { token: previous })).status).toBe(404);
  expect(await a.card()).not.toBe(previous);
});
