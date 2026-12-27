import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "vitest";
import { guestFixture } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import { harness } from "./testHarness.ts";
import { threadIndexPage, threadIndexQuery } from "./threadIndex.ts";
import type { Message } from "./state.ts";

function initializeSqlite(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try { db.importState({ version: 1, owners: {} }); }
  finally { db.close(); }
  return openSqliteModelStorage(dir);
}

interface Page {
  threads: {
    root: Message;
    latestReply: Message | null;
    lastReplySeq: string;
    lastMention: Message | null;
    following: boolean;
    participated: boolean;
    replyCount: number;
    unread: { count: number; mentioned: boolean; latestSeq: string | null };
    codeRefUrls: string[];
  }[];
  nextBefore: string | null;
  hasMore: boolean;
}

test.each(["json", "sqlite"] as const)("%s 群话题跨页、历史补拉、当前读位、成员和重启", async storage => {
  const { h, room, guest } = await guestFixture(storage === "sqlite"
    ? { openStorage: initializeSqlite }
    : {});
  const route = `/conversations/${room}`;
  async function send(text: string, threadRootId?: string, token = "one:a", mentions?: string[]) {
    const result = await h.call(route + "/messages", "POST", {
      operationId: randomUUID(), content: [{ type: "text", text }],
      ...(threadRootId ? { threadRootId } : {}), mentions,
    }, undefined, token);
    expect(result.status).toBe(200);
    return result.data as unknown as Message;
  }
  async function page(query = "", token = "two:a", client = h) {
    client.advance(1000);
    const result = await client.call(route + "/threads" + query, "GET", undefined, undefined, token);
    expect(result.status).toBe(200);
    return result.data as unknown as Page;
  }

  expect((await h.call("/me")).data).toMatchObject({ capabilities: { groupThreadIndex: 1 } });
  const older = await send("历史巡检 站点 A");
  const earlierReply = await send("首次核对 https://github.com/org/repo/issues/12", older.id);
  const current = await send("最新话题");
  const reply = await send("补传照片 https://github.com/org/repo/pull/4", current.id, "one:a", [guest]);
  const own = await send("我再跟进", current.id, "two:a");
  const followed = await send("尚无回复但已经关注");
  expect((await h.call(route + "/read", "POST", {
    operationId: randomUUID(), threadRootId: followed.id, readSeq: followed.seq, following: true,
  }, undefined, "two:a")).status).toBe(200);
  for (let index = 0; index < 101; index++) await send(`普通记录 ${index}`);
  const snapshot = await h.call(route + "/snapshot", "GET", undefined, undefined, "two:a");
  expect(snapshot.data).toMatchObject({ messages: expect.not.arrayContaining([expect.objectContaining({ id: older.id })]) });

  const first = await page("?limit=2");
  expect(first).toMatchObject({
    threads: [
      { root: { id: followed.id }, latestReply: null, following: true, replyCount: 0 },
      {
        root: { id: current.id }, replyCount: 2,
        lastReplySeq: own.seq, latestReply: { id: own.id }, lastMention: { id: reply.id },
        unread: { count: 1, mentioned: true, latestSeq: reply.seq },
      },
    ],
    hasMore: true, nextBefore: own.seq,
  });
  expect(await page(`?limit=2&before=${first.nextBefore}`)).toMatchObject({
    threads: [{ root: { id: older.id }, lastReplySeq: earlierReply.seq }],
    hasMore: false, nextBefore: null,
  });
  expect((await page("?scope=mine")).threads.map(row => row.root.id)).toEqual([followed.id, current.id]);
  expect((await page("?q=" + encodeURIComponent("历史巡检 站点 a"))).threads[0]?.root.id).toBe(older.id);
  expect((await page("?q=repo%2Fissues%2F12")).threads[0]?.codeRefUrls)
    .toEqual(["https://github.com/org/repo/issues/12"]);
  for (const invalid of ["?limit=51", "?scope=other", "?before=bad", "?q=" + "a".repeat(201)])
    expect((await h.call(route + "/threads" + invalid)).status).toBe(400);
  await h.call(route + "/read", "POST", {
    operationId: randomUUID(), threadRootId: current.id, readSeq: reply.seq,
  }, undefined, "two:a");
  expect((await page("?scope=mine")).threads[1]?.unread)
    .toEqual({ count: 0, mentioned: false, latestSeq: null });
  const update = await send("恢复后补拉旧话题", older.id, "one:a", [guest]);
  expect((await page("?limit=1")).threads[0]).toMatchObject({
    root: { id: older.id }, latestReply: { id: update.id }, lastMention: { id: update.id },
  });
  const history = await h.call(route + `/messages?threadRootId=${older.id}`);
  expect(history.data).toMatchObject([{ id: update.id }, { id: earlierReply.id }]);

  await h.close();
  const restarted = await harness(h.root, storage === "sqlite" ? { openStorage: openSqliteModelStorage } : {});
  expect((await page("?limit=1", "two:a", restarted)).threads[0]?.latestReply?.id).toBe(update.id);
  expect((await restarted.call(route + "/members", "POST", {
    operationId: randomUUID(), actorId: guest, action: "leave",
  }, undefined, "two:a")).status).toBe(200);
  expect((await restarted.call(route + "/threads", "GET", undefined, undefined, "two:a")).status).toBe(403);
  expect((await restarted.call(route + "/threads", "GET", undefined, guest, "one:a")).status).toBe(403);
  expect((await restarted.call(route + "/threads", "GET", undefined, undefined, "global:a")).status).toBe(403);
  expect((await restarted.call(`/conversations/${randomUUID()}/threads`)).status).toBe(404);
});

