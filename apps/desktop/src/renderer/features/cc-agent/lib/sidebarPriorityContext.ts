import { getStartingSessionIds } from '@/lib/sessionStartingStore';
import type { Session } from '@/lib/ccAgent.types';
import {
  getRemoteSessionActivity,
  type RemoteSessionActivityPhase,
} from '@/features/device-link/remoteSessionActivityStore';
import { getSessionDeviceId } from '@/features/device-link/remoteProjectsStore';
import { liveTaskPriorityRank, LIVE_TASK_PRIORITY } from '@cindy/maker-shared/live-task-priority';
import { sessionRowKey } from '../sidebar/sessionRowKey';
import { naturalPriorityRankForId, type MainListPriorityContext } from './mainListModel';

export function remoteInboxPhase(
  session: Session,
  runningScheduleRows: ReadonlySet<string>,
  pendingInteraction = false,
): RemoteSessionActivityPhase | undefined {
  const { id, deviceLinkDeviceId: deviceId, deviceLinkConnectionStatus: connection } = session;
  if (!deviceId) return undefined;
  const phase = getRemoteSessionActivity(id, deviceId)?.phase;
  if (phase || (connection && connection !== 'connected') || !runningScheduleRows.has(sessionRowKey(session))) return phase;
  return pendingInteraction && getSessionDeviceId(id) === deviceId ? 'needs-interaction' : 'running';
}

export function isRemoteTaskRunning(phase: RemoteSessionActivityPhase | undefined, starting: boolean): boolean {
  return phase === 'running' || (!phase && starting);
}

export function remoteSidebarPriorityRank(
  session: Session,
  phase: RemoteSessionActivityPhase | undefined,
  ctx: MainListPriorityContext,
  starting: ReadonlySet<string>,
) {
  const rowKey = sessionRowKey(session);
  return liveTaskPriorityRank({
    running: isRemoteTaskRunning(phase, starting.has(session.id) && getSessionDeviceId(session.id) === session.deviceLinkDeviceId),
    waiting: phase === 'needs-interaction' || phase === 'error' || ctx.remoteWaitingRows?.has(rowKey) === true,
    unread: phase === 'completed' || ctx.remoteUnreadScheduleRows?.has(rowKey) === true,
  });
}

export function sidebarPriorityContext(
  ctx: MainListPriorityContext,
  sessions: Iterable<Session>,
  remotePhaseOf: (session: Session) => RemoteSessionActivityPhase | undefined,
  { projectRemotePhasesById = true } = {},
): MainListPriorityContext {
  const starting = getStartingSessionIds();
  const running = new Set(ctx.runningSessionIds);
  const attention = new Set(ctx.attentionSessionIds);
  const waiting = new Set(ctx.waitingSessionIds);
  const remotePriorityByRow = new Map(ctx.remotePriorityByRow);
  const seen = new Set<string>();
  const ambiguousSessionIds = new Set<string>();
  for (const session of sessions) {
    if (seen.has(session.id)) {
      ambiguousSessionIds.add(session.id);
      // 折叠豁免与点击保留仍使用旧的 ID 集合，本机同名行须按原始本机状态排序。
      remotePriorityByRow.set(sessionRowKey({ id: session.id }), naturalPriorityRankForId(session.id, ctx));
    }
    seen.add(session.id);
    const phase = remotePhaseOf(session);
    if (session.deviceLinkDeviceId) {
      const rowKey = sessionRowKey(session);
      const rank = remoteSidebarPriorityRank(session, phase, ctx, starting);
      remotePriorityByRow.set(rowKey, rank);
      if (!projectRemotePhasesById) continue;
      if (rank === LIVE_TASK_PRIORITY.waiting) waiting.add(session.id);
      if (rank === LIVE_TASK_PRIORITY.waiting || rank === LIVE_TASK_PRIORITY.unread) attention.add(session.id);
      if (rank === LIVE_TASK_PRIORITY.running) running.add(session.id);
      continue;
    }
    if (!phase) continue;
    if (phase === 'running') {
      running.add(session.id);
    } else {
      attention.add(session.id);
      if (phase === 'needs-interaction' || phase === 'error') waiting.add(session.id);
    }
  }
  return {
    ...ctx,
    ambiguousSessionIds,
    remotePriorityByRow,
    runningSessionIds: running,
    attentionSessionIds: attention,
    waitingSessionIds: waiting,
  };
}
