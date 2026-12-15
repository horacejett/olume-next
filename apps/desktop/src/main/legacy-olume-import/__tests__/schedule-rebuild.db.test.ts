/** BDD：真实业务入口、生产 Scheduler/存储、磁盘 SQLite；故障/重启/owner 围栏不派发任务。 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { Scheduler, type CreateScheduleInput } from '@cindy/maker-scheduler';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as schema from '../../localDb/schema.js';
import { DrizzleScheduleStorage, type SchedulerDrizzleDb } from '../../scheduler-host/storage.js';
import { LegacyImportController } from '../controller.js';
import { ImportFailure } from '../errors.js';
import type { ImportScope } from '../jobs.js';
import type { LegacyScheduleDraft } from '../../../shared/legacyOlumeSchedules.js';
import { SCHEDULER_DDL } from './schedulerFixture.js';

let root: string;
let source: string;
let now: number;
let generation: number;
let owner: string;
const fire = vi.fn(async () => ({ sessionId: '' }));
const notify = vi.fn();
const runtimes: ReturnType<typeof openRuntime>[] = [];
function openRuntime() {
  const filename = path.join(root, owner + '.sqlite');
  const exists = fs.existsSync(filename);
  const sqlite = new Database(filename);
  sqlite.pragma('foreign_keys = ON');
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
  return { sqlite, storage, scheduler };
}
let runtime: ReturnType<typeof openRuntime>;
let controller: LegacyImportController;
const input: CreateScheduleInput = {
  name: 'new task',
  prompt: 'new prompt',
  kind: 'cron',
  cronExpr: '0 9 31 * *',
  timezone: 'UTC',
  recurring: true,
  manual: false,
  executionMode: 'agent',
  agentKind: 'pi',
  model: 'new-model',
  providerId: 'new-provider',
  workspaceKind: 'dialogue',
  useWorktree: false,
  persistentSession: false,
  silentWhenIdle: false,
  notify: { desktop: true, feishu: true, wecomGroup: false },
};
function capture(): ImportScope {
  const epoch = generation;
  const assertCurrent = () => {
    if (epoch !== generation) throw new ImportFailure('OWNER_CHANGED');
  };
  const forbidden = () => {
    throw new Error('不应创建会话、访问媒体或旧数据库');
  };
  return {
    key: owner,
    journalRoot: path.join(root, owner),
    assertCurrent,
    assertSourceIsolated: assertCurrent,
    db: { queryOne: forbidden, exec: forbidden, tx: forbidden },
    workspace: forbidden,
    ingest: forbidden,
    removeRefs: forbidden,
    changed: forbidden,
    lock: async (_id, task) => {
      assertCurrent();
      return task();
    },
  };
}
function restartController() {
  controller = new LegacyImportController({
    capture,
    choose: async () => source,
    export: async () => {},
    schedules: async () => runtime,
  });
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-rebuild-')));
  source = path.join(root, 'copy');
  fs.mkdirSync(source);
  fs.writeFileSync(
    path.join(source, 'automations.json'),
    JSON.stringify({
      version: 4,
      automations: [
        {
          id: 'old',
          name: 'old task',
          prompt: 'old prompt',
          createdAt: 1,
          active: true,
          scheduleType: 'monthly',
          timeOfDay: '09:00',
          dayOfMonth: 31,
          sessionMode: 'daily',
          channelId: 'never-copy',
          modelId: 'never-copy',
          workspaceId: '/never-copy',
          lastSessionId: 'never-copy',
        },
      ],
    }),
  );
  now = Date.parse('2026-01-31T08:59:00Z');
  generation = 1;
  owner = 'a';
  fire.mockClear();
  notify.mockClear();
  runtime = openRuntime();
  runtimes.push(runtime);
  restartController();
});
afterEach(async () => {
  for (const item of runtimes.splice(0)) {
    await item.scheduler.stop();
    if (item.sqlite.open) item.sqlite.close();
  }
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});
async function draft(timezone = 'UTC'): Promise<LegacyScheduleDraft> {
  const choice = await controller.handle(1, { action: 'choose' });
  if (!choice.ok) throw new Error('choose');
  const scan = await controller.handle(1, { action: 'scan', token: choice.token });
  if (!scan.ok || !scan.preview) throw new Error('scan');
  const imported = await controller.handle(1, {
    action: 'import-schedule',
    token: choice.token,
    key: scan.preview.schedules[0]!.key,
    timezone,
  });
  if (!imported.ok || !imported.scheduleDrafts?.[0]) throw new Error('import');
  return imported.scheduleDrafts[0];
}
async function latest() {
  const result = await controller.handle(1, { action: 'list-schedules' });
  if (!result.ok || !result.scheduleDrafts?.[0]) throw new Error('list');
  return result.scheduleDrafts[0];
}
function create(value: LegacyScheduleDraft, overrides: Record<string, unknown> = {}) {
  return controller.handle(1, {
    action: 'rebuild-schedule',
    id: value.id,
    revision: value.revision,
    input,
    reviewed: true,
    ...overrides,
  });
}
function change(value: LegacyScheduleDraft, action: 'recover-schedule' | 'undo-rebuilt-schedule') {
  return controller.handle(1, { action, id: value.id, revision: value.revision });
}
async function assertQuiet() {
  now += 366 * 86_400_000;
  await runtime.scheduler.tick();
  expect(await runtime.storage.listActive()).toEqual([]);
  expect(fire).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
}

it('Given 旧 daily 草稿 When 明确配置重建、重复请求、磁盘重启 Then 首次暂停且仅一条，不继承旧环境', async () => {
  const original = fs.readFileSync(path.join(source, 'automations.json'));
  const value = await draft();
  expect(value.review.reasons).toContain('dailySession');
  runtime.sqlite.exec(`CREATE TRIGGER reject_active_import BEFORE INSERT ON schedules
    WHEN NEW.status != 'paused' OR NEW.next_fire_at IS NOT NULL BEGIN SELECT RAISE(ABORT, 'must insert paused'); END`);
  await runtime.scheduler.start();
  const first = await create(value);
  expect(first.ok).toBe(true);
  expect(await create(value)).toEqual(first);
  expect(await runtime.scheduler.list()).toHaveLength(1);
  const saved = (await runtime.scheduler.list())[0]!;
  expect(saved).toMatchObject({
    ...input,
    notify: { desktop: true, feishu: true },
    status: 'paused',
  });
  expect(JSON.stringify(saved)).not.toContain('never-copy');
  await runtime.scheduler.stop();
  runtime.sqlite.close();
  runtime = openRuntime();
  runtimes.push(runtime);
  restartController();
  await runtime.scheduler.start();
  expect((await latest()).rebuild?.state).toBe('created');
  await assertQuiet();
  expect(fs.readFileSync(path.join(source, 'automations.json'))).toEqual(original);
});

it('Given INSERT 已成功但回执丢失 When 重启恢复与原请求重试 Then 确认原行且不重复创建', async () => {
  const value = await draft();
  const insert = runtime.storage.insert.bind(runtime.storage);
  vi.spyOn(runtime.storage, 'insert').mockImplementationOnce(async (schedule) => {
    await insert(schedule);
    throw new Error('ACK_LOST');
  });
  expect(await create(value)).toMatchObject({ ok: false });
  expect((await latest()).rebuild?.state).toBe('preparing');
  runtime.sqlite.close();
  runtime = openRuntime();
  runtimes.push(runtime);
  restartController();
  await runtime.scheduler.start();
  expect(await change(await latest(), 'recover-schedule')).toMatchObject({ ok: true });
  expect(await create(value)).toMatchObject({ ok: true });
  expect(await runtime.scheduler.list()).toHaveLength(1);
  await assertQuiet();
});

it('Given 保存了预提交记录但 SQL 失败 When 重试/恢复 Then 不猜测或复活；显式撤销仅封存记录', async () => {
  const value = await draft();
  vi.spyOn(runtime.storage, 'insert').mockRejectedValueOnce(new Error('SQL_FAILED'));
  expect(await create(value)).toMatchObject({ ok: false });
  expect(await create(value)).toEqual({ ok: false, code: 'TARGET_CHANGED' });
  expect(await change(await latest(), 'recover-schedule')).toEqual({
    ok: false,
    code: 'TARGET_CHANGED',
  });
  expect(await change(await latest(), 'undo-rebuilt-schedule')).toMatchObject({ ok: true });
  expect((await latest()).rebuild?.state).toBe('undone');
  expect(await create(value)).toMatchObject({ ok: false });
  await assertQuiet();
});

it('Given 原子撤销后回执丢失 When 重试 Then 完成墓碑且绝不重建', async () => {
  await create(await draft());
  const value = await latest();
  const remove = runtime.storage.deletePausedUnchanged.bind(runtime.storage);
  vi.spyOn(runtime.storage, 'deletePausedUnchanged').mockImplementationOnce(async (expected) => {
    await remove(expected);
    throw new Error('ACK_LOST');
  });
  expect(await change(value, 'undo-rebuilt-schedule')).toMatchObject({ ok: false });
  expect(await change(value, 'undo-rebuilt-schedule')).toMatchObject({ ok: true });
  expect(await runtime.scheduler.list()).toEqual([]);
  await assertQuiet();
});

it('重建后只变更执行设备，重开后恢复和撤销均保留用户的暂停任务', async () => {
  expect(await create(await draft())).toMatchObject({ ok: true });
  const receipt = await latest();
  const id = receipt.rebuild!.scheduleId;
  // 仅修改 0131 新列，不依赖 updated_at 或其他字段触发冲突。
  runtime.sqlite.prepare('UPDATE schedules SET agent_device_id = ? WHERE id = ?').run('device-b', id);
  runtime.sqlite.close();
  runtime = openRuntime();
  runtimes.push(runtime);
  restartController();

  for (const action of ['recover-schedule', 'undo-rebuilt-schedule'] as const) {
    expect(await change(receipt, action)).toEqual({ ok: false, code: 'TARGET_CHANGED' });
  }
  expect(await runtime.scheduler.get(id)).toMatchObject({ agentDeviceId: 'device-b', status: 'paused' });
  await assertQuiet();
});

it.each(['edit', 'resume', 'run', 'delete'] as const)(
  'Given 用户已 %s When 恢复/撤销 Then 不覆盖用户状态',
  async (operation) => {
    const value = await draft();
    await create(value);
    const receipt = await latest();
    const id = receipt.rebuild!.scheduleId;
    if (operation === 'edit') await runtime.scheduler.update(id, { name: 'user edit' });
    if (operation === 'resume') await runtime.scheduler.resume(id);
    if (operation === 'run') await runtime.scheduler.runNow(id);
    if (operation === 'delete') await runtime.scheduler.delete(id);
    expect(await change(receipt, 'recover-schedule')).toEqual({
      ok: false,
      code: 'TARGET_CHANGED',
    });
    const undone = await change(receipt, 'undo-rebuilt-schedule');
    expect(undone.ok).toBe(operation === 'delete');
    expect(await runtime.scheduler.get(id)).toEqual(
      operation === 'delete' ? null : expect.any(Object),
    );
    if (operation !== 'run') {
      expect(fire).not.toHaveBeenCalled();
      expect(notify).not.toHaveBeenCalled();
    }
  },
);

it('Given 撤销的读取与 SQL 间用户启用 When CAS 删除 Then 拒绝且不删除活动任务', async () => {
  await create(await draft());
  const value = await latest();
  const remove = runtime.storage.deletePausedUnchanged.bind(runtime.storage);
  vi.spyOn(runtime.storage, 'deletePausedUnchanged').mockImplementationOnce(async (expected) => {
    await runtime.storage.update(expected.id, { status: 'active', updatedAt: now + 1 });
    return remove(expected);
  });
  expect(await change(value, 'undo-rebuilt-schedule')).toEqual({
    ok: false,
    code: 'TARGET_CHANGED',
  });
  expect((await runtime.scheduler.get(value.rebuild!.scheduleId))?.status).toBe('active');
});

it('Given 用户手动运行尚在加载配置 When 请求撤销 Then 保留任务让该人工操作完成', async () => {
  await create(await draft());
  const value = await latest();
  const id = value.rebuild!.scheduleId;
  const get = runtime.storage.get.bind(runtime.storage);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(runtime.storage, 'get').mockImplementationOnce(async (key) => {
    await gate;
    return get(key);
  });
  const manual = runtime.scheduler.runNow(id);
  expect(await change(value, 'undo-rebuilt-schedule')).toEqual({
    ok: false,
    code: 'TARGET_CHANGED',
  });
  release();
  await manual;
  expect(await runtime.scheduler.get(id)).not.toBeNull();
  expect(fire).toHaveBeenCalledTimes(1);
});

it('Given owner 在 INSERT 后 A→B→A When 原请求返回 Then 拒绝旧回执，原 owner 可恢复同一暂停任务', async () => {
  const value = await draft();
  const insert = runtime.storage.insert.bind(runtime.storage);
  vi.spyOn(runtime.storage, 'insert').mockImplementationOnce(async (schedule) => {
    const saved = await insert(schedule);
    owner = 'b';
    generation++;
    const other = openRuntime();
    runtimes.push(other);
    await other.scheduler.start();
    await other.scheduler.tick();
    expect(await other.scheduler.list()).toEqual([]);
    owner = 'a';
    generation++;
    return saved;
  });
  expect(await create(value)).toEqual({ ok: false, code: 'OWNER_CHANGED' });
  expect(await change(await latest(), 'recover-schedule')).toMatchObject({ ok: true });
  await assertQuiet();
});

it('Given 地区 DST 规则 When 尝试绕过 UI 重建 Then Main 拒绝，零正式行', async () => {
  const value = await draft('America/New_York');
  expect(await create(value, { input: { ...input, timezone: 'America/New_York' } })).toEqual({
    ok: false,
    code: 'INVALID_REQUEST',
  });
  expect(await runtime.scheduler.list()).toEqual([]);
});

it.each([
  { reviewed: false },
  { input: { ...input, cronExpr: '* * * * *' } },
  { input: { ...input, model: '' } },
  { input: { ...input, status: 'active' } },
  { input: { ...input, targetSessionId: 'old-session' } },
  { input: { ...input, preRunHook: { command: 'echo no' } } },
  { input: { ...input, executionMode: 'script' } },
  { input: { ...input, notify: { desktop: true, feishu: true } } },
])('Given 非白名单或未核对输入 %j When 调用入口 Then 拒绝且不创建', async (override) => {
  expect(await create(await draft(), override)).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  expect(await runtime.scheduler.list()).toEqual([]);
  await assertQuiet();
});