test.each(["json", "sqlite"] as const)("%s 主帖点名跨页可见，切回普通模式只保留有回复或已关注的主帖", async storage => {
  const { h, room, guest } = await guestFixture({
    groupSingleSpeaker: true, groupTopicMode: true, groupMentionAudiences: true,
    ...(storage === "sqlite" ? { openStorage: initializeSqlite } : {}),
  });
  const route = "/conversations/" + room;
  async function change(chatMode: string) {
    const { room: { revision: expectedRevision } } = (await h.call(route + "/snapshot")).data as unknown as { room: { revision: number } };
    expect((await h.call(route, "PATCH", { operationId: randomUUID(), chatMode, expectedRevision })).status).toBe(200);
  }
  async function send(text: string, extras: object = {}) {
    const res = await h.call(route + "/messages", "POST", {
      operationId: randomUUID(), content: [{ type: "text", text }], mentions: [guest], ...extras,
    });
    expect(res.status).toBe(200);
    return res.data as unknown as Message;
  }
  const roots = async (query = "") => {
    h.advance(1000);
    const response = await h.call(route + "/threads" + query, "GET", undefined, undefined, "two:a");
    expect(response.status).toBe(200);
    return (response.data as unknown as Page).threads.map(t => t.root.id);
  };
  const old = await send("转为话题群前的消息");
  expect(await roots()).toEqual([]);
  await change("topic");
  const first = await send("未获回复", { title: "巡检" });
  const second = await send("提醒所有成员", { mentionAudience: "humans" });
  const third = await send("回执");
  const reply = await send("新版已收到", { threadRootId: old.id, mentions: [] });
  expect(await roots()).toEqual([old.id, third.id, second.id, first.id]);
  expect(await roots("?before=" + reply.seq)).toEqual([third.id, second.id, first.id]);
  expect(await roots("?scope=mine")).toEqual([old.id, third.id, first.id]);
  expect(await roots("?scope=mine&q=" + encodeURIComponent("巡检"))).toEqual([first.id]);
  await change("standard");
  expect(await roots("?scope=mine")).toEqual([old.id]);
});

