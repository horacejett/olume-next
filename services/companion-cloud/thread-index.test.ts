import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "vitest";
import { guestFixture } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import { harness } from "./testHarness.ts";
import { threadIndexPage } from "./threadIndex.ts";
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

test("话题投影忽略已删除的根和回复", () => {
  const first: Message = {
    id: "root-1", seq: "1", threadRootId: null, authorId: "other",
    author: { kind: "human", name: "他人" }, content: [{ type: "text", text: "测试" }],
    createdAt: "2026-12-08T00:00:00.000Z", deleted: false, origin: "user",
  };
  const deleted = { ...first, id: "root-2", seq: "2", deleted: true };
  const messages = [
    first, deleted,
    { ...first, id: "reply-1", seq: "3", threadRootId: first.id },
    { ...first, id: "reply-2", seq: "4", threadRootId: first.id, deleted: true },
    { ...first, id: "reply-3", seq: "5", threadRootId: deleted.id },
  ];
  expect(threadIndexPage({ messages, reads: {} }, "reader", new URLSearchParams(), m => m.id)).toMatchObject({
    threads: [{ root: first.id, replyCount: 1, lastReplySeq: "3", latestReply: "reply-1" }],
  });
});
