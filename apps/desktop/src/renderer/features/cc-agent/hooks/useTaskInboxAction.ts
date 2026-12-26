import { useCallback, useRef } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import { canArchiveUnsharedTask } from '../lib/taskArchiveSharing';
import { canQueueOfflineSessionArchive } from '../lib/offlineSessionArchive';
import { useTranslation } from 'react-i18next';
import { isSharedTaskPeer } from '@cindy/device-link';
import { isHandledCompletedTask } from '@cindy/maker-shared/live-task-priority';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { queueOfflineInboxComplete } from '@/features/device-link/offlineInboxIntentsStore';
import { getSessionDeviceId, remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import { readAndSyncRemoteScheduleIndex } from '@/features/device-link/refreshRemoteSessions';
import { markScheduleRunsReadAndSync } from '@/features/scheduler/lib/scheduleRunReadSync';
import { refreshPendingAlerts } from '@/hooks/usePendingAlertAttention';
import type { Session } from '@/lib/ccAgent.types';
import { clearSessionAttentionMany } from '@/lib/sessionAttentionStore';
import type { SessionStatusWriteTarget } from '@/lib/sessionService';
import { toast } from '@/lib/toast';
import type { AutomationScheduleSessionInfo } from '../lib/automationSidebarGrouping';
import { isRemoteSessionWriteBlocked } from '../lib/remoteSessionWriteGuard';
import { markCompletedTaskHandled, shouldKeepCompletedTaskActive } from '../lib/taskInboxCompletion';
import type { TaskInboxProps } from '../sidebar/TaskInbox';
import { sessionRowKey } from '../sidebar/sessionRowKey';
import { readInboxArchiveBindingState, useInboxArchiveAction } from './useInboxArchiveAction';
import type { useSessionLifecycleActions } from './useSessionLifecycleActions';

interface InboxActions {
  lifecycle: ReturnType<typeof useSessionLifecycleActions>;
  attachedSessionIds: ReadonlySet<string>;
  viewedSessionId?: string;
  scheduleSessionIndex: ReadonlyMap<string, AutomationScheduleSessionInfo>;
  sharedRowKeys?: ReadonlySet<string>;
  captureAdvance?: (session: Session) => (() => void) | undefined;
}

// 复用侧栏已读回执，远程操作始终带设备 ID，不能消掉本机同名任务的提醒。
async function markTaskRead(
  session: Session,
  index: InboxActions['scheduleSessionIndex'],
  current: () => boolean,
) {
  const { id, deviceLinkDeviceId: deviceId } = session;
  if (!deviceId && getSessionDeviceId(id)) return false;
  const remote = deviceId ? await readAndSyncRemoteScheduleIndex(deviceId) : undefined;
  if (remote?.status === 'superseded' || !current()) return false;
  const info = (remote?.index ?? index).get(id);
  if (info?.unreadRunIds?.length) {
    const { failed, firstError } = await markScheduleRunsReadAndSync(info.unreadRunIds, deviceId, readAndSyncRemoteScheduleIndex);
    if (failed.length || firstError !== undefined || !current()) return false;
  }
  if (deviceId) {
    await window.electronAPI.deviceLink.invoke(deviceId, 'notification:clear-session-attention', [id, 'explicit']);
  } else {
    if (getSessionDeviceId(id)) return false;
    const { failed } = await window.electronAPI.localDb.sessions.dismissPendingAlerts([id]);
    if (failed.length || !current() || getSessionDeviceId(id)) return false;
    clearSessionAttentionMany([id], { intent: 'explicit' });
    void refreshPendingAlerts();
  }
  return current();
}

export function useTaskInboxAction({ lifecycle, attachedSessionIds, viewedSessionId, scheduleSessionIndex, sharedRowKeys, captureAdvance }: InboxActions) {
  const { t } = useTranslation();
  const { mode: authMode } = useAuth();
  const archive = useInboxArchiveAction(lifecycle);
  const pending = useRef(new Set<string>());
  return useCallback<TaskInboxProps['onAction']>(async (sessionId, action, session) => {
    const deviceId = session.deviceLinkDeviceId;
    const key = sessionRowKey(session);
    if (session.id !== sessionId || isSharedTaskPeer(deviceId ?? '') || pending.current.has(key)) return;
    if (sharedRowKeys?.has(key)) {
      toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
      return;
    }
    const owner = getDataOwnerGeneration();
    const current = () => isDataOwnerGenerationCurrent(owner);
    const statusWriteTarget: SessionStatusWriteTarget = deviceId
      ? { kind: 'device-link', deviceId } : { kind: 'local' };
    pending.current.add(key);
    try {
      if (action === 'delete') return;
      const advance = action === 'complete' && viewedSessionId === sessionId
        ? captureAdvance?.(session) : undefined;
      if (action !== 'unarchive' && !canQueueOfflineSessionArchive(session)) {
        const unshared = await canArchiveUnsharedTask(session, authMode);
        if (!current()) return;
        if (!unshared) {
          toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
          return;
        }
      }
      if (action === 'unarchive' && isHandledCompletedTask(session)) {
        if (await markCompletedTaskHandled(sessionId, session, true)) return 'handled';
        if (current()) toast.error(t('ccAgent.sidebar.unarchiveFailed'));
        return;
      }
      const finish = (result: 'handled' | 'marked-read' | undefined) => {
        if (!current()) return;
        if (result) advance?.();
        return result;
      };
      const attached = !deviceId && attachedSessionIds.has(sessionId);
      const archiveTask = () => archive({
        sessionId, action: action === 'complete' ? 'archive' : action, session, statusWriteTarget,
        activeSessionId: !advance && getSessionDeviceId(sessionId) === deviceId ? viewedSessionId : null, attached,
      });
      if (action !== 'complete') return await archiveTask();
      if (deviceId && isRemoteSessionWriteBlocked(session)) {
        const rawHost = remoteProjectsStore.getDeviceSessions(deviceId).find(row => row.id === sessionId);
        if (!rawHost) throw new Error('Missing host snapshot');
        await queueOfflineInboxComplete(deviceId, sessionId, rawHost);
        return finish('handled');
      }
      if (lifecycle.archiveBlockedByRunning(sessionId, deviceId)) return;
      const keepActive = await shouldKeepCompletedTaskActive(sessionId, session);
      if (!current()) return;
      if (!keepActive) return finish(await archiveTask());
      const state = attached ? 'attached' : await readInboxArchiveBindingState(sessionId, session);
      if (!current() || lifecycle.archiveBlockedByRunning(sessionId, deviceId)) return;
      if (state !== 'unbound') {
        toast.warning(t(state === 'attached' ? 'ccAgent.sidebar.archiveBlocked.attached' : 'newChat.takeoverMask.bindingUnavailable'));
        return;
      }
      if (await markTaskRead(session, scheduleSessionIndex, current) && await markCompletedTaskHandled(sessionId, session)) {
        return finish('marked-read');
      } else if (current()) toast.error(t('ccAgent.sidebar.inbox.completeFailed'));
    } catch {
      if (current()) toast.error(t('ccAgent.sidebar.inbox.completeFailed'));
    } finally {
      pending.current.delete(key);
    }
  }, [archive, attachedSessionIds, authMode, captureAdvance, lifecycle, scheduleSessionIndex, sharedRowKeys, t, viewedSessionId]);
}
