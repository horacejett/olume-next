/**
 * BDD：生产 controller → 只读副本 → 原子草稿；旧任务不得进入 scheduler。
 * 缺口：Provider/Chat 测试不覆盖旧调度语义、显式时区、次数与每日复用。
 * 最小输入：两个同名不同 ID 的规则与一个已过期 once。unit，真实临时文件、无网络。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, Hash } from 'node:crypto';
import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { LegacyImportController } from '../controller.js';
import { ReadOnlySource, resolveLimits } from '../reader.js';
import { prepareSchedules } from '../schedule-plan.js';
import { reviewLegacySchedule } from '../../../shared/legacyScheduleReview.js';
import { fromWallClock } from '@cindy/maker-scheduler/cron';
import { ImportFailure } from '../errors.js';
import type { ImportScope } from '../jobs.js';
import type { LegacyImportReply } from '../../../shared/legacyOlumeImport.js';

let root: string;
let source: string;
let generation: number;
let owner: string;
let controller: LegacyImportController;
let token: string;
let exported: string;
let afterLock: (() => void) | undefined;
function automation(id = 'one', extra: Record<string, unknown> = {}) {
  return {
    id,
    name: `合成定时任务 ${id}`,
    prompt: '合成提示词',
    active: true,
    createdAt: 1000,
    updatedAt: 1000,
    scheduleType: 'daily',
    timeOfDay: '09:00',
    intervalMinutes: 60,
    sessionMode: 'reuse',
    nextRunAt: 2000,
    runCount: 0,
    channelId: 'DO_NOT_COPY_CHANNEL',
    sourceSessionId: 'DO_NOT_COPY_SESSION',
    runtime: { attachedDirectories: ['/DO_NOT_COPY_DIR'] },
    notificationTargets: [{ type: 'feishu', botId: 'DO_NOT_COPY_BOT' }],
    ...extra,
  };
}
function write(rows = [automation(), automation('two')], version = 4) {
  fs.writeFileSync(
    path.join(source, 'automations.json'),
    JSON.stringify({ version, automations: rows }),
  );
}
function ok(reply: LegacyImportReply): asserts reply is Extract<LegacyImportReply, { ok: true }> {
  expect(reply).toMatchObject({ ok: true });
  if (!reply.ok) throw Error(reply.code);
}
async function scan() {
  const chosen = await controller.handle(1, { action: 'choose' });
  ok(chosen);
  token = chosen.token!;
  const scanned = await controller.handle(1, { action: 'scan', token });
  ok(scanned);
  return scanned.preview!;
}
async function save(timezone = 'UTC', key = 'automation:1') {
  const reply = await controller.handle(1, { action: 'import-schedule', token, key, timezone });
  ok(reply);
  return reply.scheduleDrafts![0];
}
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-schedule-fixture-')));
  source = path.join(root, 'copy');
  fs.mkdirSync(source);
  generation = 1;
  owner = 'owner-a';
  exported = '';
  afterLock = undefined;
  const capture = (): ImportScope => {
    const captured = generation;
    const assertCurrent = () => {
      if (captured !== generation) throw new ImportFailure('OWNER_CHANGED');
    };
    const forbidden = () => {
      throw Error('禁止调度、数据库、媒体或执行环境调用');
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
      lock: async (_id, work) => {
        assertCurrent();
        const result = await work();
        afterLock?.();
        return result;
      },
    };
  };
  controller = new LegacyImportController({
    capture,
    choose: async () => source,
    export: async (_sender, _root, text, check) => {
      await check();
      exported = text;
    },
  });
  write();
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});
it('具名预览后显式选择时区，保存无执行效力草稿，重启重复导入保持幂等', async () => {
  const bytes = fs.readFileSync(path.join(source, 'automations.json'), 'utf8');
  const mtime = fs.statSync(path.join(source, 'automations.json')).mtimeMs;
  const preview = await scan();
  expect(preview.schedules.map((item) => item.name)).toEqual([
    '合成定时任务 one',
    '合成定时任务 two',
  ]);
  const draft = await save('UTC', 'automation:2');
  expect(draft.state).toBe('draft');
  expect(await save('UTC', 'automation:2')).toEqual(draft);
  controller.reset();
  await scan();
  expect(await save('UTC', 'automation:2')).toEqual(draft);
  expect(draft.review.timing).toEqual({ cronExpr: '0 9 * * *' });
  expect(JSON.stringify(draft)).not.toContain('DO_NOT_COPY');
  expect(fs.readFileSync(path.join(source, 'automations.json'), 'utf8')).toBe(bytes);
  expect(fs.statSync(path.join(source, 'automations.json')).mtimeMs).toBe(mtime);
  const report = await controller.handle(1, { action: 'export', token });
  ok(report);
  expect(exported).not.toContain('合成');
  expect(exported).not.toContain('DO_NOT_COPY');
  expect(JSON.stringify(JSON.parse(exported).schedules)).not.toContain('prompt');
});

it('没有时区、无效时区或额外运行参数全部拒绝；不默认当前机器时区', async () => {
  await scan();
  for (const timezone of ['', 'Bad/Timezone', '+08:00'])
    expect(
      await controller.handle(1, {
        action: 'import-schedule',
        token,
        key: 'automation:1',
        timezone,
      }),
    ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  expect(
    await controller.handle(1, { action: 'import-schedule', token, key: 'automation:1' }),
  ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
      active: true,
    }),
  ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  expect(fs.existsSync(path.join(root, owner))).toBe(false);
});
it('批量候选共用一次完整源摘要，不随任务数重复哈希整个文件', async () => {
  write(
    Array.from({ length: 100 }, (_, index) =>
      automation(`batch-${index}`, { prompt: 'x'.repeat(512) }),
    ),
  );
  const preview = await scan();
  const bytes = fs.readFileSync(path.join(source, 'automations.json'), 'utf8');
  const expectedDigest = createHash('sha256').update(bytes).digest('hex');
  const reader = new ReadOnlySource(source, resolveLimits());
  await reader.initialize();
  // 计量实际哈希输入，避免把机器速度当成断言；仍执行原生 SHA-256。
  const update = vi.spyOn(Hash.prototype, 'update');
  const prepared = await prepareSchedules(reader, preview.report);
  expect(prepared.plans.size).toBe(100);
  expect([...prepared.plans.values()].every((plan) => plan.digest === expectedDigest)).toBe(true);
  expect(update.mock.calls.filter(([input]) => input === bytes)).toHaveLength(1);
});
it('日、周、月末 clamp 和无约束间隔只保存已核对的时间建议', async () => {
  write([
    automation(),
    automation('weekly', { scheduleType: 'weekly', dayOfWeek: 0 }),
    automation('monthly', { scheduleType: 'monthly', dayOfMonth: 31 }),
    automation('interval', { scheduleType: 'interval', intervalMinutes: 90 }),
  ]);
  await scan();
  const expected = [
    { cronExpr: '0 9 * * *' },
    { cronExpr: '0 9 * * 0' },
    { cronExpr: '0 9 31 * *' },
    { intervalMs: 5400000 },
  ];
  for (let i = 0; i < expected.length; i++)
    expect((await save('UTC', `automation:${i + 1}`)).review.timing).toEqual(expected[i]);
});
it('窗口、星期、运行预算、每日复用、完成及过期 once 原值保留，不降级为无限重复', async () => {
  write([
    automation('bounded', {
      scheduleType: 'interval',
      intervalMinutes: 30,
      activeWindowStart: '09:00',
      activeWindowEnd: '18:00',
      activeWeekdays: [1, 5],
      maxRuns: 6,
      runCount: 4,
      sessionMode: 'daily',
    }),
    automation('once', {
      scheduleType: 'once',
      scheduledAt: 1000,
      completedAt: 1001,
      runCount: 1,
      active: false,
    }),
  ]);
  await scan();
  const limited = await save();
  expect(limited.candidate.rule).toMatchObject({
    intervalMinutes: 30,
    activeWindowStart: '09:00',
    activeWindowEnd: '18:00',
    activeWeekdays: [1, 5],
    maxRuns: 6,
    runCount: 4,
    sessionMode: 'daily',
  });
  expect(limited.review.reasons).toEqual(
    expect.arrayContaining(['window', 'runLimit', 'dailySession']),
  );
  expect(limited.review.timing).toBeUndefined();
  const once = await save('UTC', 'automation:2');
  expect(once.review.reasons).toEqual(expect.arrayContaining(['once', 'pastOnce', 'completed']));
  expect(once.candidate.rule?.scheduledAt).toBe(1000);
  expect(once.review.timing).toBeUndefined();
});
it('区域时区可明确保存，但 DST 重复时刻不宣称等价；目标真实解析取较晚时刻', async () => {
  write([automation('dst', { timeOfDay: '01:30' })]);
  await scan();
  const draft = await save('America/New_York');
  expect(draft.review.reasons).toContain('dst');
  expect(draft.review.timing).toBeUndefined();
  expect(fromWallClock(2026, 11, 1, 1, 30, 'America/New_York')).toBe(
    Date.parse('2026-11-01T06:30:00Z'),
  );
  expect(fromWallClock(2026, 3, 8, 2, 30, 'America/New_York')).toBe(
    Date.parse('2026-03-08T07:30:00Z'),
  );
  expect(reviewLegacySchedule(draft.candidate, 'Etc/GMT-8', 0).timing).toEqual({
    cronExpr: '30 1 * * *',
  });
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'TARGET_CHANGED' });
});
it('损坏规则、重复 ID 与不支持版本可见但不可导入，不猜测修复', async () => {
  write([
    automation(),
    automation(),
    automation('bad', { activeWindowStart: '18:00', activeWindowEnd: '09:00' }),
  ]);
  const preview = await scan();
  expect(preview.schedules.every((item) => !item.eligible)).toBe(true);
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  write([automation()], 3);
  const old = await scan();
  expect(old.schedules[0].reasons).toContain('version');
});
it('来源变化要求重扫；已经保存的草稿不被新副本覆盖', async () => {
  await scan();
  write([automation('one', { prompt: 'changed' })]);
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'SOURCE_CHANGED' });
  await scan();
  const saved = await save();
  write([automation('one', { prompt: 'changed again' })]);
  await scan();
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'SOURCE_CHANGED' });
  const list = await controller.handle(1, { action: 'list-schedules' });
  ok(list);
  expect(list.scheduleDrafts).toEqual([saved]);
});
it('写入中取消保留中断记录，重启后同一身份重试；另一项已完成草稿不回滚', async () => {
  await scan();
  const first = await save();
  const verify = ReadOnlySource.prototype.verify;
  const spy = vi.spyOn(ReadOnlySource.prototype, 'verify').mockImplementation(async function (
    this: ReadOnlySource,
  ) {
    const dir = path.join(root, owner, 'schedules');
    if (
      fs.existsSync(dir) &&
      fs.readdirSync(dir).filter((name) => name.endsWith('.json')).length === 2
    )
      await controller.handle(1, { action: 'cancel', token });
    return verify.call(this);
  });
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:2',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'CANCELLED' });
  spy.mockRestore();
  controller.reset();
  const listed = await controller.handle(1, { action: 'list-schedules' });
  ok(listed);
  expect(listed.scheduleDrafts).toContainEqual(first);
  expect(listed.scheduleDrafts!.find((item) => item.id !== first.id)?.state).toBe('interrupted');
  await scan();
  expect((await save('UTC', 'automation:2')).state).toBe('draft');
});
it('owner 切换拒绝旧 token 和迟到回执，返回 A 后按持久身份去重', async () => {
  await scan();
  afterLock = () => {
    generation++;
    owner = 'owner-b';
    afterLock = undefined;
  };
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'OWNER_CHANGED' });
  const listed = await controller.handle(1, { action: 'list-schedules' });
  ok(listed);
  expect(listed.scheduleDrafts).toEqual([]);
  expect(
    await controller.handle(1, {
      action: 'import-schedule',
      token,
      key: 'automation:1',
      timezone: 'UTC',
    }),
  ).toEqual({ ok: false, code: 'OWNER_CHANGED' });
  generation++;
  owner = 'owner-a';
  await scan();
  expect((await save()).state).toBe('draft');
});
it('未修改目标可撤销且不复活；改名或外部启用/篡改后保留现状', async () => {
  await scan();
  const saved = await save();
  const renamed = await controller.handle(1, {
    action: 'rename-schedule',
    id: saved.id,
    revision: saved.revision,
    name: '用户修改',
  });
  ok(renamed);
  const edited = renamed.scheduleDrafts![0];
  expect(
    await controller.handle(1, {
      action: 'undo-schedule',
      id: edited.id,
      revision: edited.revision,
    }),
  ).toEqual({ ok: false, code: 'TARGET_CHANGED' });
  const second = await save('UTC', 'automation:2');
  const undone = await controller.handle(1, {
    action: 'undo-schedule',
    id: second.id,
    revision: second.revision,
  });
  ok(undone);
  expect((await save('UTC', 'automation:2')).state).toBe('undone');
  const file = path.join(root, owner, 'schedules', `${saved.id}.json`);
  const contents = JSON.parse(fs.readFileSync(file, 'utf8'));
  contents.draft.state = 'active';
  fs.writeFileSync(file, JSON.stringify(contents));
  const changed = fs.readFileSync(file, 'utf8');
  expect(
    await controller.handle(1, {
      action: 'undo-schedule',
      id: saved.id,
      revision: edited.revision,
    }),
  ).toEqual({ ok: false, code: 'TARGET_CHANGED' });
  expect(fs.readFileSync(file, 'utf8')).toBe(changed);
});
it('原子文件备份可恢复；路径穿越在锁前拒绝，不能调用 runNow 或 enable', async () => {
  await scan();
  const draft = await save();
  const file = path.join(root, owner, 'schedules', `${draft.id}.json`);
  fs.renameSync(file, `${file}.bak`);
  const reply = await controller.handle(1, { action: 'list-schedules' });
  ok(reply);
  expect(reply.scheduleDrafts).toEqual([draft]);
  for (const action of ['open-schedule', 'undo-schedule', 'rename-schedule'])
    expect(
      await controller.handle(1, {
        action,
        id: '../../escape',
        revision: 'fixture',
        ...(action === 'rename-schedule' ? { name: 'name' } : {}),
      }),
    ).toEqual({ ok: false, code: 'INVALID_REQUEST' });
  for (const action of ['enable-schedule', 'runNow'])
    expect(await controller.handle(1, { action, id: draft.id })).toEqual({
      ok: false,
      code: 'INVALID_REQUEST',
    });
});
