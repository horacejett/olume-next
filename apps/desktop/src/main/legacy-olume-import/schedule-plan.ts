import type {
  LegacyScheduleCandidate,
  LegacyScheduleRule,
} from '../../shared/legacyOlumeSchedules.js';
import type { PreflightReport } from '../../shared/legacyOlumeImport.js';
import { parseJson, record, ReadFailure, type ReadOnlySource } from './reader.js';
import { createHash } from 'node:crypto';

export function scheduleDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export interface SchedulePlan {
  identity: string;
  digest: string;
  candidate: LegacyScheduleCandidate;
}
const time = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const integer = (value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number =>
  Number.isSafeInteger(value) && Number(value) >= min && Number(value) <= max;
const text = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= max;

// 来源：旧 OLume 26227bf615c7 的 automation.ts / automation-manager.ts（Apache-2.0）。
// 不调用会修复索引、解析旧渠道或从来源任务恢复目录的旧服务。
function candidate(
  value: unknown,
  key: string,
  version: unknown,
  duplicate: boolean,
): LegacyScheduleCandidate {
  const result: LegacyScheduleCandidate = { key, eligible: false, reasons: [] };
  if (version !== 4) result.reasons.push('version');
  if (duplicate) result.reasons.push('duplicate');
  if (!record(value)) {
    result.reasons.push('invalid');
    return result;
  }
  if (text(value.name, 200)) result.name = value.name;
  if (text(value.prompt, 65536)) result.prompt = value.prompt;
  const kind = value.scheduleType;
  const windowPresent =
    value.activeWindowStart !== undefined || value.activeWindowEnd !== undefined;
  const invalid =
    !result.name ||
    !result.prompt ||
    !text(value.id, 128) ||
    !integer(value.createdAt, 0, 8.64e15) ||
    typeof value.active !== 'boolean' ||
    !['interval', 'daily', 'weekly', 'monthly', 'once'].includes(String(kind)) ||
    (kind === 'interval' &&
      !integer(value.intervalMinutes, 1, Math.floor(Number.MAX_SAFE_INTEGER / 60000))) ||
    (['daily', 'weekly', 'monthly'].includes(String(kind)) && !time(value.timeOfDay)) ||
    (kind === 'weekly' && !integer(value.dayOfWeek, 0, 6)) ||
    (kind === 'monthly' && !integer(value.dayOfMonth, 1, 31)) ||
    (kind === 'once' && !integer(value.scheduledAt, 1, 8.64e15)) ||
    (windowPresent &&
      (!time(value.activeWindowStart) ||
        !time(value.activeWindowEnd) ||
        value.activeWindowStart >= value.activeWindowEnd)) ||
    (value.activeWeekdays !== undefined &&
      (!Array.isArray(value.activeWeekdays) ||
        value.activeWeekdays.length > 7 ||
        value.activeWeekdays.some((day) => !integer(day, 0, 6)))) ||
    (value.runCount !== undefined && !integer(value.runCount, 0)) ||
    (value.maxRuns !== undefined && !integer(value.maxRuns, 1)) ||
    (value.completedAt !== undefined && !integer(value.completedAt, 1, 8.64e15)) ||
    (value.sessionMode !== undefined &&
      value.sessionMode !== 'daily' &&
      value.sessionMode !== 'reuse');
  if (invalid) {
    result.reasons.push('invalid');
    return result;
  }
  // 白名单逐字段构造；旧 runtime、渠道、权限、来源任务、通知和未知字段不透传。
  const rule: LegacyScheduleRule = {
    kind: kind as LegacyScheduleRule['kind'],
    wasActive: value.active as boolean,
    sessionMode: value.sessionMode === 'reuse' ? 'reuse' : 'daily',
    runCount: Number(value.runCount ?? 0),
  };
  if (kind === 'interval') {
    rule.intervalMinutes = Number(value.intervalMinutes);
    if (windowPresent) {
      rule.activeWindowStart = String(value.activeWindowStart);
      rule.activeWindowEnd = String(value.activeWindowEnd);
    }
    if (Array.isArray(value.activeWeekdays)) rule.activeWeekdays = value.activeWeekdays.map(Number);
    if (windowPresent || rule.activeWeekdays?.length) result.reasons.push('window');
  } else if (kind === 'once') {
    rule.scheduledAt = Number(value.scheduledAt);
    result.reasons.push('once');
  } else {
    rule.timeOfDay = String(value.timeOfDay);
    if (kind === 'weekly') rule.dayOfWeek = Number(value.dayOfWeek);
    if (kind === 'monthly') rule.dayOfMonth = Number(value.dayOfMonth);
  }
  if (value.maxRuns !== undefined) {
    rule.maxRuns = Number(value.maxRuns);
    result.reasons.push('runLimit');
  }
  if (value.completedAt !== undefined) {
    rule.completedAt = Number(value.completedAt);
    result.reasons.push('completed');
  }
  if (rule.sessionMode === 'daily') result.reasons.push('dailySession');
  result.rule = rule;
  result.eligible = !result.reasons.some((reason) =>
    ['invalid', 'version', 'duplicate'].includes(reason),
  );
  return result;
}
export async function prepareSchedules(reader: ReadOnlySource, report: PreflightReport) {
  const candidates: LegacyScheduleCandidate[] = [];
  const plans = new Map<string, SchedulePlan>();
  const observation = report.sources.find((source) => source.category === 'automation');
  if (!observation || observation.status !== 'recognized') return { candidates, plans };
  const bytes = await reader.read('automations.json');
  const data = parseJson(bytes, reader.limits.maxJsonDepth);
  if (!record(data) || !Array.isArray(data.automations)) return { candidates, plans };
  if (data.automations.length > reader.limits.maxItems) throw new ReadFailure('LIMIT_EXCEEDED');
  const digest = scheduleDigest(bytes);
  const ids = new Map<string, number>();
  for (const row of data.automations)
    if (record(row) && typeof row.id === 'string') ids.set(row.id, (ids.get(row.id) ?? 0) + 1);
  for (const [index, row] of data.automations.entries()) {
    reader.check();
    const entry = candidate(
      row,
      `automation:${index + 1}`,
      data.version,
      record(row) && (ids.get(String(row.id)) ?? 0) > 1,
    );
    candidates.push(entry);
    if (entry.eligible && record(row))
      plans.set(entry.key, {
        identity: scheduleDigest(JSON.stringify([row.id, row.createdAt])),
        digest,
        candidate: entry,
      });
  }
  return { candidates, plans };
}
