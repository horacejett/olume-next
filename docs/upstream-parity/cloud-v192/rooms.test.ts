import { expect, test, vi } from "vitest";
import {
  createCompanionCloudHistoryCallbacks,
  buildLocalCloudMessageMatcher,
  mergeHistoryMessagesWithCloud,
} from "./history.ts";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { harness, setup, cleanups } from "../../../services/companion-cloud/testHarness.ts";
import { openSqliteModelStorage } from "../../../services/companion-cloud/modelStorage.ts";
import { openCompanionSqliteStore } from "../../../services/companion-cloud/sqlite-store.ts";
import { harness as baseline } from "./services/companion-cloud/testHarness.ts";
import { openSqliteModelStorage as legacyStorage } from "./services/companion-cloud/modelStorage.ts";
import { memoryState, startCompanionCloud, createCompanionHomeRegistry, rejection } from "./host.ts";
import type { CompanionRuntimeActor } from "./original/runtime.ts";

function sqlite(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, "state.sqlite"));
  try {
    db.importState({ version: 1, owners: {} });
  } finally {
    db.close();
  }
  return openSqliteModelStorage(dir);
}

// 公开 #20305 的 runtime、mirror.ensureRoom 和 room 扫描器直接连本地 HTTP。
test.each(["json", "sqlite"])("%s v192 本机与异机读取同一房间，分页不因历史回填或重启漂移", async (mode) => {
  const h = await harness(undefined, { openStorage: mode === "sqlite" ? sqlite : undefined });
  const { bot, human, room } = await setup(h);
  const external = "local-bot";
  const route = "/conversations/" + room;
  const actors = (await h.call("/actors")).data as unknown as CompanionRuntimeActor[];
  const calls: string[] = [];
  let off = false;
  let service = h;
  const client = (selfDeviceId: string) => {
    const { state } = memoryState();
    const runtime = startCompanionCloud({
      api: async <T>(route: string, method = "GET", body?: unknown, actor?: string) => {
        calls.push(route);
        const res = await service.call(route, method, body, actor, "one:" + selfDeviceId);
        if (res.status >= 400) throw rejection(res.status, res.data.error.code);
        return res.data as T;
      },
      endpoint: h.url,
      humanActorId: human,
      selfDeviceId,
      actors: () => actors,
      bots: () => [],
      current: () => true,
      initialKick: false,
      cloudSync: { read: () => ({ off }), set: () => {}, offIds: () => (off ? [external] : []) },
      host: {
        homes: createCompanionHomeRegistry(),
        openState: () => state,
        readValues: async () => [],
        canonicalSession: async () => null,
        rowsAfter: async () => [],
        latestRows: async () => [],
        deliverToCanonical: async () => ({ ok: true as const }),
      },
    });
    cleanups.push(async () => runtime.dispose());
    return runtime;
  };
  const own = client("a"),
    other = client("b");
  async function upload(start: number, count: number) {
    const messages = Array.from({ length: count }, (_, index) => {
      const i = index + start;
      return {
        sourceId: "synthetic-" + i,
        authorId: i === 0 ? human : bot,
        content: [{ type: "text", text: "Coffee & 伙伴 " + i }],
        createdAt: new Date(i === 0 ? 99999 : 1000 + i).toISOString(),
      };
    });
    expect((await h.call(route + "/import", "POST", { operationId: randomUUID(), messages })).data).toEqual({
      imported: count,
    });
  }
  await upload(0, 100);
  await upload(100, 1);
  const found = await own.searchOwnRoom(external, "coffee & 伙伴", { roles: ["user"] });
  expect(found).toMatchObject({
    failed: [],
    incomplete: false,
    hits: [{ text: "Coffee & 伙伴 0", role: "user" }],
  });
  expect(calls.filter((c) => c.startsWith(route + "/search?"))).toHaveLength(3);
  expect((await other.searchOtherRooms("伙伴", { teammateId: external })).hits).toHaveLength(101);
  expect((await other.searchOtherRooms("伙伴", { excludeBotId: external })).hits).toEqual([]);
  const [a, b] = await Promise.all([own.readOwnRoomHistory(external), own.readOwnRoomHistory(external)]);
  expect(a).toEqual(b);
  if (!a || a.failed) throw Error("未读取完整房间");
  expect(a.messages).toHaveLength(101);
  expect(a.messages.at(-1)?.id).toEqual(found?.hits[0]?.messageId);
  // 用实际房间 ID 和 seq 进入上游的本地去重、混合排序和翻页函数。
  const mirrored = a.messages.at(-1)!;
  const matcher = buildLocalCloudMessageMatcher([
    { clientId: "cloud-history:" + mirrored.id, role: mirrored.role, createdAt: mirrored.createdAt },
  ]);
  const cloudMessages = a.messages
    .filter((message) => !matcher.has(message))
    .map((message) => ({
      message,
      session: { id: "fixture", title: "fixture", workingDir: null, agentKind: "pi" },
    }));
  const merge = (cursor: { id: string; createdAt: number } | null) =>
    mergeHistoryMessagesWithCloud({
      localPage: { items: [], hasMore: false, nextCursor: null },
      cloudMessages,
      filter: { cursor, order: "desc", limit: 50, roles: null, fromMs: null, toMs: null },
      cloudIncomplete: false,
      cloudFailed: [],
    }).page;
  const firstPage = merge(null);
  expect(firstPage.nextCursor?.id).toMatch(/^cloud:[0-9]{20}:/);
  const secondPage = merge(firstPage.nextCursor);
  expect(secondPage.hasMore).toBe(false);
  expect([...firstPage.items, ...secondPage.items].map((item) => item.id)).toEqual(
    cloudMessages.reverse().map(({ message }) => "cloud:" + message.id),
  );
  expect(calls.filter((c) => c.startsWith(route + "/messages?"))).toHaveLength(2);
  await upload(101, 1);
  const cold = client("a");
  expect(await cold.readOwnRoomHistory(external, a.snapshotBefore)).toEqual(a);
  expect((await cold.readOwnRoomHistory(external))?.messages).toHaveLength(102);
  off = true;
  const before = calls.length;
  expect(await own.searchOwnRoom(external, "伙伴")).toBeNull();
  expect(await own.readOwnRoomHistory(external)).toBeNull();
  expect(calls).toHaveLength(before);
  off = false;
  await h.close();
  service = await baseline(h.root, { openStorage: mode === "sqlite" ? legacyStorage : undefined });
  expect(await own.searchOwnRoom(external, "伙伴")).toMatchObject({
    hits: [],
    failed: [{ code: "UNSUPPORTED_CAPABILITY" }],
  });
  expect((await client("a").readOwnRoomHistory(external))?.messages).toHaveLength(102);
  const added = await service.call(route + "/messages", "POST", {
    operationId: randomUUID(),
    content: [{ type: "text", text: "rollback" }],
  });
  expect(added.status).toBe(200);
  await service.close();
  service = await harness(h.root, { openStorage: mode === "sqlite" ? openSqliteModelStorage : undefined });
  expect(await own.searchOwnRoom(external, "rollback")).toMatchObject({
    hits: [{ messageId: added.data.id }],
    failed: [],
    incomplete: false,
  });
  expect(await client("a").readOwnRoomHistory(external, a.snapshotBefore)).toEqual(a);
});

test("v192 宿主将共享任务访客拦在云查询前，不能借房间游标回读", async () => {
  const getRuntime = vi.fn(() => {
    throw Error("不得接入主人云端");
  });
  const db = {};
  const callbacks = createCompanionCloudHistoryCallbacks({
    getRuntime,
    getDb: () => db,
    isScopeCurrent: () => true,
    isCallerBlocked: () => true,
  });
  const args = { callerSessionId: "guest", roles: ["user"], workdir: null, agentKind: null, cursor: null };
  expect(await callbacks.searchCompanionRooms({ ...args, query: "private" })).toBeNull();
  const local = { ok: true, page: { items: [], hasMore: false, nextCursor: null } };
  const base = vi.fn(async () => local);
  const read = callbacks.wrapGetMessages(base);
  expect(await read(args)).toEqual(local);
  const cursor = { id: "room-order:100:" + "0".repeat(64) + ":id", createdAt: 1 };
  expect(await read({ ...args, cursor })).toMatchObject({ ok: false, errorCode: "INVALID_ARGS" });
  expect(base).toHaveBeenCalledTimes(1);
  expect(getRuntime).not.toHaveBeenCalled();
});
