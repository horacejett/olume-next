import { randomUUID } from "node:crypto";
import path from "node:path";
import { expect, test } from "vitest";
import { key, mockAccountBridge } from "./authorizationTestHarness.ts";
import { guestFixture } from "./guestTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { jsonRoomHistory, roomSearchPage, roomSearchQuery } from "./roomSearch.ts";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import type { Message } from "./state.ts";
import { harness, setup } from "./testHarness.ts";

function sqlite(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try {
    db.importState({ version: 1, owners: {} });
  } finally {
    db.close();
  }
  return openSqliteModelStorage(dir);
}

test.each(["json", "sqlite"])("%s 跨页重读时只查当前群，撤权或退群后旧游标不能续查", async (mode) => {
  const bridge = mockAccountBridge();
  const { h, room, direct, guest, bot } = await guestFixture({
    ...bridge.options,
    openStorage: mode === "sqlite" ? sqlite : undefined,
  });
  const route = "/conversations/" + room;
  const dm = "/conversations/" + direct;
  const search = "/search?q=" + encodeURIComponent("运行%_") + "&limit=1";
  const asGuest = (suffix = "") => h.call(route + search + suffix, "GET", undefined, undefined, "two:a");
  const post = async (where: string, text: string, threadRootId?: string) => {
    const result = await h.call(where + "/messages", "POST", {
      operationId: randomUUID(),
      content: [{ type: "text", text }],
      threadRootId,
    });
    expect(result.status).toBe(200);
    return result.data as unknown as Message;
  };
  const root = await post(route, "运行%_ 入口");
  const reply = await post(route, "运行%_ 线程", root.id);
  await post(route, "运行 AB");
  const secret = await post(dm, "运行%_ 私密");
  const first = await asGuest();
  expect(first.data).toMatchObject([{ id: reply.id, threadRootId: root.id }]);
  expect(bridge.calls.at(-1)).toEqual([key("one"), key("two")].sort());
  const cursor = "&before=" + reply.seq;
  await post(route, "运行%_ 翻页期间新增");
  expect((await asGuest(cursor)).data).toMatchObject([{ id: root.id }]);
  expect((await asGuest("&before=" + root.seq)).data).toEqual([]);
  expect((await h.call(dm + search)).data).toMatchObject([{ id: secret.id }]);
  expect((await h.call(dm + search, "GET", undefined, undefined, "two:a")).status).toBe(404);
  expect((await h.call(dm + search, "GET", undefined, bot, "two:a")).status).toBe(403);
  expect((await h.call(route + search, "GET", undefined, guest)).status).toBe(403);
  expect((await h.call(route + search, "GET", undefined, undefined, "three:a")).status).toBe(404);
  expect((await h.call(dm + search, "GET", undefined, bot, "one:b")).status).toBe(403);
  expect((await h.call(dm + search, "GET", undefined, bot)).status).toBe(200);
  bridge.disabled.add(key("one"));
  expect((await asGuest(cursor)).status).toBe(403);
  bridge.disabled.clear();
  bridge.disabled.add(key("two"));
  expect((await asGuest(cursor)).status).toBe(401);
  bridge.disabled.clear();
  // 授权桥返回前改变成员关系。必须在同步读取时重新检查。
  bridge.beforeNextReply(async () => {
    expect(
      (
        await h.call(
          route + "/members",
          "POST",
          {
            operationId: randomUUID(),
            actorId: guest,
            action: "leave",
          },
          undefined,
          "two:a",
        )
      ).status,
    ).toBe(200);
  });
  expect((await asGuest(cursor)).status).toBe(403);
  await h.close();
  const cold = await harness(h.root, {
    ...bridge.options,
    openStorage: mode === "sqlite" ? openSqliteModelStorage : undefined,
  });
  expect((await cold.call(route + search + cursor, "GET", undefined, undefined, "two:a")).status).toBe(403);
  expect((await cold.call(route + search + cursor)).data).toMatchObject([{ id: root.id }]);
  expect((await cold.call(dm + search)).data).toMatchObject([{ id: secret.id }]);
});

