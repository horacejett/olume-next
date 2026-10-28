/** 迁移资料，绝不是 CreateScheduleInput；不携带执行环境或可用任务引用。 */
export interface LegacyScheduleRule {
  kind: 'interval' | 'daily' | 'weekly' | 'monthly' | 'once';
  intervalMinutes?: number;
  timeOfDay?: string;
  dayOfWeek?: number;
  dayOfMonth?: number;
  scheduledAt?: number;
  activeWindowStart?: string;
  activeWindowEnd?: string;
  activeWeekdays?: number[];
  maxRuns?: number;
  runCount: number;
  completedAt?: number;
  sessionMode: 'daily' | 'reuse';
  wasActive: boolean;
}
export type LegacyScheduleIssue =
  | 'invalid'
  | 'version'
  | 'duplicate'
  | 'timezone'
  | 'dst'
  | 'window'
  | 'runLimit'
  | 'dailySession'
  | 'once'
  | 'pastOnce'
  | 'completed';
export interface LegacyScheduleCandidate {
  key: string;
  name?: string;
  prompt?: string;
  eligible: boolean;
  reasons: LegacyScheduleIssue[];
  rule?: LegacyScheduleRule;
}
export interface LegacyScheduleReview {
  timezone: string;
  reasons: LegacyScheduleIssue[];
  /** 只有已核对的规则才提供时间转换建议；不包含运行时参数。 */
  timing?: { cronExpr: string } | { intervalMs: number };
}
export interface LegacyScheduleDraft {
  id: string;
  revision: string;
  state: 'draft' | 'interrupted' | 'modified' | 'undone';
  candidate: LegacyScheduleCandidate;
  review: LegacyScheduleReview;
  /** 仅复用时间规则的新任务回执；不宣称旧执行策略已迁移。 */
  rebuild?: { scheduleId: string; state: 'preparing' | 'created' | 'undone' };
}
