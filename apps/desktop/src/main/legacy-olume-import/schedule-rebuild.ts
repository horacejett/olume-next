import path from 'node:path';
import type {
  CreateScheduleInput,
  Schedule,
  ScheduleStorage,
  Scheduler,
} from '@cindy/maker-scheduler';
import { reviewLegacyScheduleRebuild } from '../../shared/legacyScheduleReview.js';
import { scheduleCreateToRow } from '../localDb/mapper.js';
import { ImportFailure } from './errors.js';
import type { ImportScope } from './jobs.js';
import { record } from './reader.js';
import { scheduleDigest } from './schedule-plan.js';
import {
  readScheduleDraft,
  saveScheduleDraft,
  scheduleDraftFilename,
  type StoredDraft,
} from './schedule-drafts.js';

export interface ScheduleRebuildHost {
  scheduler: Pick<Scheduler, 'create' | 'get' | 'deletePausedUnchanged'>;
  storage: Pick<ScheduleStorage, 'listRuns'>;
}

const FIELDS = [
  'name',
  'prompt',
  'kind',
  'cronExpr',
  'timezone',
  'recurring',
  'manual',
  'intervalMs',
  'agentKind',
  'modelAgentKind',
  'model',
  'providerId',
  'effort',
  'fastMode',
  'workspaceKind',
  'workingDir',
  'useWorktree',
  'persistentSession',
  'silentWhenIdle',
  'executionMode',
  'notify',
] as const;
const AGENTS = ['claude-code', 'codex', 'pi'];

/** IPC 只接受当前编辑器明确选择的配置；时间规则由宿主从草稿重新推导。 */
function checkedInput(stored: StoredDraft, value: unknown): CreateScheduleInput {
  const timing = reviewLegacyScheduleRebuild(
    stored.draft.candidate,
    stored.draft.review.timezone,
  ).timing;
  if (!timing || !record(value)) throw new ImportFailure('INVALID_REQUEST');
  const notify = value.notify;
  const strings = ['name', 'prompt', 'model'] as const;
  const optionalStrings = ['modelAgentKind', 'providerId', 'effort', 'workingDir'] as const;
  if (
    Object.keys(value).some((key) => !FIELDS.includes(key as (typeof FIELDS)[number])) ||
    strings.some((key) => typeof value[key] !== 'string' || !value[key].trim()) ||
    optionalStrings.some((key) => value[key] !== undefined && typeof value[key] !== 'string') ||
    String(value.name).length > 200 ||
    String(value.prompt).length > 200_000 ||
    String(value.model).length > 512 ||
    optionalStrings.some((key) => String(value[key] ?? '').length > 4096) ||
    !AGENTS.includes(String(value.agentKind)) ||
    (value.modelAgentKind !== undefined && !AGENTS.includes(String(value.modelAgentKind))) ||
    !['dialogue', 'project'].includes(String(value.workspaceKind)) ||
    ['useWorktree', 'persistentSession', 'silentWhenIdle'].some(
      (key) => typeof value[key] !== 'boolean',
    ) ||
    (value.fastMode !== undefined &&
      typeof value.fastMode !== 'boolean' &&
      value.fastMode !== 'ultrafast') ||
    value.executionMode !== 'agent' ||
    value.kind !== 'cron' ||
    value.recurring !== true ||
    value.manual !== false ||
    value.timezone !== stored.draft.review.timezone ||
    value.cronExpr !== ('cronExpr' in timing ? timing.cronExpr : '0 9 * * *') ||
    value.intervalMs !== ('intervalMs' in timing ? timing.intervalMs : undefined) ||
    !record(notify) ||
    Object.keys(notify).some((key) => !['desktop', 'feishu', 'wecomGroup'].includes(key)) ||
    ['desktop', 'feishu', 'wecomGroup'].some((key) => typeof notify[key] !== 'boolean')
  )
    throw new ImportFailure('INVALID_REQUEST');
  const input = value as unknown as CreateScheduleInput;
  if (
    (input.workspaceKind === 'project' &&
      (!input.workingDir || !path.isAbsolute(input.workingDir))) ||
    (input.workspaceKind === 'dialogue' && (input.workingDir || input.useWorktree))
  )
    throw new ImportFailure('INVALID_REQUEST');
  // 固定属性顺序使跨 IPC/重启重试的摘要稳定，undefined 不进入日志。
  return Object.fromEntries(
    FIELDS.filter((key) => value[key] !== undefined).map((key) => [key, value[key]]),
  ) as unknown as CreateScheduleInput;
}

