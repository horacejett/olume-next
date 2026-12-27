import { isOfflineArchiveIntent } from '@cindy/maker-shared/offline-inbox-intent';
import { useOfflineInboxIntent } from '@/features/device-link/offlineInboxIntentsStore';
import { canQueueOfflineSessionArchive } from '../lib/offlineSessionArchive';
import { readTaskSharingState } from '../lib/taskArchiveSharing';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  parseSharedTaskPeer,
  SHARED_TASK_HOST_CHANNEL,
  type SharedTaskHostState,
} from '@cindy/device-link';
import type { Session } from '@/lib/ccAgent.types';
import { SharedTaskButton } from '@/features/device-link/SharedTaskButton';
import {
  SharedTaskExitDialog,
  type SharedTaskExitTarget,
} from '@/features/device-link/SharedTaskExitDialog';
import { useAuth } from '@/contexts/AuthContext';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import { toast } from '@/lib/toast';
import { sharedTaskErrorKey } from '@/features/device-link/sharedTaskCompatibility';
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubTrigger,
  DropdownMenuSubContent,
} from '@/components/ui/dropdown-menu';
import { isEmptyDraftSession } from '../lib/sessionDisplayTitle';
import { AddRemoteProjectDialog } from '@/components/new-chat/AddRemoteProjectDialog';
import {
  TaskMoveSubmenu,
  moveRemoteTaskProject,
  type TaskMoveDestination,
} from './TaskMoveSubmenu';
import { TaskMigrationDialog } from './TaskMigrationDialog';
import { MENU_ITEM_CLASS, MENU_ROW_CLASS } from './menuStyles';
import { isTeammateOwnInboxTask } from '@cindy/maker-shared/live-task-priority';
import { isTeammateProjectPath } from '@cindy/maker-shared/teammate-project';
import { sessionTaskProjectDirectory } from '@cindy/maker-shared/worktree-paths';
import { useAllProjectInfo } from '../hooks/useProjectInfo';
import { useAppShortcutDisplay } from '@/hooks/useAppShortcut';
import { setSessionNotificationsMuted } from './sessionNotificationMute';
import { isSessionProjectNotificationsMuted } from '@cindy/maker-shared/project-alias-sync';
import { SessionProjectSettingsDialog } from './SessionProjectMenuButton';
import { SessionSnoozeCustomDialog, SessionSnoozeSubmenu, type SnoozeAction } from './SessionSnoozeAction';

// 只有具备按设备排队和撤销能力的侧栏提供此入口，其他菜单保留原有只读限制。
export const SidebarOfflineArchive = createContext<(
  (id: string, action: 'archive' | 'unarchive', session: Session) => void
) | null>(null);

interface Props {
  session: Session;
  open: boolean;
  writeBlocked: boolean;
  statusNotice?: ReactNode;
  copyOnly?: boolean;
  onMenuEscape?: () => void;
  snoozeAction?: SnoozeAction;
  snoozeShortcut?: string;
  taskActionShortcut?: string;
  allowSnoozeWhenWriteBlocked?: boolean;
  allowArchiveWhenWriteBlocked?: boolean;
  allowUnarchiveWhenWriteBlocked?: boolean;
  onComplete?: () => void;
  inboxActionBlocked?: boolean;
  reopenHandled?: boolean;
  sideOffset?: number;
  returnFocus: () => void;
  onRename: () => void;
  onPin: () => void;
  onArchive: () => void;
  onUnarchive: () => void;
  onDelete: () => void;
  onOpenInNewWindow: () => void;
  move: ReactNode;
  tags: ReactNode;
  copy: ReactNode;
  exportShare: ReactNode;
}

type SharingDialog =
  | { kind: 'manage' }
  | { kind: 'custom-snooze' }
  | { kind: 'migration'; destination?: TaskMoveDestination }
  | { kind: 'browse-project' }
  | { kind: 'project-settings' }
  | SharedTaskExitTarget;

/** One menu order for the header, text rows and cards. Keep row-specific action handlers. */
export function SessionTaskMenu(props: Props) {
  const [dialog, setDialog] = useState<SharingDialog | null>(null);
  // Do not mount sharing controls for every idle sidebar row.
  if (!props.open && !dialog) return null;
  // 搜索结果尚未确认归属时，不挂载共享、标签和移动入口，也不发起它们的查询。
  if (props.copyOnly) {
    if (!props.open) return null;
    return (
      <DropdownMenuContent
        align="start"
        sideOffset={props.sideOffset}
        onEscapeKeyDown={props.onMenuEscape}
        className="min-w-32 overflow-hidden"
        onClick={(event) => event.stopPropagation()}
      >
        {props.statusNotice}
        {props.copy}
      </DropdownMenuContent>
    );
  }
  return <ActiveSessionTaskMenu {...props} dialog={dialog} setDialog={setDialog} />;
}