test.each(["json", "sqlite"])("%s 时间逆序回填并重试后，搜索不改变变化游标", async (mode) => {
  const h = await harness(undefined, { openStorage: mode === "sqlite" ? sqlite : undefined });
  const { room, human, bot } = await setup(h);
  const route = "/conversations/" + room;
  const upload = {
    operationId: randomUUID(),
    messages: Array.from({ length: 55 }, (_, i) => ({
      authorId: i % 2 ? human : bot,
      sourceId: "private-source-" + i,
      createdAt: new Date(50_000 - i).toISOString(),
      content: [{ type: "text", text: "øLab (.*) " + i }],
    })),
  };
  for (let attempt = 0; attempt < 2; attempt++)
    expect((await h.call(route + "/import", "POST", upload)).data).toEqual({ imported: 55 });
  const changes = "/changes?scope=conversation:" + room;
  const snapshot = await h.call(changes);
  expect(snapshot.status).toBe(200);
  const search = route + "/search?q=" + encodeURIComponent(" ØLAB (.*) ");
  const page = await h.call(search);
  expect(page.data).toHaveLength(50);
  expect(JSON.stringify(page.data)).not.toMatch(/private-source|admissionRevision|reactionActors/);
  const tail = await h.call(search + "&before=" + page.data[49]!.seq);
  expect(tail.data).toHaveLength(5);
  const history = (await h.call(route + "/messages?limit=100")).data;
  expect([page.data, tail.data].flat()).toEqual(history);
  expect((await h.call(search + "&before=0")).data).toEqual([]);
  expect((await h.call(search + "&before=9999999999999999")).data).toEqual(page.data);
  expect((await h.call(search + "&limit=1")).data).toEqual([page.data[0]]);
  expect(await h.call(changes)).toEqual(snapshot);
  expect((await h.call(search, "GET", undefined, undefined, "global:a")).status).toBe(403);
  h.revoked.add("one:a");
  expect((await h.call(search)).status).toBe(401);
});

test("输入、身份和频率检查先于扫描，不影响普通历史和话题预算", async () => {
  let scans = 0;
  let now = Math.floor(Date.now() / 10_000) * 10_000;
  const { h, room } = await guestFixture({
    now: () => now,
    openStorage(dir) {
      const store = sqlite(dir);
      const index = store.threadIndex!;
      return {
        ...store,
        threadIndex: {
          ...index,
          messagesBefore(...args) {
            scans++;
            return index.messagesBefore(...args);
          },
        },
      };
    },
  });
  const route = "/conversations/" + room;
  const base = route + "/search?";
  for (const query of [
    "",
    "q=",
    "q=%20",
    "q=%00",
    "q=" + "x".repeat(201),
    "q=a&q=b",
    "q=x&ownerId=one",
    "q=x&actorId=one",
    "q=x&limit=0",
    "q=x&limit=51",
    "q=x&limit=1.2",
    "q=x&limit=1&limit=2",
    "q=x&before=",
    "q=x&before=-1",
    "q=x&before=1e4",
    "q=x&before=12345678901234567",
  ])
    expect((await h.call(base + query)).status, query).toBe(400);
  expect((await h.call(base + "q=x", "GET", undefined, "unknown")).status).toBe(403);
  expect(scans).toBe(0);
  for (let i = 0; i < 30; i++) expect((await h.call(base + "q=" + "x".repeat(200))).status).toBe(200);
  const limited = await fetch(h.url + "/v1" + base + "q=x", { headers: { Authorization: "Bearer one:a" } });
  expect(limited.status).toBe(429);
  expect(limited.headers.get("retry-after")).toBe("10");
  expect(scans).toBe(30);
  expect((await h.call(route + "/messages")).status).toBe(200);
  expect((await h.call(route + "/threads")).status).toBe(200);
  now += 10_000;
  expect((await h.call(base + "q=x")).status).toBe(200);
});

test("搜索只匹配可见内容，排除作者、原始元数据、系统消息与已删消息", () => {
  const text = "仅检索正文";
  const source: Message = {
    id: "m",
    seq: "1",
    content: [{ type: "text", text }],
    origin: "user",
    threadRootId: null,
    authorId: "human",
    author: { kind: "human", name: text },
    deleted: false,
    createdAt: new Date().toISOString(),
  };
  const rows: Message[] = [
    source,
    { ...source, seq: "2", content: [{ type: "media", caption: text }] },
    { ...source, seq: "3", content: [{ type: "card", fallback: text }] },
    { ...source, seq: "4", content: [{ type: "card", data: { text } }] },
    { ...source, seq: "5", deleted: true },
    { ...source, seq: "6", origin: "system" },
  ];
  const query = roomSearchQuery(new URLSearchParams({ q: text }));
  expect(roomSearchPage(jsonRoomHistory(rows, query.before), query).map((m) => m.seq)).toEqual([
    "3",
    "2",
    "1",
  ]);
});

test("没有授权正本或代次不合法时拒绝新入口，旧版历史仍能读取", async () => {
  for (const readAccountAuthorization of [undefined, () => ({ active: true, generation: -1 })]) {
    const h = await harness(undefined, { readAccountAuthorization });
    const { room } = await setup(h);
    const route = "/conversations/" + room;
    expect((await h.call(route + "/search?q=test")).status).toBe(503);
    expect((await h.call(route + "/messages")).status).toBe(200);
  }
});
