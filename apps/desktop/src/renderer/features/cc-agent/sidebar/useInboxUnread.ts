import { useAllProjectInfo } from '../hooks/useProjectInfo';
import { isSessionProjectNotificationsMuted } from '@cindy/maker-shared/project-alias-sync';
import { useLocalTurnInboxPolicies } from '@/state/agentIslandActivity';
import { getRemoteTurnInboxPolicy } from '@/features/device-link/remoteSessionActivityStore';
import { useEffect, useMemo, useState } from 'react';
import { LIVE_TASK_PRIORITY, taskInboxSection, taskSnoozeUntil } from '@cindy/maker-shared/live-task-priority';
import type { Session } from '@/lib/ccAgent.types';
import { useRemoteSessionActivityRevision } from '@/features/device-link/remoteSessionActivityStore';
import { sessionNaturalPriorityRank, type MainListPriorityContext } from '../lib/mainListModel';
import { getStartingSessionIds } from '@/lib/sessionStartingStore';
import { remoteInboxPhase, remoteSidebarPriorityRank } from '../lib/sidebarPriorityContext';
import { useRemoteRunningScheduleRows } from '@/features/device-link/remoteProjectsStore';

export function useTaskSnoozeClock(sessions: readonly Session[]): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const refresh = () => setNow(Date.now());
    const next = Math.min(...sessions.map(taskSnoozeUntil).filter((at) => at > now));
    const timer = Number.isFinite(next)
      ? setTimeout(refresh, Math.min(2_147_483_647, Math.max(1, next - Date.now())))
      : undefined;
    window.addEventListener('focus', refresh);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('focus', refresh);
    };
  }, [sessions, now]);
  return now;
}

export function useInboxUnread(
  sessions: readonly Session[],
  priority: MainListPriorityContext,
  isTeammateTask: (session: Session) => boolean,
) {
  const runningScheduleRows = useRemoteRunningScheduleRows();
  const { local, remote } = useAllProjectInfo();
  const policies = useLocalTurnInboxPolicies();
  const remoteRevision = useRemoteSessionActivityRevision();
  const now = useTaskSnoozeClock(sessions);
  const hasUnread = useMemo(() => {
    const starting = getStartingSessionIds();
    return sessions.some(session => {
      if (session.status === 'deleted') return false;
      const rank = session.deviceLinkDeviceId
        ? remoteSidebarPriorityRank(session, remoteInboxPhase(session, runningScheduleRows), priority, starting)
        : sessionNaturalPriorityRank(session, priority);
      const unread = rank === LIVE_TASK_PRIORITY.unread;
      return unread && taskInboxSection(session, {
        projectMuted: isSessionProjectNotificationsMuted(session, remote, { localSnapshot: local }),
        turnInboxPolicy: session.deviceLinkDeviceId
          ? getRemoteTurnInboxPolicy(session.id, session.deviceLinkDeviceId)
          : policies.get(session.id),
        unread, waiting: false, running: false, teammate: isTeammateTask(session),
      }, now) === 'inbox';
    });
    // remoteRevision tracks the activity read above.
  }, [sessions, priority, isTeammateTask, now, local, remote, policies, remoteRevision, runningScheduleRows]);
  return { hasUnread, now };
}