test("话题投影忽略已删除的根和回复，并精确比较十六位游标", () => {
  const first: Message = {
    id: "root-1", seq: "1", threadRootId: null, authorId: "other",
    author: { kind: "human", name: "他人" }, content: [{ type: "text", text: "测试" }],
    createdAt: "2026-12-08T00:00:00.000Z", deleted: false, origin: "user",
  };
  const deleted = { ...first, id: "root-2", seq: "2", deleted: true };
  const third = { ...first, id: "root-3", seq: "3" };
  const messages = [
    first, deleted, third,
    { ...first, id: "reply-1", seq: "9999999999999998", threadRootId: first.id },
    { ...first, id: "reply-2", seq: "4", threadRootId: first.id, deleted: true },
    { ...first, id: "reply-3", seq: "5", threadRootId: deleted.id },
    { ...first, id: "reply-4", seq: "9999999999999999", threadRootId: third.id },
  ];
  const history = {
    replies: messages,
    reads: {},
    message: (id: string) => messages.find(message => message.id === id),
    repliesFor: (id: string) => messages.filter(message => message.threadRootId === id).reverse(),
  };
  const page = threadIndexPage(history, "reader", threadIndexQuery(new URLSearchParams("limit=1")), m => m.id);
  expect(page).toMatchObject({
    threads: [{ root: third.id, replyCount: 1, lastReplySeq: "9999999999999999", latestReply: "reply-4" }],
    hasMore: true,
  });
  const tail = threadIndexPage(history, "reader",
    threadIndexQuery(new URLSearchParams({ before: page.nextBefore! })), m => m.id);
  expect(tail).toMatchObject({
    threads: [{ root: first.id, replyCount: 1, lastReplySeq: "9999999999999998", latestReply: "reply-1" }],
    hasMore: false,
  });
});

test("读取预算接受正常小批请求、限流发送 Retry-After，拒绝与畸形请求不触发扫描", async () => {
  const start = Math.floor(Date.now() / 10_000) * 10_000;
  let now = start;
  let scans = 0;
  const { h, room } = await guestFixture({
    now: () => now,
    openStorage(dir) {
      const store = initializeSqlite(dir);
      const index = store.threadIndex!;
      return {
        ...store,
        threadIndex: {
          ...index,
          history(...args) { scans++; return index.history(...args); },
        },
      };
    },
  });
  const url = h.url + `/v1/conversations/${room}/threads`;
  const request = (suffix = "", token = "two:a") =>
    fetch(url + suffix, { headers: { Authorization: `Bearer ${token}` } });
  for (let i = 0; i < 10; i++) {
    expect((await request("?before=invalid")).status).toBe(400);
    expect((await request("", "global:a")).status).toBe(403);
  }
  expect(scans).toBe(0);
  for (let i = 0; i < 4; i++) expect((await request()).status).toBe(200);
  const throttled = await request();
  expect(throttled.status).toBe(429);
  expect(throttled.headers.get("Retry-After")).toBe("1");
  expect((await throttled.json()).error.code).toBe("RATE_LIMITED");
  now += 1000;
  for (let i = 0; i < 4; i++) expect((await request()).status).toBe(200);
  now += 1000;
  const accountLimit = await request();
  expect(accountLimit.status).toBe(429);
  expect(accountLimit.headers.get("Retry-After")).toBe("8");
  expect(scans).toBe(8);
  now += 8000;
  expect((await request()).status).toBe(200);
});

