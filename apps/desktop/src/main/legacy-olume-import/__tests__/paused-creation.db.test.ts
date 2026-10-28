/**
 * 原子暂停创建的存储合同：生产 Scheduler + DrizzleScheduleStorage + 磁盘 SQLite。
 * 虚拟时钟推进、提交回执丢失、重开数据库和 owner 切换均不派发 Agent/通知。
 * 这里只验证通用创建能力；草稿转换的语义与实际入口另行验收。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { Scheduler, type CreateScheduleInput, type Schedule } from '@cindy/maker-scheduler';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as schema from '../../localDb/schema.js';
import { DrizzleScheduleStorage, type SchedulerDrizzleDb } from '../../scheduler-host/storage.js';
import { SCHEDULER_DDL } from './schedulerFixture.js';

const input: CreateScheduleInput = {
  name: '合成暂停任务',
  prompt: 'synthetic task',
  kind: 'cron',
  cronExpr: '0 9 31 * *',
  timezone: 'UTC',
  recurring: true,
  agentKind: 'pi',
  model: 'synthetic-model',
  workspaceKind: 'dialogue',
  useWorktree: false,
  notify: { desktop: true, feishu: true },
};
let root: string;
let now: number;
let owner: string;
let generation: number;
const fire = vi.fn(async () => ({ sessionId: '' }));
const notify = vi.fn();
const runtimes: Array<{ scheduler: Scheduler; sqlite: Database.Database }> = [];

function openRuntime() {
  const filename = path.join(root, `${owner}.sqlite`);
  const exists = fs.existsSync(filename);
  const sqlite = new Database(filename);
  if (!exists) for (const sql of SCHEDULER_DDL) sqlite.exec(sql);
  const db = drizzle(sqlite, { schema }) as SchedulerDrizzleDb;
  const storage = new DrizzleScheduleStorage(() => db);
  const scheduler = new Scheduler({
    storage,
    runner: { fire },
    clock: { now: () => now },
    tickIntervalMs: 100_000_000,
    notifyForcedFailure: notify,
  });
  scheduler.on('fired', notify);
  const runtime = { scheduler, storage, sqlite };
  runtimes.push(runtime);
  return runtime;
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-paused-create-')));
  now = Date.parse('2026-01-31T08:59:00Z');
  owner = 'owner-a';
  generation = 1;
  fire.mockClear();
  notify.mockClear();
});
afterEach(async () => {
  for (const { scheduler, sqlite } of runtimes.splice(0)) {
    await scheduler.stop();
    if (sqlite.open) sqlite.close();
  }
  fs.rmSync(root, { recursive: true, force: true });
});

it('Given 正式创建为暂停 When INSERT、跨月 tick 与磁盘重开 Then 从未活动或通知；人工恢复后才执行', async () => {
  const runtime = openRuntime();
  // SQL 触发器验证首次落库，而不是只检查 create 返回前被 pause 修正后的终态。
  runtime.sqlite.exec(`CREATE TRIGGER reject_active_import BEFORE INSERT ON schedules
    WHEN NEW.id = 'paused-task' AND (NEW.status != 'paused' OR NEW.next_fire_at IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'must insert paused'); END`);
  await runtime.scheduler.start();
  const saved = await runtime.scheduler.create(input, {
    initialStatus: 'paused',
    id: 'paused-task',
  });
  expect(saved.status).toBe('paused');
  now = Date.parse('2026-02-28T09:01:00Z');
  await runtime.scheduler.tick();
  await runtime.scheduler.stop();
  runtime.sqlite.close();
  const restored = openRuntime();
  await restored.scheduler.start();
  now = Date.parse('2026-03-31T09:01:00Z');
  await restored.scheduler.tick();
  expect(await restored.storage.listActive()).toEqual([]);
  expect(await restored.storage.listRuns(saved.id)).toEqual([]);
  expect(fire).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();

  // 正向控制：既有人工恢复入口正常，时钟和 runner spy 并非被整体禁用。
  await restored.scheduler.resume(saved.id);
  now = Date.parse('2026-04-30T09:00:01Z');
  await restored.scheduler.tick();
  await vi.waitFor(() => expect(fire).toHaveBeenCalledTimes(1));
});

it('Given 提交后回执丢失 When 重开并按预存快照确认 Then 仍为同一暂停记录，重复 ID 不产生第二条', async () => {
  const runtime = openRuntime();
  let expected: Readonly<Schedule> | undefined;
  const insert = runtime.storage.insert.bind(runtime.storage);
  vi.spyOn(runtime.storage, 'insert').mockImplementationOnce(async (schedule) => {
    await insert(schedule);
    throw new Error('ACK_LOST');
  });
  await expect(
    runtime.scheduler.create(input, {
      initialStatus: 'paused',
      id: 'ack-lost',
      beforeInsert: (schedule) => {
        expected = { ...schedule };
      },
    }),
  ).rejects.toThrow('ACK_LOST');
  runtime.sqlite.close();
  const restored = openRuntime();
  await restored.scheduler.start();
  expect(await restored.scheduler.get('ack-lost')).toMatchObject(expected!);
  await expect(
    restored.scheduler.create(input, { initialStatus: 'paused', id: 'ack-lost' }),
  ).rejects.toThrow(/UNIQUE/);
  expect(await restored.scheduler.list()).toHaveLength(1);
  now += 365 * 86_400_000;
  await restored.scheduler.tick();
  expect(fire).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});

it('Given 创建前 owner A→B→A When 快照 await 返回 Then 拒绝旧请求且两边数据库零创建', async () => {
  const runtime = openRuntime();
  const captured = generation;
  const assertCurrent = () => {
    if (captured !== generation) throw new Error('OWNER_CHANGED');
  };
  await expect(
    runtime.scheduler.create(input, {
      initialStatus: 'paused',
      id: 'old-owner',
      assertCurrent,
      beforeInsert: async () => {
        owner = 'owner-b';
        generation++;
        const other = openRuntime();
        await other.scheduler.start();
        await other.scheduler.tick();
        expect(await other.scheduler.list()).toEqual([]);
        owner = 'owner-a';
        generation++;
      },
    }),
  ).rejects.toThrow('OWNER_CHANGED');
  expect(await runtime.scheduler.list()).toEqual([]);
  expect(fire).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
});
