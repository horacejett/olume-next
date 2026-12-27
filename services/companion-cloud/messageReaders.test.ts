import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { expect, test } from "vitest";
import { mockAccountBridge } from "./authorizationTestHarness.ts";
import { subscribeReceipts } from "./receiptTestHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";

async function group(block?: () => Promise<void>) {
  const { options } = mockAccountBridge();
  const { h, room, direct, bot, human, guest: peer, token } = await guestFixture({
    ...options,
    authenticate: async token => {
      if (token === "one:b") await block?.();
      return options.authenticate(token);
    },
  });
  const base = "/conversations/" + room;
  const join = async (who = "two:a") => {
    const response = await h.call("/invite-links/accept", "POST", { operationId: randomUUID(), token }, undefined, who);
    expect(response.status).toBe(200);
  };
  const send = async (threadRootId?: string) => {
    const result = await h.call(base + "/messages", "POST", {
      operationId: randomUUID(), content: [{ type: "text", text: "测试回执" }], mentions: [], threadRootId,
    });
    expect(result.status).toBe(200);
    return result.data as unknown as { id: string; seq: string };
  };
  const read = (readSeq: string, threadRootId?: string, who = "two:a", actor?: string) =>
    h.call(base + "/read", "POST", { operationId: randomUUID(), readSeq, threadRootId }, actor, who);
  return { h, room, base, direct, human, bot, peer, send, read, join };
}

test("主会话与话题按各自水位判断，作者看详情，其他成员看不到他人的阅读名单", async () => {
  const { h, room, base, direct, bot, peer, send, read } = await group();
  const first = await send();
  const reply = await send(first.id);
  const last = await send();
  const readers = (id: string, who = "one:a", actor?: string, target = room) =>
    h.call("/conversations/" + target + "/messages/" + id + "/readers", "GET", undefined, actor, who);
  expect((await readers(first.id, "two:a")).status).toBe(403);
  expect((await readers(first.id, "three:a")).status).toBe(404);
  expect((await readers(first.id, "one:a", bot)).status).toBe(403);
  expect((await readers(first.id, "one:a", undefined, direct)).status).toBe(400);
  expect((await readers(randomUUID())).status).toBe(404);
  expect((await read(last.seq)).status).toBe(200);
  expect((await readers(first.id)).data).toEqual({
    messageId: first.id, readCount: 1, eligibleCount: 2, listed: true, readers: [{ actorId: peer, readAt: null }],
  });
  expect((await readers(reply.id)).data).toMatchObject({ readCount: 0, readers: [] });
  expect((await h.call(base + "/snapshot")).data).toMatchObject({ othersRead: [{ thread_key: "main", read_seq: last.seq }] });
  expect((await read(reply.seq, first.id)).status).toBe(200);
  expect((await readers(reply.id)).data).toMatchObject({ readCount: 1, readers: [{ actorId: peer, readAt: null }] });
  expect((await h.call(base + "/snapshot", "GET", undefined, undefined, "two:a")).data).toMatchObject({ othersRead: [] });
  expect((await read(first.seq, undefined, "one:a", bot)).status).toBe(200);
  expect((await readers(first.id)).data).toMatchObject({ readCount: 2, readers: [{ actorId: bot }, { actorId: peer }] });
  expect((await readers(last.id)).data).toMatchObject({ readCount: 1 });
});

test("私有实时回执只到本次跨过的作者，重复及本人读不广播，断线后快照补齐", async () => {
  const { h, base, room, human, peer, send, read, join } = await group();
  await join("three:a");
  const first = await send();
  const reply = await send(first.id);
  const last = await send();
  const owner = await subscribeReceipts(h.url, "one:b");
  const other = await subscribeReceipts(h.url, "three:a");
  expect((await read(last.seq)).status).toBe(200);
  expect((await read(last.seq)).status).toBe(200);
  expect((await read(first.seq, undefined, "one:a")).status).toBe(200);
  expect((await read(reply.seq, first.id)).status).toBe(200);
  await expect.poll(() => owner.receipts().length).toBe(2);
  const frame = { type: "ephemeral", kind: "receipt", scope: "actor:" + human, actorId: peer };
  expect(owner.receipts()).toEqual([
    { ...frame, data: JSON.stringify({ conversationId: room, threadRootId: null, readSeq: last.seq }) },
    { ...frame, data: JSON.stringify({ conversationId: room, threadRootId: first.id, readSeq: reply.seq }) },
  ]);
  expect(other.receipts()).toEqual([]);
  owner.socket.close();
  await once(owner.socket, "close");
  const next = await send();
  await read(next.seq);
  const again = await subscribeReceipts(h.url, "one:b");
  expect(again.receipts()).toEqual([]);
  expect((await h.call(base + "/snapshot")).data).toMatchObject({
    othersRead: [{ thread_key: "main", read_seq: next.seq }, { thread_key: first.id, read_seq: reply.seq }],
  });
});

test("回执卡在授权桥时读者退群再加入，旧代次不能投递", async () => {
  let resume: (() => void) | undefined;
  let hold = false;
  const { h, peer, base, send, read, join } = await group(async () => {
    if (hold) await new Promise<void>(resolve => { resume = resolve; });
  });
  const first = await send();
  const owner = await subscribeReceipts(h.url, "one:b");
  hold = true;
  try {
    await read(first.seq);
    await expect.poll(() => !!resume).toBe(true);
    expect((await h.call(base + "/members", "POST", {
      operationId: randomUUID(), actorId: peer, action: "leave",
    }, undefined, "two:a")).status).toBe(200);
    await join();
  } finally {
    hold = false;
    resume?.();
  }
  const next = await send();
  await read(next.seq);
  await expect.poll(() => owner.receipts().length).toBe(1);
  expect(JSON.parse(owner.receipts()[0]!.data)).toMatchObject({ readSeq: next.seq });
});