test("接近 SQLite 单账户 8 MiB 配额时，响应字节有界，游标没有漏话题或个人提及", async () => {
  const { h, room, human, guest } = await guestFixture();
  const indexRoute = `/conversations/${room}/threads`;
  await h.close();
  const state = readLegacyCompanionState(path.join(h.root, "state.json"));
  const owner = Object.values(state.owners).find(value => value.human.id === human)!;
  const group = owner.rooms.find(value => value.id === room)!;
  const startedAt = new Date().toISOString();
  const content = [{ type: "text" as const, text: "A".repeat(31_900) },
    { type: "text" as const, text: "B".repeat(31_900) }];
  const roots = [];
  for (let index = 0; index < 64; index++) {
    const id = randomUUID();
    roots.unshift(id);
    for (const threadRootId of [null, id]) {
      group.messages.push({
        id: threadRootId === null ? id : randomUUID(),
        seq: String(++owner.seq), threadRootId, authorId: human,
        author: { kind: "human", name: "合成人员" }, content, mentions: [guest],
        deleted: false, createdAt: startedAt, origin: "user",
      });
    }
  }
  expect(Buffer.byteLength(JSON.stringify(owner))).toBeGreaterThan(8_100_000);
  const store = openCompanionSqliteStore(path.join(h.root, "state.sqlite"));
  try { store.importState(state); } finally { store.close(); }
  const sqlite = await harness(h.root, { openStorage: openSqliteModelStorage, personalMentionHistory: "accept" });
  const found: string[] = [];
  let before: string | null = null;
  do {
    sqlite.advance(1000);
    const result = await sqlite.call(indexRoute + "?limit=50" + (before ? "&before=" + before : ""));
    expect(result.status).toBe(200);
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(2 * 1024 * 1024 + 200);
    const page = result.data as unknown as Page;
    found.push(...page.threads.map(thread => thread.root.id));
    before = page.nextBefore;
  } while (before);
  expect(found).toEqual(roots);
  const mentions: string[] = [];
  before = "9999999999999999999";
  do {
    const result = await sqlite.call(`/conversations/${room}/mentions?scope=personal-unread&limit=100&before=${before}`,
      "GET", undefined, undefined, "two:a");
    expect(result.status).toBe(200);
    expect(Buffer.byteLength(JSON.stringify(result.data))).toBeLessThan(2 * 1024 * 1024 + 200);
    const page = result.data as unknown as { messages: Message[]; hasMore: boolean };
    mentions.push(...page.messages.map(m => m.id));
    const next = page.messages.at(-1)!.seq;
    expect(BigInt(next)).toBeLessThan(BigInt(before));
    before = page.hasMore ? next : null;
  } while (before);
  expect(mentions).toEqual(group.messages.filter(m => m.mentions?.includes(guest)).map(m => m.id).reverse());
});

test.each(["json", "sqlite"])("%s 编辑旧话题后重启，变更游标与索引都指向新正文，保持原顺序", async storage => {
  const { h, room, human } = await guestFixture(storage === "sqlite" ? { openStorage: initializeSqlite } : {});
  const base = `/conversations/${room}`;
  const messages = base + "/messages";
  const content = (text: string) => [{ type: "text", text }];
  const root = (await h.call(messages, "POST", {
    operationId: randomUUID(), content: content("历史主题"), mentions: [human],
  })).data;
  const original = (await h.call(messages, "POST", {
    operationId: randomUUID(), content: content("旧版正文"), threadRootId: root.id, mentions: [human],
  })).data as unknown as Message;
  const edit = { operationId: randomUUID(), content: content("修订正文"), expectedRevision: 1 };
  const route = messages + "/" + original.id;
  const receipt = await h.call(route, "PATCH", edit);
  expect(receipt.data).toEqual({ id: original.id, revision: 2 });
  const snapshot = await h.call(base + "/snapshot");
  const { historicalMutationCursor } = snapshot.data as unknown as { historicalMutationCursor: string };
  expect(historicalMutationCursor).toMatch(/^[1-9]\d*$/);
  const changes = await h.call(`/changes?scope=conversation:${room}`);
  expect(changes.data).toMatchObject({
    changes: expect.arrayContaining([expect.objectContaining({
      seq: historicalMutationCursor, type: "message.updated", entityId: original.id,
    })]),
  });
  await h.close();
  const next = await harness(h.root, storage === "sqlite" ? { openStorage: openSqliteModelStorage } : {});
  expect(await next.call(route, "PATCH", edit)).toEqual(receipt);
  expect(await next.call(base + "/snapshot")).toEqual(snapshot);
  expect((await next.call(base + "/threads?q=" + encodeURIComponent("旧版正文"))).data).toMatchObject({ threads: [] });
  expect((await next.call(base + "/threads?q=" + encodeURIComponent("修订正文"))).data).toMatchObject({
    threads: [{ root: { id: root.id }, latestReply: {
      id: original.id, seq: original.seq, content: edit.content, revision: 2,
    } }],
  });
});