function ActiveSessionTaskMenu({
  session,
  open,
  onMenuEscape,
  writeBlocked,
  snoozeAction,
  snoozeShortcut,
  taskActionShortcut,
  allowSnoozeWhenWriteBlocked = false,
  allowArchiveWhenWriteBlocked = false,
  allowUnarchiveWhenWriteBlocked = false,
  onComplete,
  inboxActionBlocked = false,
  reopenHandled = false,
  sideOffset = 4,
  returnFocus,
  onRename,
  onPin,
  onArchive,
  onUnarchive,
  onDelete,
  onOpenInNewWindow,
  move,
  tags,
  copy,
  exportShare,
  dialog,
  setDialog,
}: Props & {
  dialog: SharingDialog | null;
  setDialog: (dialog: SharingDialog | null) => void;
}) {
  const { t } = useTranslation();
  const { dataOwnerId } = useAuth();
  const ownerGeneration = getDataOwnerGeneration().generation;
  const peer = parseSharedTaskPeer(session.deviceLinkDeviceId ?? '');
  const guest = peer?.role === 'host';
  const [sharing, setSharing] = useState<SharedTaskHostState | null>(null);
  const [copying, setCopying] = useState(false);
  const copyPending = useRef(false);
  const copyEpoch = useRef(0);
  useEffect(() => {
    copyPending.current = false;
    setCopying(false);
    return () => {
      copyEpoch.current++;
    };
  }, [dataOwnerId, ownerGeneration]);
  useEffect(() => {
    if (!open || guest || session.status !== 'active') return;
    let disposed = false;
    const owner = getDataOwnerGeneration();
    setSharing(null);
    const load = async () => {
      try {
        const result = await readTaskSharingState({ id: session.id, deviceLinkDeviceId: session.deviceLinkDeviceId });
        if (!disposed && isDataOwnerGenerationCurrent(owner)) setSharing(result);
      } catch {
        /* Management retains its existing retry and upgrade UI. */
      }
    };
    void load();
    return () => {
      disposed = true;
    };
  }, [
    open,
    guest,
    session.id,
    session.status,
    session.deviceLinkDeviceId,
    dataOwnerId,
    ownerGeneration,
  ]);
  const hosted = sharing?.detail?.status === 'active' ? sharing.detail : null;
  const copyInvitation = async () => {
    if (!hosted || copyPending.current) return;
    copyPending.current = true;
    setCopying(true);
    const owner = getDataOwnerGeneration();
    const captured = copyEpoch.current;
    const current = () => captured === copyEpoch.current && isDataOwnerGenerationCurrent(owner);
    try {
      const command = { action: 'invite' as const, sharedTaskId: hosted.sharedTaskId };
      const result = (await (session.deviceLinkDeviceId
        ? window.electronAPI.deviceLink.invoke(
            session.deviceLinkDeviceId,
            SHARED_TASK_HOST_CHANNEL,
            [command],
          )
        : window.electronAPI.sharedTask.host(command))) as { invitation: string; invitationLink?: string };
      if (!current()) return;
      try {
        await navigator.clipboard.writeText(result.invitationLink
          ? t('sharedTask.invitationMessage', { title: hosted.title || session.title, link: result.invitationLink })
          : result.invitation);
      } catch {
        if (current()) toast.error(t('sharedTask.invitationCopyFailed'));
        return;
      }
      if (current()) toast.success(t('sharedTask.invitationCopied'));
    } catch (error) {
      if (current()) toast.error(t(sharedTaskErrorKey(error)));
    } finally {
      if (current()) {
        copyPending.current = false;
        setCopying(false);
      }
    }
  };
  const openSharing = () => {
    if (guest && peer)
      setDialog({
        kind: 'leave',
        sharedTaskId: peer.sharedTaskId,
        title: session.title,
        peer: session.deviceLinkDeviceId!,
      });
    else if (hosted)
      setDialog({
        kind: 'close',
        sharedTaskId: hosted.sharedTaskId,
        title: session.title,
        hostDeviceId: session.deviceLinkDeviceId || undefined,
      });
    else setDialog({ kind: 'manage' });
  };
  const dismissDialog = () => {
    setDialog(null);
    // Restore the row after the confirmation's focus scope has unmounted.
    requestAnimationFrame(returnFocus);
  };
  const archived = session.status === 'archived';
  const empty = isEmptyDraftSession(session);
  const ownerActionsBlocked = writeBlocked || guest;
  const { local: projectInfo, remote: remoteInfo } = useAllProjectInfo();
  const projectNotificationsMuted = isSessionProjectNotificationsMuted(
    session,
    remoteInfo,
    { localSnapshot: projectInfo },
  );
  const muteShortcut = useAppShortcutDisplay('toggle-task-mute');
  const projectDirectory = sessionTaskProjectDirectory(session);
  const showProjectSettings = !ownerActionsBlocked && !session.deviceLinkDeviceId &&
    session.workspaceKind === 'project' && !!projectDirectory?.trim() &&
    !isTeammateOwnInboxTask(session) && !isTeammateProjectPath(projectDirectory) &&
    (projectInfo?.settingsVersion ?? 0) >= 6;
  const canSnooze = snoozeAction && !archived && !empty && !guest && !inboxActionBlocked &&
    (!ownerActionsBlocked || allowSnoozeWhenWriteBlocked);
  useEffect(() => {
    if (!canSnooze && dialog?.kind === 'custom-snooze') setDialog(null);
    if (!showProjectSettings && dialog?.kind === 'project-settings') setDialog(null);
  }, [canSnooze, showProjectSettings, dialog, setDialog]);
  const offlineArchive = useContext(SidebarOfflineArchive);
  const pendingIntent = useOfflineInboxIntent(session.deviceLinkDeviceId, session.id);
  const queued = isOfflineArchiveIntent(pendingIntent);
  const routeOffline = !guest && offlineArchive && (archived ? queued : canQueueOfflineSessionArchive(session))
    ? () => offlineArchive(session.id, archived ? 'unarchive' : 'archive', session)
    : null;
  const item = (key: string, action: () => void, disabled = false, shortcut?: string) => (
    <DropdownMenuItem className={MENU_ITEM_CLASS} disabled={disabled} onSelect={action}>
      {t(`ccAgent.sidebar.sessionMenu.${key}`)}
      {shortcut && <DropdownMenuShortcut aria-hidden>{shortcut}</DropdownMenuShortcut>}
    </DropdownMenuItem>
  );
  const separator = <DropdownMenuSeparator />;
  return (
    <div
      className="contents"
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <DropdownMenuContent
        align="start"
        sideOffset={sideOffset}
        onEscapeKeyDown={onMenuEscape}
        className="min-w-32 overflow-hidden"
        onClick={(event) => event.stopPropagation()}
        onCloseAutoFocus={(event) => {
          if (dialog) event.preventDefault();
        }}
      >
        {!guest && (
          <>
            {!archived &&
              !empty &&
              item(session.pinnedAt != null ? 'unpin' : 'pin', onPin, ownerActionsBlocked)}
            {!archived && !empty && !session.deviceLinkDeviceId && (
              <DropdownMenuItem
                className={MENU_ITEM_CLASS}
                disabled={ownerActionsBlocked || projectNotificationsMuted}
                onSelect={() => {
                  if (projectNotificationsMuted) return;
                  void setSessionNotificationsMuted(
                    session,
                    session.notificationsMuted !== true,
                  ).catch(() => toast.error(t('ccAgent.sidebar.muteNotificationsFailed')));
                }}
              >
                {t(
                  projectNotificationsMuted
                    ? 'ccAgent.sidebar.sessionMenu.muteNotifications'
                    : session.notificationsMuted
                      ? 'ccAgent.sidebar.sessionMenu.unmuteNotifications'
                      : 'ccAgent.sidebar.sessionMenu.muteNotifications',
                )}
                {projectNotificationsMuted ? (
                  <span className="ml-auto text-12 text-[var(--text-tertiary)]">
                    {t('ccAgent.sidebar.sessionMenu.mutedByProject')}
                  </span>
                ) : muteShortcut ? (
                  <DropdownMenuShortcut aria-hidden>{muteShortcut}</DropdownMenuShortcut>
                ) : null}
              </DropdownMenuItem>
            )}
            {canSnooze && (
              <SessionSnoozeSubmenu
                session={session}
                action={snoozeAction}
                shortcut={snoozeShortcut}
                onCustom={() => setDialog({ kind: 'custom-snooze' })}
              />
            )}
            {item('rename', onRename, ownerActionsBlocked)}
            {tags}
            {separator}
            {copy}
          </>
        )}
        {session.status === 'active' &&
          (hosted && !guest ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger className={MENU_ROW_CLASS}>
                <span className="flex-1">{t('sharedTask.manageSharing')}</span>
                <ChevronRight
                  size={14}
                  className="ml-2 shrink-0 text-[var(--cmd-palette-item-meta)]"
                  aria-hidden
                />
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                sideOffset={4}
                onEscapeKeyDown={onMenuEscape}
                className="min-w-40"
              >
                <DropdownMenuItem
                  className={MENU_ITEM_CLASS}
                  disabled={copying || writeBlocked}
                  onSelect={(event) => {
                    event.preventDefault();
                    void copyInvitation();
                  }}
                >
                  {t('sharedTask.invite')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className={MENU_ITEM_CLASS}
                  disabled={copying}
                  onSelect={() => setDialog({ kind: 'manage' })}
                >
                  {t('sharedTask.manageMembers')}
                </DropdownMenuItem>
                {separator}
                <DropdownMenuItem
                  className={MENU_ITEM_CLASS}
                  disabled={copying}
                  onSelect={openSharing}
                >
                  {t('sharedTask.cancelSharing')}
                </DropdownMenuItem>
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : (
            <DropdownMenuItem className={MENU_ITEM_CLASS} onSelect={openSharing}>
              {t(guest ? 'sharedTask.leaveShort' : 'sharedTask.title')}
            </DropdownMenuItem>
          ))}
        {!guest && (
          <>
            {!archived && !empty && !session.remoteHostId && (
              <TaskMoveSubmenu
                session={session}
                disabled={ownerActionsBlocked}
                localProjects={move}
                onMenuEscape={onMenuEscape}
                onMigration={(destination) => setDialog({ kind: 'migration', destination })}
                onBrowseRemote={() => setDialog({ kind: 'browse-project' })}
              />
            )}
            {exportShare}
            {!archived && !empty && (
              <>
                {separator}
                {item('openInNewWindow', onOpenInNewWindow, ownerActionsBlocked)}
              </>
            )}
            {showProjectSettings && (
              <>
                {separator}
                <DropdownMenuItem
                  className={MENU_ITEM_CLASS}
                  onSelect={() => setDialog({ kind: 'project-settings' })}
                >
                  {t('projectSettings.title')}
                </DropdownMenuItem>
              </>
            )}
            {separator}
            {onComplete && !archived && !empty && !reopenHandled && (
              <DropdownMenuItem
                className={MENU_ITEM_CLASS}
                disabled={!!hosted || inboxActionBlocked || (ownerActionsBlocked && !allowArchiveWhenWriteBlocked)}
                onSelect={onComplete}
              >
                {t('ccAgent.sidebar.inbox.complete')}
                {taskActionShortcut && <DropdownMenuShortcut aria-hidden>{taskActionShortcut}</DropdownMenuShortcut>}
              </DropdownMenuItem>
            )}
            {archived || reopenHandled
              ? item('unarchive', routeOffline ?? onUnarchive,
                  inboxActionBlocked || (ownerActionsBlocked && !routeOffline && !allowUnarchiveWhenWriteBlocked))
              : !empty && item('archived', routeOffline ?? onArchive,
                  (!!onComplete && !!hosted) || inboxActionBlocked || (ownerActionsBlocked && !routeOffline && !allowArchiveWhenWriteBlocked),
                  onComplete ? undefined : taskActionShortcut)}
            {item('delete', onDelete, ownerActionsBlocked)}
          </>
        )}
      </DropdownMenuContent>
      {canSnooze && dialog?.kind === 'custom-snooze' && (
        <SessionSnoozeCustomDialog action={snoozeAction} session={session} onDismiss={dismissDialog} />
      )}
      {dialog?.kind === 'manage' && (
        <SharedTaskButton
          session={session}
          dialogControl={{
            onDismiss: () => setDialog(null),
            returnFocus,
          }}
        />
      )}
      {showProjectSettings && dialog?.kind === 'project-settings' && (
        <SessionProjectSettingsDialog session={session} onClose={dismissDialog} />
      )}
      {dialog?.kind === 'migration' && (
        <TaskMigrationDialog
          session={session}
          destination={dialog.destination}
          onDismiss={dismissDialog}
        />
      )}
      {dialog?.kind === 'browse-project' && session.deviceLinkDeviceId && (
        <AddRemoteProjectDialog
          open
          onOpenChange={(open) => {
            if (!open) dismissDialog();
          }}
          initialDeviceId={session.deviceLinkDeviceId}
          fixedDeviceId={session.deviceLinkDeviceId}
          title={t('ccAgent.sidebar.sessionMenu.moveToProject')}
          confirmText={t('ccAgent.sidebar.sessionMenu.moveToProject')}
          errorText={t('taskMove.failed')}
          onProjectAdded={async (target) => {
            if (target.kind !== 'device-link' || target.deviceId !== session.deviceLinkDeviceId)
              throw new Error('MIGRATION_ACCESS_REVOKED');
            await moveRemoteTaskProject(session, target.path);
          }}
        />
      )}
      {dialog &&
        dialog.kind !== 'browse-project' &&
        dialog.kind !== 'project-settings' &&
        dialog.kind !== 'custom-snooze' &&
        dialog.kind !== 'manage' &&
        dialog.kind !== 'migration' && (
          <SharedTaskExitDialog
            target={dialog}
            onDismiss={dismissDialog}
            onComplete={dismissDialog}
          />
        )}
    </div>
  );
}
