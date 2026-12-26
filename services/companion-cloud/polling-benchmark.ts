// 仅使用本地合成数据，按 thread-index.test.ts 的方式经正式存储导入有效快照。
import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { createModel } from "./model.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore, readLegacyCompanionState } from "./sqlite-store.ts";
import { ownerKey } from "./sharedGroups.ts";
import type { CloudPrincipal } from "../cloud-contract.ts";

const principal: CloudPrincipal = {
  ownerId: "synthetic",
  deviceId: "a",
  sessionId: "test",
  region: "cn",
  expiresAt: Date.now() + 600_000,
};
const query = new URLSearchParams();
const ctx = { principal };
const count = Number(process.argv[2] ?? 12);
const size = Number(process.argv[3] ?? 2800);
assert(Number.isInteger(count) && count >= 1 && count <= 100);
assert(Number.isInteger(size) && size >= 1 && size <= 3000);
const roomCount = 10;
const dir = mkdtempSync(join(tmpdir(), "olume-bot-poll-"));
let model = createModel(dir, Date.now);
try {
  const bot = model.request(
    ctx,
    "/actors",
    "POST",
    { operationId: "bot", kind: "bot", externalId: "bot", name: "合成伙伴" },
    query,
  ) as { id: string };
  model.request(ctx, "/actors/" + bot.id, "PATCH", { homeDeviceId: "a", expectedHomeDeviceId: null }, query);
  for (let i = 0; i < roomCount; i++) {
    model.request(
      ctx,
      "/conversations",
      "POST",
      { operationId: randomUUID(), kind: "group", name: "合成群", participants: [bot.id] },
      query,
    );
  }
  model.close();
  const initial = readLegacyCompanionState(join(dir, "state.json"));
  const owner = initial.owners[ownerKey(principal)]!;
  const createdAt = new Date().toISOString();
  const scopes = owner.rooms.map((room) => "conversation:" + room.id);
  for (const room of owner.rooms) {
    for (let index = 0; index < 200; index++) {
      const id = randomUUID();
      const seq = String(++owner.seq);
      room.messages.push({
        id,
        seq,
        threadRootId: null,
        authorId: owner.human.id,
        author: { kind: "human", name: "合成" },
        content: [{ type: "text", text: "A".repeat(size) }],
        deleted: false,
        createdAt,
        origin: "user",
      });
      owner.changes.push({
        seq,
        scope: "conversation:" + room.id,
        type: "message.created",
        entityId: id,
        data: {},
      });
    }
  }
  owner.changes = owner.changes.slice(-2000);
  const sql = openCompanionSqliteStore(join(dir, "state.sqlite"));
  try {
    sql.importState(initial);
  } finally {
    sql.close();
  }
  const store = openSqliteModelStorage(dir);
  model = createModel(
    dir,
    Date.now,
    undefined,
    true,
    undefined,
    () => ({ active: true, generation: 1 }),
    store,
  );
  const after = String(owner.seq);
  const agent = { principal, actorId: bot.id };
  const poll = () => {
    const body = {
      operationId: randomUUID(),
      executorId: "synthetic",
      accessPolicyVersion: 1,
      directRoomVersion: 1,
      planVersion: 1,
      memberJoinedVersion: 1,
    };
    for (let i = 0; i < 2; i++) model.authorizationKeys(agent, "/executions/claim", "POST", body);
    assert.deepEqual(model.request(agent, "/executions/claim", "POST", body, query), { execution: null });
  };
  const flush = () => {
    for (const scope of scopes)
      assert.deepEqual(model.changes(ctx, scope, after), { cursor: after, changes: [] });
  };
  const register = () => {
    model.refreshProfile(ctx, {
      ownerId: principal.ownerId,
      region: "cn",
      displayName: owner.human.name,
      avatarUrl: null,
    });
    model.request(ctx, "/me", "GET", undefined, query);
    model.request(ctx, "/actors", "GET", undefined, query);
  };
  console.log({
    bytes: Buffer.byteLength(JSON.stringify(owner)),
    rooms: roomCount,
    messages: roomCount * 200,
    changes: owner.changes.length,
    count,
  });
  for (const [label, fn] of Object.entries({ flush, poll, register })) {
    fn();
    const times: number[] = [];
    const cpu = process.cpuUsage();
    for (let i = 0; i < count; i++) {
      const t = performance.now();
      fn();
      times.push(performance.now() - t);
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    times.sort((a, b) => a - b);
    const used = process.cpuUsage(cpu);
    const fmt = (n: number) => n.toFixed(2);
    console.log(
      label,
      "p50",
      fmt(times[Math.floor(count / 2)]!),
      "p95",
      fmt(times[Math.ceil(count * 0.95) - 1]!),
      "cpu/轮",
      fmt((used.user + used.system) / 1000 / count),
      "ms",
    );
  }
  // 模拟同一轮事件循环刚好有多个连接需要刷新，单独记录零延时定时器的实际等待时间。
  const start = performance.now();
  const lag = new Promise<number>((resolve) => setTimeout(() => resolve(performance.now() - start), 0));
  for (let i = 0; i < 6; i++) flush();
  console.log(
    "6 组同步刷新",
    (performance.now() - start).toFixed(2),
    "ms，定时器等待",
    (await lag).toFixed(2),
    "ms",
  );
} finally {
  model.close();
  rmSync(dir, { recursive: true, force: true });
}
