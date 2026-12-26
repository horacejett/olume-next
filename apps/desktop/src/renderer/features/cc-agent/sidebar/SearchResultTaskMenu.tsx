import { isTaskListSession } from '@cindy/maker-shared/session-identity';
import { useCallback, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { isSharedTaskPeer } from '@cindy/device-link';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../../../shared/sessionSource';

import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { TaskTagEditor, TaskTagMenuSection } from '@/features/task-tags/TaskTags';
import { buildSessionDeepLink } from '@/lib/deepLink';
import { createLogger } from '@/lib/logger';
import { toast } from '@/lib/toast';
import { isEmptyDraftSession } from '../lib/sessionDisplayTitle';
import { MENU_ITEM_CLASS } from './menuStyles';
import { SessionProjectMoveSubmenu } from './SessionProjectMoveSubmenu';
import { SessionShareExportDialog } from './SessionShareExportDialog';
import { SessionTaskMenu } from './SessionTaskMenu';
import {
  type SearchResultTaskMenuActions,
  type SearchResultTaskMenuProps,
} from './searchResultTaskMenuModel';

export {
  buildFallbackSessionFromSearchSummary,
  canOpenSearchResultTaskMenu,
  CONVERSATION_SEARCH_KEEPALIVE_SELECTOR,
  useHydratedSearchSession,
  type SearchResultTaskMenuActions,
  type SearchResultTaskMenuProps,
  type SearchSessionHydrationStatus,
} from './searchResultTaskMenuModel';

const log = createLogger('SearchResultTaskMenu');

export function createSearchResultTaskMenuActions(
  actions: Omit<SearchResultTaskMenuActions, 'MenuComponent'>,
): SearchResultTaskMenuActions {
  return {
    ...actions,
    MenuComponent: SearchResultTaskMenu,
  };
}

export function SearchResultTaskMenu(props: SearchResultTaskMenuProps) {
  const { menuPos, isEditing, onCloseMenu } = props;
  return (
    <DropdownMenu open={!isEditing && menuPos !== null} onOpenChange={(open) => {
      if (!open) onCloseMenu();
    }}>
      {!isEditing && <DropdownMenuTrigger asChild>
        <span aria-hidden style={{
          position: 'fixed', left: menuPos?.x ?? 0, top: menuPos?.y ?? 0,
          width: 0, height: 0, pointerEvents: 'none',
        }} />
      </DropdownMenuTrigger>}
      <SessionTaskMenuBody {...props} open={!isEditing && menuPos !== null} />
    </DropdownMenu>
  );
}

type SessionTaskMenuBodyProps = Omit<SearchResultTaskMenuProps, 'actions' | 'menuPos' | 'isEditing'> &
  Pick<ComponentProps<typeof SessionTaskMenu>, 'open'> & {
    onDeleteSuccess?: () => void;
    actions: SearchResultTaskMenuActions;
  };

export function SessionTaskMenuBody({
  session,
  isLiveInStore,
  hydrationStatus = 'ready',
  onRetryHydration,
  open,
  actions,
  onCloseMenu,
  onStartRename,
  onOutOfWindowPatch,
  returnFocus,
  onDeleteSuccess,
}: SessionTaskMenuBodyProps) {
  const { t } = useTranslation();
  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  const [shareExportOpen, setShareExportOpen] = useState(false);

  const isPinned = session.pinnedAt != null;
  const isEmpty = isEmptyDraftSession(session);
  const deviceId = session.deviceLinkDeviceId;
  const remoteWritesBlocked = !!deviceId && (
    isSharedTaskPeer(deviceId) || session.deviceLinkConnectionStatus !== 'connected' ||
    actions.getRemoteConnectionStatus?.(deviceId) !== 'connected'
  );
  const menuWritesBlocked = hydrationStatus !== 'ready' || remoteWritesBlocked ||
    session.status === 'deleted' || !isTaskListSession(session) || !!session.hiddenAt ||
    (!!session.source && !DESKTOP_TASK_LIST_SESSION_SOURCES.includes(session.source));

  const handlePinSelect = async () => {
    if (menuWritesBlocked) return;
    const patchRemote = !isLiveInStore && !!deviceId;
    if (patchRemote) onOutOfWindowPatch({ pinnedAt: isPinned ? null : new Date().toISOString() });
    try {
      const ok = await actions.onTogglePin(session.id, isPinned, session);
      if (ok === false && patchRemote) onOutOfWindowPatch({ pinnedAt: session.pinnedAt });
    } catch (error) {
      if (patchRemote) onOutOfWindowPatch({ pinnedAt: session.pinnedAt });
      log.warn('搜索任务置顶失败', error);
      toast.error(t('ccAgent.sidebar.pinFailed'));
    }
  };

  const handleDeleteSelect = () => {
    if (onDeleteSuccess) void actions.onAction(session.id, 'delete', session, onDeleteSuccess);
    else void actions.onAction(session.id, 'delete', session);
  };

  const handleCopyDeepLinkSelect = useCallback(async () => {
    const link = buildSessionDeepLink(session.id, { deviceId: session.deviceLinkDeviceId });
    try {
      await navigator.clipboard.writeText(link);
      toast.success(t('ccAgent.sidebar.deepLink.copied'));
    } catch (err) {
      log.warn('clipboard write failed', err);
      toast.warning(t('ccAgent.sidebar.deepLink.copyFailed'));
    }
  }, [session.deviceLinkDeviceId, session.id, t]);

  const handleMoveToProjectSelect = useCallback(
    (workingDir: string) => {
      void actions.onMoveSession?.(session.id, { kind: 'project', workingDir }, session);
    },
    [actions, session],
  );

  const handleMoveToProjectBrowse = useCallback(() => {
    void actions.onMoveSession?.(session.id, { kind: 'browseProject' }, session);
  }, [actions, session]);

  // 菜单使用不可聚焦的坐标锚点。仅在浮层卸载且没有其他控件接管焦点时返回结果行。
  const restoreRowFocus = useCallback(() => {
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) returnFocus();
    });
  }, [returnFocus]);

  const handleMoveToNewProject = useCallback(() => {
    void actions.onMoveSession?.(session.id, { kind: 'newProject', returnFocus: restoreRowFocus }, session);
  }, [actions, session, restoreRowFocus]);

  const handleMoveToDialogue = useCallback(() => {
    void actions.onMoveSession?.(session.id, { kind: 'dialogue' }, session);
  }, [actions, session]);

  const handleExportShareSelect = useCallback(() => {
    if (menuWritesBlocked) return;
    setShareExportOpen(true);
  }, [menuWritesBlocked]);

  const localTask = !menuWritesBlocked && !isEmpty && !session.remoteHostId && !session.deviceLinkDeviceId;
  const canMoveToProject = localTask && Boolean(actions.onMoveSession) && session.status !== 'archived';
  const canExportShare = localTask;

  const statusNotice =
    hydrationStatus === 'loading' ? (
      <>
        <div role="status" className="px-2 py-1 text-xs text-[var(--cmd-palette-item-meta)]">
          {t('taskMove.loading')}
        </div>
        <DropdownMenuSeparator />
      </>
    ) : hydrationStatus === 'failed' ? (
      <>
        <DropdownMenuItem
          className={MENU_ITEM_CLASS}
          onSelect={(event) => {
            event.preventDefault();
            onRetryHydration?.();
          }}
        >
          {t('taskMove.retry')}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
      </>
    ) : null;

  const tagMenu = menuWritesBlocked ? null : (
    <TaskTagMenuSection
      session={session}
      onMore={() => {
        setTagEditorOpen(true);
        onCloseMenu();
      }}
    />
  );

  const copySessionIdSubmenu = (
    <DropdownMenuItem onSelect={() => void handleCopyDeepLinkSelect()} className={MENU_ITEM_CLASS}>
      {t('ccAgent.sidebar.sessionMenu.copySessionLink')}
    </DropdownMenuItem>
  );

  const exportShareMenuItem = canExportShare ? (
    <DropdownMenuItem onSelect={handleExportShareSelect} className={MENU_ITEM_CLASS}>
      {t('ccAgent.sidebar.sessionMenu.exportShare')}
    </DropdownMenuItem>
  ) : null;

  const moveToProjectSubmenu = canMoveToProject ? (
    <SessionProjectMoveSubmenu
      projectOptions={actions.projectOptions ?? []}
      currentSession={session}
      isDialogue={session.workspaceKind === 'dialogue'}
      onSelectProject={handleMoveToProjectSelect}
      onBrowseProject={handleMoveToProjectBrowse}
      onNewProject={handleMoveToNewProject}
      onMoveToDialogue={handleMoveToDialogue}
    />
  ) : null;

  return (
    <>
      <SessionTaskMenu
        key={`${session.deviceLinkDeviceId ?? ''}:${session.id}:${menuWritesBlocked}`}
        session={session}
        open={open}
        sideOffset={2}
        writeBlocked={menuWritesBlocked}
        copyOnly={menuWritesBlocked}
        statusNotice={statusNotice}
        onMenuEscape={restoreRowFocus}
        returnFocus={returnFocus}
        onRename={() => {
          // 编辑态会卸载触发器，先清掉菜单坐标，防止取消或提交后菜单重新弹出。
          onCloseMenu();
          onStartRename();
        }}
        onPin={() => void handlePinSelect()}
        onArchive={() => void actions.onAction(session.id, 'archive', session)}
        onUnarchive={() => void actions.onAction(session.id, 'unarchive', session)}
        onDelete={handleDeleteSelect}
        onOpenInNewWindow={() => void window.electronAPI.maker.openSessionInNewWindow(session.id, deviceId)}
        move={moveToProjectSubmenu}
        tags={tagMenu}
        copy={copySessionIdSubmenu}
        exportShare={exportShareMenuItem}
      />
      {!menuWritesBlocked && tagEditorOpen && (
        <TaskTagEditor
          session={session}
          onClose={() => {
            setTagEditorOpen(false);
            restoreRowFocus();
          }}
        />
      )}
      {canExportShare && shareExportOpen && (
        <SessionShareExportDialog
          open={shareExportOpen}
          sessionId={session.id}
          onOpenChange={setShareExportOpen}
        />
      )}
    </>
  );
}
