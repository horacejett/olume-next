import type { Session } from '@/lib/ccAgent.types';
import type { UseSidebarFilterReturn } from '../hooks/useSidebarFilter';
import { sessionActivityMs } from './dateSessionGrouping';

type TaskContentFilters = Pick<UseSidebarFilterReturn, 'lastActivity' | 'hideAutomations'> & {
  hideIm?: boolean;
};

// 移植自 maker-shared/sessionList.ts (v0.1.198)。旧主机只提供来源和标题，新主机还能提供伙伴和渠道信息。
interface SidebarSession extends Session {
  imChannel?: string | null;
  companion?: { role?: string; channel?: string } | null;
}

const SCHEDULE_PREFIX = '[Schedule] ';

function isAutomationGeneratedSession(session: SidebarSession): boolean {
  return session.source === 'scheduler'
    || (typeof session.title === 'string' && session.title.startsWith(SCHEDULE_PREFIX));
}

function isAutomationHiddenSidebarSession(session: SidebarSession): boolean {
  return isAutomationGeneratedSession(session)
    || (session.source === 'bot' && session.orcaRole !== 'worker' && session.companion?.role === 'routine');
}

const IM_SESSION_SOURCES: ReadonlySet<string> = new Set([
  'feishu',
  'feishu-hook',
  'slack',
  'telegram',
  'x',
  'discord',
  'discord-hook',
  'wechat',
  'dingtalk',
  'wecom',
  'wecom-hook',
  'dingtalk-hook',
  'imessage',
]);

function isImSidebarSession(session: SidebarSession): boolean {
  return Boolean(
    session.imInboxBound === true || (typeof session.imChannel === 'string' && session.imChannel.trim()) ||
    (session.source && IM_SESSION_SOURCES.has(session.source)) ||
    (session.source === 'bot' && session.companion?.role === 'channel')
  );
}

const LAST_ACTIVITY_DAY_COUNTS: Record<Exclude<TaskContentFilters['lastActivity'], 'all'>, number> = {
  '1d': 1,
  '3d': 3,
  '7d': 7,
  '30d': 30,
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function cutoffForLastActivity(
  lastActivity: TaskContentFilters['lastActivity'],
  now = Date.now(),
): number | null {
  if (lastActivity === 'all') return null;
  return now - LAST_ACTIVITY_DAY_COUNTS[lastActivity] * DAY_MS;
}

export function filterSidebarTasks(
  sessions: Session[],
  { hideAutomations, hideIm = false, lastActivity }: TaskContentFilters,
  now = Date.now(),
): Session[] {
  const cutoff = cutoffForLastActivity(lastActivity, now);
  if (!hideAutomations && !hideIm && cutoff === null) return sessions;
  return sessions.filter(session =>
    (!hideAutomations || !isAutomationHiddenSidebarSession(session))
    && (!hideIm || !isImSidebarSession(session))
    && (cutoff === null || sessionActivityMs(session) >= cutoff));
}
