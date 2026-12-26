import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslation } from 'react-i18next';
import { isSharedTaskPeer } from '@cindy/device-link';
import { isHandledCompletedTask } from '@cindy/maker-shared/live-task-priority';
import { isOfflineArchiveIntent } from '@cindy/maker-shared/offline-inbox-intent';

import {
  type DataOwnerGeneration,
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { getSessionDeviceId } from '@/features/device-link/remoteProjectsStore';
import { useOfflineInboxIntent } from '@/features/device-link/offlineInboxIntentsStore';
import { useAppShortcutDisplay } from '@/hooks/useAppShortcut';
import { useTaskListMode } from '@/hooks/useTaskListMode';
import type { Session } from '@/lib/ccAgent.types';
import { subscribeDesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { toast } from '@/lib/toast';
import {
  dispatchInboxTaskCommand,
  hasInboxTaskCommandSubscriber,
  type InboxTaskCommand,
} from '../lib/inboxTaskCommands';
import { canQueueOfflineSessionArchive } from '../lib/offlineSessionArchive';
import { isSessionRemovalRouteCurrent } from '../lib/sessionRemovalNavigation';
import { useSessionSnooze } from '../sidebar/SessionSnoozeAction';
import { useInboxWorkingTask } from '../sidebar/useInboxWorkingTask';
import { usePublishedAutomationScheduleSessionIndex } from './useAutomationScheduleSessionIndex';
import type { useSessionLifecycleActions } from './useSessionLifecycleActions';
import { useTaskInboxAction } from './useTaskInboxAction';

interface HeaderActionsOptions {
  session: Session;
  sessionOwner: DataOwnerGeneration;
  lifecycle: ReturnType<typeof useSessionLifecycleActions>;
  enabled: boolean;
  remoteWritesBlocked: boolean;
  localRunning: boolean;
}

const noCachedAttachments: ReadonlySet<string> = new Set();

export function useSessionHeaderInboxActions({
  session, sessionOwner, lifecycle, enabled, remoteWritesBlocked, localRunning,
}: HeaderActionsOptions) {
  const { t } = useTranslation();
  const { mode } = useTaskListMode();
  const inbox = mode === 'inbox';
  const working = useInboxWorkingTask(session, inbox, localRunning);
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const archived = session.status === 'archived';
  const reopenHandled = inbox && isHandledCompletedTask(session);
  const disabled = !enabled || !isDataOwnerGenerationCurrent(sessionOwner) ||
    !session.id || isSharedTaskPeer(session.deviceLinkDeviceId) ||
    session.status === 'deleted' || working;
  const intent = useOfflineInboxIntent(session.deviceLinkDeviceId, session.id);
  const allowArchiveWhenWriteBlocked = !disabled && canQueueOfflineSessionArchive(session);
  const allowSnoozeWhenWriteBlocked = inbox && allowArchiveWhenWriteBlocked;
  const allowUnarchiveWhenWriteBlocked =
    archived && allowArchiveWhenWriteBlocked && isOfflineArchiveIntent(intent);
  const canSnooze = !disabled && !archived && !reopenHandled &&
    (!remoteWritesBlocked || allowSnoozeWhenWriteBlocked);
  const snoozeAction = useSessionSnooze(session);
  const snoozeShortcut = useAppShortcutDisplay('snooze-task');
  const taskActionShortcut = useAppShortcutDisplay('archive-or-complete-task');
  const [dialog, setDialog] = useState<'picker' | 'custom' | null>(null);
  useEffect(() => setDialog(null), [owner, session.id, session.deviceLinkDeviceId, canSnooze]);

  // 副窗口没有侧栏时沿用同一套审批、已读回执和离线撤销。接管状态在动作前实时查询。
  const scheduleSessionIndex = usePublishedAutomationScheduleSessionIndex();
  const fallback = useTaskInboxAction({
    lifecycle, attachedSessionIds: noCachedAttachments, viewedSessionId: session.id, scheduleSessionIndex,
  });
  const isCurrent = useCallback(() => {
    if (disabled || !isDataOwnerGenerationCurrent(owner) ||
      !isSessionRemovalRouteCurrent(session.id, session.deviceLinkDeviceId)) return false;
    const currentDevice = getSessionDeviceId(session.id);
    return !currentDevice || currentDevice === session.deviceLinkDeviceId;
  }, [disabled, owner, session.id, session.deviceLinkDeviceId]);
  const request = useCallback((action: InboxTaskCommand['action']): boolean => {
    if (!isCurrent()) return false;
    if ((archived || reopenHandled) !== (action === 'unarchive')) return false;
    const offlineAllowed = action === 'unarchive' ? allowUnarchiveWhenWriteBlocked : allowArchiveWhenWriteBlocked;
    if (remoteWritesBlocked && !offlineAllowed) {
      toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
      return true;
    }
    if (inbox && hasInboxTaskCommandSubscriber()) {
      const accepted = dispatchInboxTaskCommand({ session, action });
      if (!accepted) toast.warning(t('scheduler.runs.sessionUnavailable'));
      return accepted;
    }
    void fallback(session.id, action, session);
    return true;
  }, [
    allowArchiveWhenWriteBlocked, allowUnarchiveWhenWriteBlocked, archived, fallback, inbox,
    isCurrent, remoteWritesBlocked, reopenHandled, session, t,
  ]);

  useEffect(() => {
    if (disabled || archived || reopenHandled) return;
    const unsubNormal = subscribeDesktopShortcutCommand(command => {
      if (command.type !== 'snooze-task' || !isCurrent()) return false;
      if (!canSnooze) toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
      else if (!snoozeAction.saving) setDialog('picker');
      return true;
    });
    const unsubFallback = subscribeDesktopShortcutCommand(command => {
      if (command.type !== 'archive-or-complete-task') return false;
      // 已打开的任务可能被筛选隐藏。收件箱仍需经主侧栏核对账号、设备与状态。
      if (!inbox && hasInboxTaskCommandSubscriber()) return false;
      return request(inbox ? 'complete' : 'archive');
    }, { priority: 'fallback' });
    return () => {
      unsubNormal();
      unsubFallback();
    };
  }, [archived, canSnooze, disabled, inbox, isCurrent, reopenHandled, request, snoozeAction.saving, t]);

  const guardedSnooze = {
    saving: snoozeAction.saving,
    snooze: async (until: string | null) => {
      if (isCurrent() && canSnooze) await snoozeAction.snooze(until);
    },
  };
  return {
    menu: {
      onArchive: () => request('archive'),
      onComplete: inbox ? () => request('complete') : undefined,
      onUnarchive: () => request('unarchive'),
      inboxActionBlocked: disabled,
      reopenHandled,
      allowArchiveWhenWriteBlocked,
      allowUnarchiveWhenWriteBlocked,
      allowSnoozeWhenWriteBlocked,
      snoozeAction: canSnooze ? guardedSnooze : undefined,
      snoozeShortcut,
      taskActionShortcut,
    },
    dialog: canSnooze ? dialog : null,
    action: guardedSnooze,
    openCustom: () => setDialog('custom'),
    dismiss: () => setDialog(null),
    generation: owner.generation,
  };
}
