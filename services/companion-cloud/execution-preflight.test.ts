import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  chmodSync, linkSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync,
  statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "vitest";
import { externalBot } from "./externalCompanionTestHarness.ts";
import { mockAccountBridge } from "./authorizationTestHarness.ts";
import { openSqliteModelStorage } from "./modelStorage.ts";
import { openCompanionSqliteStore } from "./sqlite-store.ts";
import { readBotWorkCounts } from "./execution-preflight.ts";
import { BOT_SQLITE_FILENAME, migrateBotStorage } from "./storage-migration.ts";
import { cleanups, harness, setup } from "./testHarness.ts";

function directory() {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "olume-bot-preflight-")));
  cleanups.push(async () => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openStorage(dir: string) {
  const db = openCompanionSqliteStore(path.join(dir, BOT_SQLITE_FILENAME));
  try { db.importState({ version: 1, owners: {} }); }
  finally { db.close(); }
  return openSqliteModelStorage(dir);
}

const idle = { queued: 0, running: 0, stopping: 0, expired: 0, expiredStopping: 0, deferred: 0, due: 0 };
const cli = (dir: string, ...extra: string[]) => spawnSync(process.execPath, [
  "--no-warnings", "--import", "./apps/account-service/node_modules/tsx/dist/loader.mjs",
  "services/bot-storage-cli.ts", "work-counts", dir, ...extra,
], { encoding: "utf8", timeout: 5000, env: { ...process.env, NODE_USE_ENV_PROXY: undefined } });

test("在线 SQLite 只输出聚合计数。空闲观察后仍可能领取，停止等待回执与租约到期分别计数", async () => {
  const dir = directory();
  const clock = Date.now();
  let now = clock;
  const h = await harness(dir, { openStorage, now: () => now });
  const { bot, room } = await setup(h);
  const route = `/conversations/${room}`;
  const send = async () => {
    const response = await h.call(route + "/messages", "POST", {
      operationId: randomUUID(), content: [{ type: "text", text: "合成私有内容" }],
    });
    expect(response.status).toBe(200);
  };
  const claim = async () => (await h.call("/executions/claim", "POST", {
    operationId: randomUUID(), executorId: "worker", directRoomVersion: 1,
  }, bot)).data.execution;
  const counts = () => readBotWorkCounts(dir, now);
  expect(counts()).toEqual(idle);
  await send();
  expect(counts()).toEqual({ ...idle, queued: 1 });
  const first = await claim();
  expect(first.status).toBe("running");
  await send();
  expect(counts()).toEqual({ ...idle, queued: 1, running: 1 });
  expect(await claim()).toBeNull();
  const report = (action: string) => h.call(route + "/executions/" + first.id, "POST", {
    operationId: randomUUID(), action, executorId: "worker", epoch: first.epoch,
  }, bot);
  now += 1000;
  expect((await report("heartbeat")).status).toBe(200);
  now = clock + 60_000;
  expect(counts()).toEqual({ ...idle, queued: 1, running: 1 });
  expect((await h.call(route + "/executions/" + first.id + "/control", "POST", {
    operationId: randomUUID(), action: "stop",
  })).status).toBe(200);
  expect(counts()).toEqual({ ...idle, queued: 1, stopping: 1 });
  expect(readBotWorkCounts(dir, now + 1000)).toEqual({ ...idle, queued: 1, expiredStopping: 1 });

  const fingerprint = () => readdirSync(dir).sort().map(name => {
    const file = path.join(dir, name);
    const stat = statSync(file);
    return [name, stat.ino, stat.size, stat.mtimeMs, stat.isFile() ? readFileSync(file) : null];
  });
  expect(() => migrateBotStorage("check", dir)).toThrow(/EEXIST/);
  const before = fingerprint();
  const result = cli(dir);
  expect(result.status).toBe(2);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toEqual({ ...idle, queued: 1, stopping: 1 });
  expect(fingerprint()).toEqual(before);
  expect((await report("cancel")).status).toBe(200);
  expect(counts()).toEqual({ ...idle, queued: 1 });
  expect((await claim()).status).toBe("running");
  now += 60_000;
  expect(counts()).toEqual({ ...idle, expired: 1 });
  expect(await claim()).toBeNull();
  expect(counts()).toEqual(idle);
  await h.close();
  expect(counts()).toEqual(idle);
});

test("延期轮次尚未创建执行时也能观察到，过期不触发写入或领取", async () => {
  const dir = directory();
  const now = Date.now();
  const h = await harness(dir, { openStorage, now: () => now });
  const { bot } = await setup(h);
  const room = (await h.call("/conversations", "POST", {
    operationId: "group", kind: "group", name: "合成群", participants: [bot],
  })).data.id;
  expect((await h.call(`/conversations/${room}/messages`, "POST", {
    operationId: randomUUID(), content: [{ type: "text", text: "合成延期请求" }],
    mentions: [bot], deferExecution: true,
  })).status).toBe(200);
  expect(readBotWorkCounts(dir, now)).toEqual({ ...idle, deferred: 1 });
  expect(readBotWorkCounts(dir, now + 120_000)).toEqual({ ...idle, due: 1 });
  expect(readBotWorkCounts(dir, now)).toEqual({ ...idle, deferred: 1 });
});

test("缺库、非私有目录、链接、非目标格式或未导入时拒绝，CLI 不返回路径或错误细节", () => {
  const dir = directory();
  const file = path.join(dir, BOT_SQLITE_FILENAME);
  const read = () => readBotWorkCounts(dir);
  expect(read).toThrow();
  expect(readdirSync(dir)).toEqual([]);
  const db = openCompanionSqliteStore(file);
  db.close();
  expect(read).toThrow();
  const first = openStorage(dir);
  first.close();
  expect(read()).toEqual(idle);
  const result = cli(dir);
  expect(result.status).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(idle);
  const alias = path.join(directory(), "alias");
  symlinkSync(dir, alias);
  expect(() => readBotWorkCounts(alias)).toThrow();
  const duplicate = path.join(directory(), BOT_SQLITE_FILENAME);
  linkSync(file, duplicate);
  expect(read).toThrow();
  rmSync(duplicate);
  symlinkSync(file, duplicate);
  expect(() => readBotWorkCounts(path.dirname(duplicate))).toThrow();
  chmodSync(dir, 0o755);
  expect(read).toThrow();
  chmodSync(dir, 0o700);
  chmodSync(file, 0o644);
  expect(read).toThrow();
  chmodSync(file, 0o600);
  const raw = new DatabaseSync(file);
  try {
    raw.exec("BEGIN IMMEDIATE; UPDATE metadata SET imported=0");
    expect(read()).toEqual(idle);
    raw.exec("ROLLBACK; BEGIN EXCLUSIVE");
    expect(read).toThrow();
    raw.exec("ROLLBACK");
    expect(read()).toEqual(idle);
    raw.exec("PRAGMA user_version=2");
    expect(read).toThrow();
    raw.exec("PRAGMA user_version=1; PRAGMA application_id=0");
    expect(read).toThrow();
  } finally { raw.close(); }
  writeFileSync(file, "合成私有内容");
  for (const result of [cli(dir), cli(dir, "extra")]) {
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain(dir);
    expect(result.stderr).not.toContain("合成私有内容");
  }
});

test("授权桥尚未返回时观察为零，放行中的请求仍可在观察结束后完成领取", async () => {
  const dir = directory();
  const bridge = mockAccountBridge();
  const h = await harness(dir, { openStorage, ...bridge.options });
  const { bot, room } = await setup(h);
  let observed = false;
  bridge.beforeNextReply(async () => {
    expect(readBotWorkCounts(dir)).toEqual(idle);
    observed = true;
    const sent = await h.call(`/conversations/${room}/messages`, "POST", {
      operationId: randomUUID(), content: [{ type: "text", text: "预检之后才入队" }],
    });
    expect(sent.status).toBe(200);
  });
  const result = await h.call("/executions/claim", "POST", {
    operationId: randomUUID(), executorId: "worker", directRoomVersion: 1,
  }, bot);
  expect(observed).toBe(true);
  expect(result.data.execution.status).toBe("running");
  expect(readBotWorkCounts(dir)).toEqual({ ...idle, running: 1 });
});

test("跨房间和账户合计，遇到未知执行状态或租约索引失配不可报告空闲", async () => {
  const dir = directory();
  const h = await harness(dir, { openStorage });
  const { room } = await setup(h);
  const bot = await externalBot(h);
  const other = await h.call("/conversations", "POST", {
    operationId: "room", kind: "direct", name: "另一账户", participants: [bot], sourceId: bot,
  }, undefined, "two:a");
  for (const [id, token] of [[room, "one:a"], [other.data.id, "two:a"]]) {
    expect((await h.call(`/conversations/${id}/messages`, "POST", {
      operationId: randomUUID(), content: [{ type: "text", text: "合成消息" }],
    }, undefined, token)).status).toBe(200);
  }
  expect(readBotWorkCounts(dir)).toEqual({ ...idle, queued: 2 });
  await h.close();
  const db = new DatabaseSync(path.join(dir, BOT_SQLITE_FILENAME));
  try {
    db.exec("BEGIN; UPDATE room_rows SET payload=json_set(payload,'$.leaseUntil',json('false')) WHERE kind='executions'; COMMIT");
    expect(() => readBotWorkCounts(dir)).toThrow();
    db.exec("UPDATE room_rows SET payload=json_set(payload,'$.leaseUntil',number), number=number+1 WHERE kind='executions'");
    expect(() => readBotWorkCounts(dir)).toThrow();
    db.exec(`UPDATE room_rows SET number=number-1, payload=json_set(payload, '$.status', 'unknown')
      WHERE kind='executions'`);
    expect(() => readBotWorkCounts(dir)).toThrow();
  } finally { db.close(); }
});

test("拒绝非目标 WAL 格式，不能在目录中创建共享内存或日志", () => {
  const dir = directory();
  openStorage(dir).close();
  const db = new DatabaseSync(path.join(dir, BOT_SQLITE_FILENAME));
  try { db.exec("PRAGMA journal_mode=WAL"); }
  finally { db.close(); }
  expect(readdirSync(dir)).toEqual([BOT_SQLITE_FILENAME]);
  expect(() => readBotWorkCounts(dir)).toThrow();
  expect(readdirSync(dir)).toEqual([BOT_SQLITE_FILENAME]);
});
