/**
 * BDD：真实 LegacyImportController、Scheduler、DrizzleScheduleStorage、磁盘 SQLite。
 * 缺口：纯文件测试不能证明启动/tick/runNow 不把草稿视为可执行调度。
 * 最小输入：一条 monthly、过去 once；虚拟时钟跨月/重启/owner A→B→A。
 * tier：db；runner/通知外部副作用用 spy，先正向控制证明时钟能触发，再验证导入零调用。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { Scheduler } from '@cindy/maker-scheduler';
import { expect, it, vi } from 'vitest';
import * as schema from '../../localDb/schema.js';
import { DrizzleScheduleStorage, type SchedulerDrizzleDb } from '../../scheduler-host/storage.js';
import { LegacyImportController } from '../controller.js';
import { ImportFailure } from '../errors.js';
import type { ImportScope } from '../jobs.js';
import { SCHEDULER_DDL } from './schedulerFixture.js';

it('真实调度存储启动、导入、重启与 owner 切换后，草稿触发和通知均为零', async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-schedule-db-')));
  const source = path.join(root, 'copy');
  fs.mkdirSync(source);
  fs.writeFileSync(
    path.join(source, 'automations.json'),
    JSON.stringify({
      version: 4,
      automations: [
        {
          id: 'monthly',
          name: '合成月末',
          prompt: 'fixture',
          createdAt: 1,
          active: true,
          scheduleType: 'monthly',
          timeOfDay: '09:00',
          dayOfMonth: 31,
          sessionMode: 'reuse',
        },
        {
          id: 'once',
          name: '合成过期',
          prompt: 'fixture',
          createdAt: 1,
          active: true,
          scheduleType: 'once',
          scheduledAt: 1000,
          sessionMode: 'reuse',
        },
      ],
    }),
  );
  let now = Date.parse('2026-01-31T09:30:00Z');
  let generation = 1;
  let owner = 'owner-a';
  const notification = vi.fn(async () => {});
  const fire = vi.fn(async () => {
    await notification();
    return { sessionId: '' };
  });
  const openRuntime = () => {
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
      notifyForcedFailure: notification,
    });
    return { sqlite, storage, scheduler };
  };
  let runtime = openRuntime();
  const forbidden = () => {
    throw Error('草稿不可调用任务、媒体或数据库写入');
  };
  const capture = (): ImportScope => {
    const captured = generation;
    const assertCurrent = () => {
      if (captured !== generation) throw new ImportFailure('OWNER_CHANGED');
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
  };
  const controller = new LegacyImportController({
    capture,
    choose: async () => source,
    export: async () => {},
  });
  try {
    await runtime.scheduler.start();
    // 正向控制：真实 create 的默认 active 和每分钟时钟都能工作。
    const control = await runtime.scheduler.create({
      name: 'control',
      prompt: 'synthetic',
      kind: 'cron',
      cronExpr: '* * * * *',
      timezone: 'UTC',
      recurring: true,
      agentKind: 'pi',
      useWorktree: false,
      notify: { desktop: true, feishu: true },
    });
    expect(control.status).toBe('active');
    now = Date.parse('2026-01-31T09:31:00Z');
    await runtime.scheduler.tick();
    await vi.waitFor(async () =>
      expect((await runtime.storage.listRuns(control.id))[0]?.status).toBe('success'),
    );
    expect(notification).toHaveBeenCalledTimes(1);
    await runtime.scheduler.delete(control.id);
    fire.mockClear();
    notification.mockClear();

    const selected = await controller.handle(1, { action: 'choose' });
    if (!selected.ok || !selected.token) throw Error('choose failed');
    const token = selected.token;
    expect((await controller.handle(1, { action: 'scan', token })).ok).toBe(true);
    const imported = await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    });
    if (!imported.ok || !imported.scheduleDrafts) throw Error('import failed');
    const draft = imported.scheduleDrafts[0];
    expect(
      (
        await controller.handle(1, {
          action: 'import-schedule',
          token,
          key: 'automation:2',
          timezone: 'UTC',
        })
      ).ok,
    ).toBe(true);
    expect(await runtime.storage.list()).toEqual([]);
    await expect(runtime.scheduler.runNow(draft.id)).rejects.toThrow();
    for (const date of ['2026-02-28T09:00:00Z', '2026-03-31T09:00:00Z', '2027-01-01T00:00:00Z']) {
      now = Date.parse(date);
      await runtime.scheduler.tick();
    }
    for (const nextOwner of ['owner-a', 'owner-b', 'owner-a']) {
      await runtime.scheduler.stop();
      runtime.sqlite.close();
      controller.reset();
      generation++;
      owner = nextOwner;
      runtime = openRuntime();
      await runtime.scheduler.start();
      await runtime.scheduler.tick();
      const listed = await controller.handle(1, { action: 'list-schedules' });
      if (!listed.ok) throw Error('list failed');
      expect(listed.scheduleDrafts).toHaveLength(owner === 'owner-a' ? 2 : 0);
      expect(await runtime.storage.list()).toEqual([]);
      expect(runtime.sqlite.prepare('SELECT count(*) n FROM schedule_runs').get()).toEqual({
        n: 0,
      });
    }
    expect(fire).not.toHaveBeenCalled();
    expect(notification).not.toHaveBeenCalled();

    // 验证可转换月末规则确实由目标引擎处理；只在合成测试中提供新的运行环境。
    now = Date.parse('2026-01-31T09:30:00Z');
    const timing = draft.review.timing;
    if (!timing || !('cronExpr' in timing)) throw Error('missing timing');
    const monthly = await runtime.scheduler.create({
      name: 'control monthly',
      prompt: 'synthetic',
      kind: 'cron',
      ...timing,
      timezone: 'UTC',
      recurring: true,
      agentKind: 'pi',
      useWorktree: false,
      notify: { desktop: false, feishu: false },
    });
    expect(monthly.nextFireAt).toBe(Date.parse('2026-02-28T09:00:00Z'));
    await runtime.scheduler.delete(monthly.id);
  } finally {
    await runtime.scheduler.stop();
    runtime.sqlite.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});
