import type {
  LegacyScheduleCandidate,
  LegacyScheduleIssue,
  LegacyScheduleReview,
} from './legacyOlumeSchedules';

/** 只接受显式 IANA 名称；不读取操作系统默认时区，也不接受裸 UTC 偏移。 */
export function validLegacyScheduleTimezone(timezone: string): boolean {
  if (!/^(?:UTC|[A-Za-z_]+(?:\/[A-Za-z0-9_+\-]+)+)$/.test(timezone)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone }).format(0);
    return true;
  } catch {
    return false;
  }
}

/** 新旧日历语义只在固定偏移时区证明等价；地区时区留待 DST 策略复核。 */
export function reviewLegacySchedule(
  candidate: LegacyScheduleCandidate,
  timezone: string,
  now: number,
): LegacyScheduleReview {
  const reasons: LegacyScheduleIssue[] = [...candidate.reasons];
  const rule = candidate.rule;
  if (!validLegacyScheduleTimezone(timezone)) reasons.push('timezone');
  else if (
    !/^(?:UTC|Etc\/(?:UTC|GMT(?:[+-]\d{1,2})?))$/.test(timezone) &&
    rule?.kind !== 'interval' &&
    rule?.kind !== 'once'
  )
    reasons.push('dst');
  if (rule?.kind === 'once' && rule.scheduledAt! <= now) reasons.push('pastOnce');
  const result: LegacyScheduleReview = { timezone, reasons: [...new Set(reasons)] };
  if (!candidate.eligible || !rule || result.reasons.length) return result;
  if (rule.kind === 'interval') result.timing = { intervalMs: rule.intervalMinutes! * 60_000 };
  else if (rule.kind !== 'once') {
    const [hour, minute] = rule.timeOfDay!.split(':').map(Number);
    const day = rule.kind === 'monthly' ? rule.dayOfMonth : '*';
    const weekday = rule.kind === 'weekly' ? rule.dayOfWeek : '*';
    result.timing = { cronExpr: `${minute} ${hour} ${day} * ${weekday}` };
  }
  return result;
}

/** 用户明确重建时，只复用时间规则；旧 daily/reuse 执行策略始终不迁移。 */
export function reviewLegacyScheduleRebuild(
  candidate: LegacyScheduleCandidate,
  timezone: string,
): LegacyScheduleReview {
  return reviewLegacySchedule(
    { ...candidate, reasons: candidate.reasons.filter((reason) => reason !== 'dailySession') },
    timezone,
    Date.now(),
  );
}