function fingerprint(schedule: Schedule): string {
  return scheduleDigest(JSON.stringify(scheduleCreateToRow(schedule)));
}

async function recover(scope: ImportScope, stored: StoredDraft, host: ScheduleRebuildHost) {
  const expected = stored.rebuild?.expected;
  if (!expected || stored.draft.rebuild?.state === 'undone')
    throw new ImportFailure('TARGET_CHANGED');
  const current = await host.scheduler.get(expected.id);
  scope.assertCurrent();
  // 缺行不能证明从未提交，也可能已被用户删除；禁止自动复活。
  if (!current || fingerprint(current) !== fingerprint(expected))
    throw new ImportFailure('TARGET_CHANGED');
  const runs = await host.storage.listRuns(expected.id, 1);
  scope.assertCurrent();
  if (runs.length) throw new ImportFailure('TARGET_CHANGED');
  stored.draft.rebuild = { scheduleId: expected.id, state: 'created' };
  return saveScheduleDraft(scope, stored);
}

export async function rebuildSchedule(
  scope: ImportScope,
  host: ScheduleRebuildHost,
  id: string,
  revision: string,
  value: unknown,
) {
  scheduleDraftFilename(scope, id);
  return scope.lock(id, async () => {
    const stored = readScheduleDraft(scope, id);
    if (!stored || !['draft', 'modified'].includes(stored.draft.state))
      throw new ImportFailure('TARGET_CHANGED');
    const input = checkedInput(stored, value);
    const inputDigest = scheduleDigest(JSON.stringify(input));
    if (stored.rebuild) {
      if (
        ![stored.draft.revision, stored.rebuild.baseRevision].includes(revision) ||
        stored.rebuild.inputDigest !== inputDigest
      )
        throw new ImportFailure('TARGET_CHANGED');
      return recover(scope, stored, host);
    }
    if (stored.draft.revision !== revision) throw new ImportFailure('TARGET_CHANGED');
    const scheduleId = `legacy-rebuilt-${scheduleDigest(scope.key + ':' + id).slice(0, 32)}`;
    // 固定 ID + SQL 唯一键防重复；先保存完整快照，再首次 INSERT 为 paused。
    await host.scheduler.create(input, {
      id: scheduleId,
      initialStatus: 'paused',
      assertCurrent: scope.assertCurrent,
      beforeInsert: (expected) => {
        stored.rebuild = { baseRevision: revision, inputDigest, expected: { ...expected } };
        stored.draft.rebuild = { scheduleId, state: 'preparing' };
        saveScheduleDraft(scope, stored);
      },
    });
    scope.assertCurrent();
    return recover(scope, stored, host);
  });
}

export async function changeRebuiltSchedule(
  scope: ImportScope,
  host: ScheduleRebuildHost,
  id: string,
  revision: string,
  action: 'recover-schedule' | 'undo-rebuilt-schedule',
) {
  scheduleDraftFilename(scope, id);
  return scope.lock(id, async () => {
    const stored = readScheduleDraft(scope, id);
    if (!stored?.rebuild || stored.draft.revision !== revision)
      throw new ImportFailure('TARGET_CHANGED');
    if (action === 'recover-schedule') return recover(scope, stored, host);
    if (stored.draft.rebuild?.state === 'undone') return stored.draft;
    const expected = stored.rebuild.expected;
    const removed = await host.scheduler.deletePausedUnchanged(expected, scope.assertCurrent);
    scope.assertCurrent();
    if (!removed && (await host.scheduler.get(expected.id)))
      throw new ImportFailure('TARGET_CHANGED');
    scope.assertCurrent();
    stored.draft.rebuild = { scheduleId: expected.id, state: 'undone' };
    return saveScheduleDraft(scope, stored);
  });
}
