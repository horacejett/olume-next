import fs from 'node:fs';
import path from 'node:path';
import type { LegacyScheduleDraft } from '../../shared/legacyOlumeSchedules.js';
import type { Schedule } from '@cindy/maker-scheduler';
import { atomicWriteFileSync, readAtomicFileSync } from '../utils/atomicWriteFile.js';
import type { ImportScope } from './jobs.js';
import { ImportFailure } from './errors.js';
import { record } from './reader.js';
import { scheduleDigest, type SchedulePlan } from './schedule-plan.js';
import {
  reviewLegacySchedule,
  validLegacyScheduleTimezone,
} from '../../shared/legacyScheduleReview.js';

export interface StoredDraft {
  version: 1;
  sourceDigest: string;
  edited: boolean;
  draft: LegacyScheduleDraft;
  rebuild?: { baseRevision: string; inputDigest: string; expected: Schedule };
}
const ID = /^legacy-schedule-[a-f0-9]{32}$/;
export function scheduleDraftFilename(scope: ImportScope, id: string): string {
  scope.assertCurrent();
  if (!ID.test(id)) throw new ImportFailure('INVALID_REQUEST');
  return path.join(scope.journalRoot, 'schedules', `${id}.json`);
}
function revision(stored: StoredDraft): string {
  return scheduleDigest(JSON.stringify({ ...stored, draft: { ...stored.draft, revision: '' } }));
}
export function readScheduleDraft(scope: ImportScope, id: string): StoredDraft | undefined {
  const text = readAtomicFileSync(scheduleDraftFilename(scope, id));
  scope.assertCurrent();
  if (text === null) return;
  let stored: StoredDraft;
  try {
    stored = JSON.parse(text);
  } catch {
    throw new ImportFailure('TARGET_CHANGED');
  }
  if (
    !record(stored) ||
    stored.version !== 1 ||
    stored.draft?.id !== id ||
    revision(stored) !== stored.draft.revision
  )
    throw new ImportFailure('TARGET_CHANGED');
  return stored;
}
export function saveScheduleDraft(scope: ImportScope, stored: StoredDraft): LegacyScheduleDraft {
  scope.assertCurrent();
  const file = scheduleDraftFilename(scope, stored.draft.id);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  stored.draft.revision = revision(stored);
  atomicWriteFileSync(file, JSON.stringify(stored));
  const fd = fs.openSync(file, 'r+');
  try {
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  return stored.draft;
}
export async function listScheduleDrafts(scope: ImportScope): Promise<LegacyScheduleDraft[]> {
  scope.assertCurrent();
  const directory = path.join(scope.journalRoot, 'schedules');
  if (!fs.existsSync(directory)) return [];
  const ids = new Set(
    fs
      .readdirSync(directory)
      .map((name) => name.replace(/\.json(?:\.bak)?$/, ''))
      .filter((id) => ID.test(id)),
  );
  const result: LegacyScheduleDraft[] = [];
  for (const id of ids)
    await scope.lock(id, async () => {
      const stored = readScheduleDraft(scope, id);
      if (stored) result.push(stored.draft);
    });
  scope.assertCurrent();
  return result;
}
/** 一份原子配置就是恢复记录；没有调度记录或执行环境需要跨存储提交。 */
export async function importScheduleDraft(
  scope: ImportScope,
  plan: SchedulePlan,
  timezone: string,
  verify: () => Promise<void>,
): Promise<LegacyScheduleDraft> {
  if (!validLegacyScheduleTimezone(timezone)) throw new ImportFailure('INVALID_REQUEST');
  const id = `legacy-schedule-${scheduleDigest(scope.key + ':' + plan.identity).slice(0, 32)}`;
  return scope.lock(id, async () => {
    scope.assertCurrent();
    await verify();
    const previous = readScheduleDraft(scope, id);
    if (previous) {
      if (previous.sourceDigest !== plan.digest && previous.draft.state !== 'interrupted')
        throw new ImportFailure('SOURCE_CHANGED');
      if (previous.draft.state !== 'interrupted') {
        if (previous.draft.review.timezone !== timezone) throw new ImportFailure('TARGET_CHANGED');
        return previous.draft;
      }
    }
    scope.assertCurrent();
    const stored: StoredDraft = {
      version: 1,
      sourceDigest: plan.digest,
      edited: false,
      draft: {
        id,
        revision: '',
        state: 'interrupted',
        candidate: plan.candidate,
        review: reviewLegacySchedule(plan.candidate, timezone, Date.now()),
      },
    };
    saveScheduleDraft(scope, stored);
    // 提交前再核对副本；中断保留可重试的无运行效力记录。
    await verify();
    scope.assertCurrent();
    stored.draft.state = 'draft';
    return saveScheduleDraft(scope, stored);
  });
}
export async function changeScheduleDraft(
  scope: ImportScope,
  id: string,
  expected: string,
  action: 'open-schedule' | 'undo-schedule' | 'rename-schedule',
  name?: string,
): Promise<LegacyScheduleDraft> {
  // ID 会参与宿主锁文件路径；必须在进入锁之前完成校验。
  scheduleDraftFilename(scope, id);
  return scope.lock(id, async () => {
    const stored = readScheduleDraft(scope, id);
    if (!stored || stored.draft.revision !== expected) throw new ImportFailure('TARGET_CHANGED');
    if (action === 'open-schedule') {
      if (!['draft', 'modified'].includes(stored.draft.state))
        throw new ImportFailure('TARGET_UNAVAILABLE');
      return stored.draft;
    }
    if (stored.rebuild) throw new ImportFailure('TARGET_CHANGED');
    if (action === 'undo-schedule') {
      if (stored.edited) throw new ImportFailure('TARGET_CHANGED');
      stored.draft.state = 'undone';
    } else {
      if (
        !name?.trim() ||
        name.length > 80 ||
        /[\x00-\x1f\x7f]/.test(name) ||
        !['draft', 'modified'].includes(stored.draft.state)
      )
        throw new ImportFailure('INVALID_REQUEST');
      stored.draft.candidate.name = name.trim();
      stored.edited = true;
      stored.draft.state = 'modified';
    }
    return saveScheduleDraft(scope, stored);
  });
}
