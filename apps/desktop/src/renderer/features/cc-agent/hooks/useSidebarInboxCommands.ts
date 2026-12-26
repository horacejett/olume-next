import { useEffect, useSyncExternalStore, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { isHandledCompletedTask } from '@cindy/maker-shared/live-task-priority';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useStableCallback } from '@/hooks/useStableCallback';
import type { Session } from '@/lib/ccAgent.types';
import { subscribeDesktopShortcutCommand, type DesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { isSecondaryWindow } from '@/lib/secondaryWindow';
import { toast } from '@/lib/toast';
import { subscribeInboxTaskCommand, type InboxTaskCommand } from '../lib/inboxTaskCommands';
import { canQueueOfflineSessionArchive } from '../lib/offlineSessionArchive';
import { isEmptyDraftSession } from '../lib/sessionDisplayTitle';
import { getVisibleInboxTargets, getVisibleSidebarSessionIds, isSessionRemovalRouteCurrent } from '../lib/sessionRemovalNavigation';
import { sessionRowKey } from '../sidebar/sessionRowKey';
import { getInboxWorkingRow } from '../sidebar/inboxWorkingRegistry';
import type { TaskInboxProps } from '../sidebar/TaskInbox';

interface Options {
  inbox: boolean;
  viewedId?: string;
  sessions: readonly Session[];
  inboxSource?: readonly Session[];
  sidebar: RefObject<HTMLElement | null>;
  urgentSet: ReadonlySet<string>;
  sidebarNotifications: ReadonlySet<string>;
  remoteWaitingRows: ReadonlySet<string>;
  onAction: TaskInboxProps['onAction'];
  onOpen: (session: Session) => void;
  canOpen: (target: { sessionId: string; deviceId?: string }) => boolean;
  settleMarkedRead: (session: Session, viewedId?: string) => void;
}

export function useSidebarInboxCommands({
  inbox, viewedId, sessions, inboxSource, sidebar, urgentSet, sidebarNotifications, remoteWaitingRows,
  onAction, onOpen, canOpen, settleMarkedRead,
}: Options) {
  const { t } = useTranslation();
  const owner = useSyncExternalStore(subscribeDataOwnerGeneration, getDataOwnerGeneration);
  const eligible = (session: Session) =>
    canOpen({ sessionId: session.id, deviceId: session.deviceLinkDeviceId });

  const perform = async (session: Session, action: InboxTaskCommand['action'], shortcut: boolean) => {
    const result = await onAction(session.id, action, session);
    if (!isDataOwnerGenerationCurrent(owner)) return;
    if (result === 'marked-read') {
      settleMarkedRead(session, viewedId);
      if (shortcut) toast.info(t('shortcuts.toast.taskMarkedDone'));
    } else if (shortcut && result === 'handled' && (inbox || !canQueueOfflineSessionArchive(session))) {
      toast.info(t(inbox ? 'shortcuts.toast.taskCompleted' : 'shortcuts.toast.taskArchived'), {
        duration: 5000,
        action: {
          label: t('shortcuts.toast.undo'),
          onClick: async () => {
            if (!isDataOwnerGenerationCurrent(owner) || !eligible(session)) return;
            const restored = await onAction(session.id, 'unarchive', session);
            if (restored === 'handled' && isDataOwnerGenerationCurrent(owner)) onOpen(session);
          },
        },
      });
    }
  };

  function currentTask(source = sessions) {
    if (!viewedId) return;
    const session = source.find(row => row.id === viewedId);
    if (!session || !isSessionRemovalRouteCurrent(viewedId, session.deviceLinkDeviceId) || !eligible(session)) return;
    return session;
  }

  const header = useStableCallback(({ session, action }: InboxTaskCommand) => {
    const current = currentTask(inboxSource);
    if (!inbox || !current || sessionRowKey(session) !== sessionRowKey(current)) return false;
    // 隐藏行由顶部的 useInboxWorkingTask 独立判定，提交时仍由生命周期复核运行与接管状态。
    if (getInboxWorkingRow(sessionRowKey(current))) return false;
    const archived = current.status === 'archived' || isHandledCompletedTask(current);
    if (archived !== (action === 'unarchive')) return false;
    void perform(current, action, false);
    return true;
  });

  const shortcut = useStableCallback((command: DesktopShortcutCommand) => {
    if (!isDataOwnerGenerationCurrent(owner)) return false;
    if (command.type === 'archive-or-complete-task') {
      const session = currentTask();
      if (!session || session.status !== 'active' || isEmptyDraftSession(session)) return false;
      if (inbox && (isHandledCompletedTask(session) || getInboxWorkingRow(sessionRowKey(session)) !== false)) return false;
      void perform(session, inbox ? 'complete' : 'archive', true);
      return true;
    }
    if (command.type !== 'session-next-attention') return false;
    const root = sidebar.current;
    const targets = inbox && root
      ? [...getVisibleInboxTargets(root).values()].map(target => target.sessionId)
      : getVisibleSidebarSessionIds(root);
    const pending = sessions.filter(session => session.status === 'active' && (
      urgentSet.has(session.id) || sidebarNotifications.has(session.id) || remoteWaitingRows.has(sessionRowKey(session))
    ) && eligible(session));
    const byId = new Map(pending.map(session => [session.id, session]));
    const visible = [...new Set(targets)].filter(id => byId.has(id));
    const candidates = visible.length ? visible : [...byId.keys()];
    if (!candidates.length) {
      toast.info(t('shortcuts.toast.noAttentionTasks'));
      return true;
    }
    const index = viewedId ? candidates.indexOf(viewedId) : -1;
    const next = byId.get(candidates[(index + 1) % candidates.length]);
    if (next) onOpen(next);
    return true;
  });
  useEffect(() => {
    if (isSecondaryWindow()) return;
    const stopHeader = subscribeInboxTaskCommand(header);
    const stopShortcut = subscribeDesktopShortcutCommand(shortcut, { priority: 'primary' });
    return () => { stopHeader(); stopShortcut(); };
  }, [owner, header, shortcut]);
}
