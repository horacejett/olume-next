import { deviceDisplayName } from '@/lib/deviceName';
import { SessionTaskMenu } from './sidebar/SessionTaskMenu';
import { TaskMigrationStatus } from './TaskMigrationStatus';
/**
 * SessionContentHeader — 会话视图注入 ContentHeader 的中部内容
 * ---------------------------------------------------------------------------
 * Codex 风格布局后，右侧内容区顶栏（ContentHeader Shell）中部由路由视图注入。
 * 本组件即 cc-agent 会话视图注入的内容：
 *   - Pin 指示 + 会话标题（截断显示，双击进入行内重命名 —— 与 SessionItem 同交互）
 *   - ··· 菜单：与 SessionItem 右键菜单同一套条目、变体与分组顺序（标准 /
 *     Draft / Archived 三分支），含「移动到项目」子菜单与「导出会话…」入口
 *
 * 动作实现说明：
 *   - rename / pin / move 与 CCAgentSidebarUpper 的对应 handler 同款乐观更新 +
 *     失败回滚。pin 不调用 sidebar 的 filter.promotePin、move 不做目标项目
 *     节点的自动展开（两者都是 CCAgentSidebarUpper 实例内 state，header 拿
 *     不到）—— 排序 / 展开走各自的兜底行为，差异可接受。
 *   - archive / delete / unarchive 的执行序列走 useSessionLifecycleActions
 *     （与 CCAgentSidebarUpper 共用同一实现），本组件只保留前置检查与确认
 *     弹窗。操作的恒为"当前打开的会话"，activeSessionId 传 session.id。
 *
 * 拖拽区：本组件渲染在 drag region 内，默认继承窗口拖拽；只有真正需要点击 /
 * 输入的控件挖 no-drag 洞，避免标题和 git 信息整块变成不可拖区域。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Ellipsis, MessagesSquare, Pin } from 'lucide-react';
import { sessionProjectDirectory } from '@cindy/maker-shared/worktree-paths';
import { SessionProjectMenuButton } from './sidebar/SessionProjectMenuButton';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';

import { cn } from '@/lib/utils';
import { toast } from '@/lib/toast';
import { useAllProjectInfo } from './hooks/useProjectInfo';
import { isSessionProjectNotificationsMuted } from '@cindy/maker-shared/project-alias-sync';
import { setSessionNotificationsMuted } from './sidebar/sessionNotificationMute';
import type { Session } from '@/lib/ccAgent.types';
import * as sessionService from '@/lib/sessionService';
import { buildSessionDeepLink } from '@/lib/deepLink';
import { createLogger } from '@/lib/logger';
import {
  prefetchDirtyWorktreeForRemoval,
  resolveWorktreeRemovalPreflight,
} from '@/lib/worktreeRemovalWarning';
import { useCCSessions } from '@/hooks/useCCSessions';
import { useHiddenProjects } from './hooks/useHiddenProjects';
import { useSessionRunningStatus } from '@/hooks/useSessionRunningStatus';
import { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import { DropdownMenu, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { WINDOW_NO_DRAG_STYLE, useManualWindowDrag } from '@/components/layout/windowDrag';
import { useTaskProjectMove } from './sidebar/useTaskProjectMove';
import { useRegisterContentHeader } from '../feature-context';
import { useSessionLifecycleActions } from './hooks/useSessionLifecycleActions';
import { useSessionHeaderInboxActions } from './hooks/useSessionHeaderInboxActions';
import { isSessionRemovalRouteCurrent } from './lib/sessionRemovalNavigation';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { useAppShortcut } from '@/hooks/useAppShortcut';
import { subscribeDesktopShortcutCommand } from '@/lib/desktopShortcutCommands';
import { SessionSnoozeCustomDialog, SessionSnoozePickerDialog } from './sidebar/SessionSnoozeAction';
import {
  getSessionDisplayTitle,
  isEmptyDraftSession,
  toStoredSessionTitle,
} from './lib/sessionDisplayTitle';
import {
  getVisibleSidebarSessionIds,
  pickSessionIdAfterRemoval,
} from './lib/sessionRemovalNavigation';
import { resolveSessionRoute } from '@/lib/orcaSessionIdentity';
import { GitContextBadge } from './GitContextBadge';
import { OrcaRemoteLeadBadge } from './OrcaRemoteLeadBadge';
import { BotTaskOwnerChip } from '@/features/bots/BotTaskOwnerChip';
import { SessionRenameInput } from './SessionRenameInput';
import { useSessionBoundSchedules } from '@/features/scheduler/lib/scheduleSessionBinding';
import { ScheduleBindingBadge } from './sidebar/ScheduleBindingBadge';
import { RemoteProjectIcon } from './sidebar/RemoteProjectIcon';
import { VendorIcon, agentKindToVendor } from '@/components/sidebar/VendorIcon';
import { MENU_ITEM_CLASS } from './sidebar/menuStyles';
import { SessionProjectMoveSubmenu } from './sidebar/SessionProjectMoveSubmenu';
import type { SessionMoveTarget } from './sidebar/sessionMoveTarget';
import { SessionShareExportDialog } from './sidebar/SessionShareExportDialog';
import { getSessionDeviceId, useRemoteProjectSessions } from '@/features/device-link/remoteProjectsStore';
import { isRemoteSessionWriteBlocked } from './lib/remoteSessionWriteGuard';
import { Tip } from '@/components/ui/tooltip';
import { Spinner } from '@/components/ui/spinner';
import { TaskTagDots, TaskTagMenuSection, TaskTagEditor } from '@/features/task-tags/TaskTags';
import { isSharedTaskPeer } from '@cindy/device-link';
import { useDeviceLinkDeviceList } from '@/features/device-link/useDeviceLinkDeviceList';
import { useProviderShareAgentDevices } from '@/features/provider-share/useProviderShareAgentDevices';

const log = createLogger('SessionContentHeader');

/**
 * 任务在本机、Agent 在同账号另一台电脑上运行:标明那台电脑，离线时如实提示(不自动改在本机跑)。
 * 图标与侧栏同款:Agent 图标 + 右上信号波纹。
 */
function AgentDeviceIndicator({
  deviceId,
  agentKind,
}: {
  deviceId: string;
  agentKind: Session['agentKind'];
}) {
  const { t } = useTranslation();
  const devices = useDeviceLinkDeviceList();
  // 分享来的供应商(`share:<id>`)不在同账号设备列表里，名字取自已收到的分享。
  const { nameFor: providerShareDeviceName } = useProviderShareAgentDevices();
  const device = devices?.find((item) => item.deviceId === deviceId);
  const name = deviceDisplayName(deviceId, device?.name || providerShareDeviceName(deviceId));
  const offline = device ? !device.online : false;
  const vendor = agentKindToVendor(agentKind);
  return (
    <Tip
      text={t(
        offline ? 'ccAgent.sessionHeader.agentDeviceOffline' : 'ccAgent.sessionHeader.agentDevice',
        { device: name },
      )}
    >
      <span
        role="img"
        aria-label={t('ccAgent.sessionHeader.agentDevice', { device: name })}
        className="inline-flex"
        style={WINDOW_NO_DRAG_STYLE}
      >
        {/* 波纹向右上溢出约 3px,右边距比其它标题前缀图标多留一些。 */}
        <VendorIcon
          vendor={vendor}
          size={vendor === 'cc' ? 14 : 13}
          remote
          colorClassName="text-[var(--cmd-palette-item-meta)]"
          className={cn('mr-2', offline && 'opacity-75')}
        />
      </span>
    </Tip>
  );
}

/**
 * 注册器组件：由路由直挂的 CCAgentSessionView 条件渲染（仅当该实例"拥有"
 * 当前路由时），把 SessionContentHeader 注进 ContentHeader 槽位。
 *
 * 为什么用条件挂载组件而不是在 CCAgentSessionView 里直接调 hook：
 * CCAgentSessionView 会被多处内嵌复用（workdir-browse 的 chat rail、Orca
 * worker 面板都会再挂一个实例）。如果 hook 无条件跑，内嵌实例会用 null /
 * 自己的 session 把路由主实例注册的内容覆盖掉。条件渲染本组件 = 条件执行
 * 注册，卸载时槽位自动清空。
 */
export function SessionContentHeaderRegistration({
  session,
  remoteSessionUnavailable = false,
  remoteSyncing = false,
  readOnly = false,
}: {
  session: Session;
  remoteSessionUnavailable?: boolean;
  remoteSyncing?: boolean;
  readOnly?: boolean;
}) {
  useRegisterContentHeader(
    useMemo(
      () => (
        <SessionContentHeader
          session={session}
          remoteSessionUnavailable={remoteSessionUnavailable}
          remoteSyncing={remoteSyncing}
          readOnly={readOnly}
        />
      ),
      [readOnly, session, remoteSessionUnavailable, remoteSyncing],
    ),
  );
  return null;
}

interface SessionContentHeaderProps {
  session: Session;
  remoteSessionUnavailable?: boolean;
  remoteSyncing?: boolean;
  readOnly?: boolean;
}

export function SessionContentHeader({
  session: sessionProp,
  remoteSessionUnavailable = false,
  remoteSyncing = false,
  readOnly = false,
}: SessionContentHeaderProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { sessions, patchLocal } = useCCSessions();
  const remoteProjectSessions = useRemoteProjectSessions();
  // 注册内容可能在切换账号后多留一帧，只有路由重新提交的任务才能使用新账号。
  const sessionOwner = useMemo(() => getDataOwnerGeneration(), [sessionProp]);
  const routeSessionById = useMemo(
    () => new Map([...sessions, ...remoteProjectSessions].map((s) => [s.id, s])),
    [sessions, remoteProjectSessions],
  );
  // 显示数据优先取 sessionsStore 的最新快照：本组件的 rename / pin 走
  // patchLocal 乐观更新,store 立即反映;而 prop 来自 CCAgentSessionView 的
  // `serverSession ?? sessionFromList`,其中 serverSession 不订阅 renderer
  // 发起的 update(main 的 sessions:update 不广播 sessions:patched),改名后
  // 会停留在旧值(Codex review P2)。prop 兜底覆盖 archived 等不在
  // active 桶里的会话。
  // 本机和多台远端可以有相同 id，顶部操作只能复用打开时所在设备的快照。
  const session = (sessionProp.deviceLinkDeviceId ? remoteProjectSessions : sessions).find(
    row => row.id === sessionProp.id && row.deviceLinkDeviceId === sessionProp.deviceLinkDeviceId,
  ) ?? sessionProp;
  const sharedGuest = isSharedTaskPeer(session.deviceLinkDeviceId ?? '');
  const { runningSessionIds } = useSessionRunningStatus(session.id);
  const { confirm: confirmDialog } = useConfirmDialog();
  const lifecycle = useSessionLifecycleActions();
  const { runSessionAction } = lifecycle;

  const isPinned = session.pinnedAt != null;
  const isArchived = session.status === 'archived';
  // Draft 判定与 SessionItem 同口径:标题仍是默认哨兵且无消息。
  const isEmpty = isEmptyDraftSession(session);
  const remoteWritesBlocked =
    readOnly || sharedGuest || remoteSessionUnavailable || isRemoteSessionWriteBlocked(session);
  // 「移动到项目」/「导出会话…」可见性与 SessionItem 同条件。
  const canMoveToProject =
    !isEmpty && !session.remoteHostId && !session.deviceLinkDeviceId && !isArchived;
  // Orca lead 可导出(整个协同随包);Worker 会话流不走此 header 菜单,双保险仍排除。
  const canExportShare =
    !isEmpty &&
    !session.remoteHostId &&
    session.orcaRole !== 'worker' &&
    !session.deviceLinkDeviceId;
  const { hiddenProjectKeys } = useHiddenProjects();
  // heartbeat schedule 绑定标识,与 SessionItem 同源数据;删除/过期后自动消失。
  const boundSchedules = useSessionBoundSchedules(session.id, session.deviceLinkDeviceId);
  const displayTitle =
    getSessionDisplayTitle(session, t('ccAgent.common.unnamedSession'), t)?.trim() ||
    t('ccAgent.sessionHeader.untitled');
  const remoteIconKind = session.deviceLinkDeviceId
    ? 'device-link'
    : session.remoteHostId
      ? 'ssh'
      : null;
  const remoteIconConnectionStatus = session.deviceLinkDeviceId
    ? (session.deviceLinkConnectionStatus ?? 'connected')
    : null;

  /* ---- 行内重命名（与 SessionItem 同交互：双击进入，Enter 提交 / Esc 取消 / Blur 提交，
          输入框本体 + Magic AI 改名按钮统一在 SessionRenameInput） ---- */
  const [isEditing, setIsEditing] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const [tagEditorOpen, setTagEditorOpen] = useState(false);
  const headerActions = useSessionHeaderInboxActions({
    session,
    sessionOwner,
    lifecycle,
    enabled: !isEditing && !readOnly && !isEmpty && !remoteSyncing,
    remoteWritesBlocked,
    localRunning: runningSessionIds.has(session.id),
  });

  useEffect(() => {
    setMenuOpen(false);
    setTagEditorOpen(false);
  }, [session.id, session.deviceLinkDeviceId, headerActions.generation]);
  const tagMenu = (
    <TaskTagMenuSection
      session={session}
      onMore={() => {
        setMenuOpen(false);
        setTagEditorOpen(true);
      }}
    />
  );
  const [editValue, setEditValue] = useState(displayTitle);
  // Enter 提交后 input 卸载又触发 onBlur 的二次提交，用 ref 拦掉。
  const committedRef = useRef(false);

  const showRemoteWriteBlockedToast = useCallback(() => {
    toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
  }, [t]);

  const startEdit = useCallback(() => {
    if (remoteWritesBlocked) {
      showRemoteWriteBlockedToast();
      return;
    }
    // 预填用 displayTitle,不是原始 session.title —— 后者在未起名的会话上是英文
    // 哨兵,会把 "New Maker" 填进重命名输入框。commitTitle 的 `unchanged` 判据同步
    // 把 displayTitle 也算作「没改」,否则原样回车会把兜底文案写进库冲掉哨兵。
    setEditValue(displayTitle);
    committedRef.current = false;
    setIsEditing(true);
  }, [displayTitle, remoteWritesBlocked, showRemoteWriteBlockedToast]);

  // 标题文字是 no-drag(否则 onDoubleClick 收不到,见 span 处注释),
  // 拖窗习惯由手动拖拽补回:按住标题移动超过死区即拖动窗口。
  const titleManualDrag = useManualWindowDrag();

  // raw 由 SessionRenameInput 传入:输入框当前文本(Magic 生成的标题也先填入输入框,用户 Enter 确认后才走到这里)。
  const commitTitle = useCallback(
    async (raw: string) => {
      if (committedRef.current) return;
      committedRef.current = true;
      const trimmed = raw.trim();
      setIsEditing(false);
      // 「没改」= 与原始标题相同,**或**与预填的显示标题相同。后者不可省:未起名的
      // 会话预填的是本地化兜底文案(「未命名任务」),它不等于库里的英文哨兵 —— 只比
      // session.title 的话,用户双击后原样回车就会把兜底文案写进库、把哨兵冲掉,
      // 自动起名从此永久跳过这个会话(标题永远停在「未命名任务」)。
      const unchanged = !trimmed || trimmed === session.title || trimmed === displayTitle;
      if (remoteWritesBlocked) {
        if (!unchanged) showRemoteWriteBlockedToast();
        return;
      }
      if (unchanged) return;
      // 预填是**显示标题**(legacy automation 会话已剥掉 `[Schedule] ` 前缀),落库前还原,
      // 否则 isAutomationGeneratedSession 认不出它、会话从 automation 分组消失
      // (PR #1031 review P1)。
      const stored = toStoredSessionTitle(session, trimmed);
      const oldTitle = session.title;
      patchLocal(session.id, { title: stored });
      try {
        // 远程会话:patch-meta 经隧道写被控端 → 广播 sessions:patched → applyPatch 更新远程分片
        // (纯镜像,无需重拉);本机会话 patchLocal 已乐观反映。
        await sessionService.patchMeta(session.id, { title: stored });
      } catch (err) {
        log.error('[session rename]', err);
        toast.error(t('ccAgent.sidebar.renameFailed'));
        patchLocal(session.id, { title: oldTitle });
      }
    },
    [
      displayTitle,
      remoteWritesBlocked,
      session.id,
      session.title,
      patchLocal,
      showRemoteWriteBlockedToast,
      t,
    ],
  );

  /* ---- Pin / Unpin ---- */
  const handleTogglePin = useCallback(async () => {
    if (remoteWritesBlocked) {
      showRemoteWriteBlockedToast();
      return;
    }
    const oldPinnedAt = session.pinnedAt;
    const newPinnedAt = isPinned ? null : new Date().toISOString();
    patchLocal(session.id, { pinnedAt: newPinnedAt });
    try {
      // 远程会话:patch-meta → 广播 sessions:patched → applyPatch 更新远程分片(纯镜像)。
      await sessionService.patchMeta(session.id, { pinnedAt: newPinnedAt });
    } catch (err) {
      log.error('[session pin]', err);
      toast.error(t('ccAgent.sidebar.pinFailed'));
      patchLocal(session.id, { pinnedAt: oldPinnedAt });
    }
  }, [
    isPinned,
    patchLocal,
    remoteWritesBlocked,
    session.id,
    session.pinnedAt,
    showRemoteWriteBlockedToast,
    t,
  ]);

  /* ---- 复制任务链接(cindy://session/<id> 深链,与 SessionItem 同语义;
          远程会话把归属设备冻进 ?device=) ---- */
  const handleCopyDeepLink = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(
        buildSessionDeepLink(session.id, { deviceId: session.deviceLinkDeviceId }),
      );
      toast.success(t('ccAgent.sidebar.deepLink.copied'));
    } catch (err) {
      log.warn('clipboard write failed', err);
      toast.warning(t('ccAgent.sidebar.deepLink.copyFailed'));
    }
  }, [session.deviceLinkDeviceId, session.id, t]);

  const handleOpenInNewWindow = useCallback(() => {
    if (remoteWritesBlocked) {
      showRemoteWriteBlockedToast();
      return;
    }
    void window.electronAPI.maker.openSessionInNewWindow(session.id, session.deviceLinkDeviceId);
  }, [remoteWritesBlocked, session.deviceLinkDeviceId, session.id, showRemoteWriteBlockedToast]);

  const { moveSession, projectDialog, projectOptions } = useTaskProjectMove(patchLocal, hiddenProjectKeys);
  const handleMoveSession = (target: SessionMoveTarget) => moveSession(session, target);

  /* ---- 导出会话(.cshare)---- 弹窗仅打开时挂载,与 SessionItem 同款。 */
  const [shareExportOpen, setShareExportOpen] = useState(false);
  const canShowTaskMenu = !isEditing && !readOnly && (!sharedGuest || session.status === 'active');
  const canUseTaskShortcuts = canShowTaskMenu && !remoteSyncing && !sharedGuest && session.status !== 'deleted';
  const isCurrentTaskOwner = useCallback(() => {
    if (!isDataOwnerGenerationCurrent(sessionOwner) ||
      !isSessionRemovalRouteCurrent(session.id, session.deviceLinkDeviceId)) return false;
    const currentDevice = getSessionDeviceId(session.id);
    return !currentDevice || currentDevice === session.deviceLinkDeviceId;
  }, [sessionOwner, session.id, session.deviceLinkDeviceId]);
  useAppShortcut('copy-session-link', () => {
    if (!isCurrentTaskOwner()) return false;
    void handleCopyDeepLink();
    return true;
  }, { enabled: canUseTaskShortcuts, yieldToTerminal: true });

  const handleDelete = useCallback(async () => {
    if (!isCurrentTaskOwner()) return;
    if (remoteWritesBlocked) {
      showRemoteWriteBlockedToast();
      return;
    }
    // P1 预检:worktree 有未提交更改时确认文案追加警告。删除始终弹确认框,所以
    // 用不到三态 —— 预检失败时少一行警告文案,不会变成静默放行。
    const dirtyWorktree =
      (await resolveWorktreeRemovalPreflight(session.id, session.deviceLinkDeviceId)) === 'dirty';
    if (!isCurrentTaskOwner()) return;
    const ok = await confirmDialog({
      title: t('ccAgent.sidebar.confirmDelete.title'),
      description:
        t('ccAgent.sidebar.confirmDelete.description') +
        (dirtyWorktree ? ' ' + t('ccAgent.sidebar.confirmDelete.dirtyWorktreeWarning') : ''),
      confirmText: t('ccAgent.sidebar.confirmDelete.confirm'),
      cancelText: t('ccAgent.sidebar.confirmDelete.cancel'),
    });
    if (!ok || !isCurrentTaskOwner()) return;
    const visibleSessionIds = getVisibleSidebarSessionIds();
    const hasVisibleListContext = visibleSessionIds.includes(session.id);
    const nextSessionId = pickSessionIdAfterRemoval(
      visibleSessionIds,
      new Set([session.id]),
      session.id,
    );
    const deleteRedirectRoute = nextSessionId
      ? await resolveSessionRoute(nextSessionId, routeSessionById.get(nextSessionId))
      : hasVisibleListContext
        ? '/cc-agent/new'
        : null;
    if (!isCurrentTaskOwner()) return;
    await runSessionAction(session.id, 'delete', {
      activeSessionId: session.id,
      deleteRedirectRoute,
    });
  }, [
    confirmDialog,
    isCurrentTaskOwner,
    remoteWritesBlocked,
    routeSessionById,
    runSessionAction,
    session.deviceLinkDeviceId,
    session.id,
    showRemoteWriteBlockedToast,
    t,
  ]);

  const { local: localProjectInfo, remote: remoteProjectInfo } = useAllProjectInfo();
  const projectNotificationsMuted = isSessionProjectNotificationsMuted(
    session,
    remoteProjectInfo,
    { localSnapshot: localProjectInfo },
  );

  const handleToggleMute = useCallback(() => {
    if (remoteWritesBlocked || isArchived || isEmpty || session.deviceLinkDeviceId) {
      if (remoteWritesBlocked) showRemoteWriteBlockedToast();
      return;
    }
    if (projectNotificationsMuted) {
      toast.info(t('projectSettings.alreadyMutedByProject'));
      return;
    }
    const nextMuted = session.notificationsMuted !== true;
    void setSessionNotificationsMuted(session, nextMuted)
      .then(() => {
        if (!isCurrentTaskOwner()) return;
        toast.info(
          t(
            nextMuted
              ? 'shortcuts.toast.notificationsMuted'
              : 'shortcuts.toast.notificationsUnmuted',
          ),
        );
      })
      .catch(() => { if (isCurrentTaskOwner()) toast.error(t('ccAgent.sidebar.muteNotificationsFailed')); });
  }, [isCurrentTaskOwner, isArchived, isEmpty, projectNotificationsMuted, remoteWritesBlocked, session, showRemoteWriteBlockedToast, t]);

  useEffect(() => {
    if (!canUseTaskShortcuts) return;
    return subscribeDesktopShortcutCommand((command) => {
      if (!isCurrentTaskOwner()) return false;
      switch (command.type) {
        case 'copy-session-link':
          void handleCopyDeepLink();
          return true;
        case 'rename-task':
          startEdit();
          return true;
        case 'toggle-task-mute':
          if (remoteWritesBlocked || isArchived || isEmpty || session.deviceLinkDeviceId) return false;
          handleToggleMute();
          return true;
        case 'edit-task-tags':
          if (remoteWritesBlocked) showRemoteWriteBlockedToast();
          else setTagEditorOpen(true);
          return true;
        case 'delete-task':
          void handleDelete();
          return true;
        case 'open-task-new-window':
          if (isEmpty) return false;
          handleOpenInNewWindow();
          return true;
        default:
          return false;
      }
    });
  }, [
    canUseTaskShortcuts, isCurrentTaskOwner, startEdit, remoteWritesBlocked,
    handleToggleMute, isArchived, session.deviceLinkDeviceId,
    showRemoteWriteBlockedToast, handleDelete, isEmpty, handleOpenInNewWindow, handleCopyDeepLink,
  ]);

  const projectDirectory = sessionProjectDirectory(session);
  return (
    <div className="flex min-w-0 items-center gap-0.5 pl-1">
      {session.source === 'side-chat' && session.parentSessionId && (
        <Tip text={t('chat.sideChat.returnMain')}>
          <Button variant="secondary" tone="quiet" size="sm" className="w-7 p-0" style={WINDOW_NO_DRAG_STYLE}
            aria-label={t('chat.sideChat.returnMain')}
            onClick={() => void resolveSessionRoute(session.parentSessionId!).then(route => navigate(route))
              .catch(() => toast.error(t('chat.sideChat.failed')))}>
            <ArrowLeft size={16} />
          </Button>
        </Tip>
      )}
      {isPinned && (
        <Pin
          size={13}
          className="mr-1 shrink-0 text-[var(--cmd-palette-item-meta)]"
          aria-label={t('ccAgent.sidebar.sessionMenu.pin')}
        />
      )}
      {boundSchedules.length > 0 && (
        <span style={WINDOW_NO_DRAG_STYLE}>
          <ScheduleBindingBadge
            schedules={boundSchedules}
            deviceLinkDeviceId={session.deviceLinkDeviceId}
            size={13}
            className="mr-1 size-4"
          />
        </span>
      )}
      {!isEditing && remoteIconKind && (
        <Tip
          text={
            session.deviceLinkDeviceId ? deviceDisplayName(session.deviceLinkDeviceId, session.deviceLinkDeviceName) : session.remoteHostId ?? ''
          }
        >
          <RemoteProjectIcon
            kind={remoteIconKind}
            connectionStatus={remoteIconConnectionStatus}
            className="mr-1 text-[var(--cmd-palette-item-meta)]"
          />
        </Tip>
      )}
      {!isEditing && !remoteIconKind && session.agentDeviceId && (
        <AgentDeviceIndicator deviceId={session.agentDeviceId} agentKind={session.agentKind} />
      )}

      {session.workspaceKind === 'dialogue' ? (
        <span className="mr-1 inline-flex size-5 shrink-0 items-center justify-center text-[var(--text-secondary)]" aria-hidden="true">
          <MessagesSquare size={16} strokeWidth={1.75} />
        </span>
      ) : !sharedGuest && projectDirectory ? (
        <SessionProjectMenuButton
          key={`${session.deviceLinkDeviceId ?? ''}:${session.remoteHostId ?? ''}:${projectDirectory}`}
          session={session}
          disabled={remoteWritesBlocked}
        />
      ) : null}
      {isEditing ? (
        <div style={WINDOW_NO_DRAG_STYLE}>
          <SessionRenameInput
            sessionId={session.id}
            value={editValue}
            onValueChange={setEditValue}
            onCommit={(raw) => void commitTitle(raw)}
            onCancel={() => {
              // 标记已提交再退出编辑：input 卸载会触发 onBlur → commitTitle,
              // 不拦住的话 Esc"取消"反而会把改了一半的标题保存掉(Codex review P2)。
              committedRef.current = true;
              setIsEditing(false);
            }}
            containerClassName="w-72 max-w-[40vw]"
            inputClassName="h-7 text-sm font-medium text-foreground"
          />
        </div>
      ) : (
        // 标题文字必须挖 no-drag 洞:留在 drag region 里的话全部鼠标事件都被
        // 原生拖拽吞掉(连 mousedown 都收不到),onDoubleClick 永远触发不了。
        // 拖窗习惯由 useManualWindowDrag 手动补回:按住标题移动照样拖窗,
        // 双击(死区内)不动窗、正常进入改名。
        <span
          {...titleManualDrag}
          onDoubleClick={sharedGuest ? undefined : startEdit}
          title={displayTitle}
          className="min-w-0 max-w-[40vw] cursor-default truncate text-sm font-medium text-foreground"
          style={WINDOW_NO_DRAG_STYLE}
        >
          {displayTitle}
        </span>
      )}

      {remoteSyncing && (
        <Tip text={t('ccAgent.remoteSession.syncing')}>
          <span
            role="status"
            aria-label={t('ccAgent.remoteSession.syncing')}
            aria-busy="true"
            className="mx-1 inline-flex shrink-0 text-[var(--text-tertiary)]"
            style={WINDOW_NO_DRAG_STYLE}
          >
            <Spinner size={14} />
          </span>
        </Tip>
      )}

      {!isEditing && !!session.tags?.length && (
        <span
          className="mx-1 shrink-0 [--task-tag-ring-bg:hsl(var(--content-area))]"
          style={WINDOW_NO_DRAG_STYLE}
        >
          <TaskTagDots tags={session.tags} />
        </span>
      )}

      {!isEditing && <OrcaRemoteLeadBadge session={session} />}

      {!isEditing && <BotTaskOwnerChip session={session} />}

      {canShowTaskMenu && (
        // 菜单打开就把归档/删除的 dirty 预检发出去:用户从展开菜单到点条目至少
        // 一次反应时间,足够这次 git status 跑完,点下去时命中缓存、零等待。
        <DropdownMenu
          open={menuOpen}
          onOpenChange={(open) => {
            setMenuOpen(open);
            if (open && !sharedGuest)
              prefetchDirtyWorktreeForRemoval(session.id, session.deviceLinkDeviceId);
          }}
        >
          <DropdownMenuTrigger asChild>
            <Tip text={t('ccAgent.sessionHeader.moreActions')} side="bottom">
              <button
                ref={menuTriggerRef}
                className={cn(
                  'flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
                  'text-[var(--cmd-palette-item-meta)] transition-colors',
                  'hover:bg-titlebar-button-hover hover:text-foreground',
                  'focus-visible:outline-none data-[state=open]:bg-titlebar-button-hover',
                )}
                aria-label={t('ccAgent.sessionHeader.moreActions')}
                style={WINDOW_NO_DRAG_STYLE}
              >
                <Ellipsis size={15} />
              </button>
            </Tip>
          </DropdownMenuTrigger>
          <SessionTaskMenu
            key={`${headerActions.generation}:${session.deviceLinkDeviceId ?? ''}:${session.id}`}
            session={session}
            open={menuOpen}
            writeBlocked={remoteWritesBlocked}
            returnFocus={() => menuTriggerRef.current?.focus()}
            onRename={startEdit}
            onPin={() => void handleTogglePin()}
            {...headerActions.menu}
            onDelete={() => void handleDelete()}
            onOpenInNewWindow={handleOpenInNewWindow}
            tags={tagMenu}
            copy={
              <DropdownMenuItem
                onSelect={() => void handleCopyDeepLink()}
                className={MENU_ITEM_CLASS}
              >
                {t('ccAgent.sidebar.sessionMenu.copySessionLink')}
              </DropdownMenuItem>
            }
            exportShare={
              canExportShare && (
                <DropdownMenuItem
                  onSelect={() => setShareExportOpen(true)}
                  className={MENU_ITEM_CLASS}
                >
                  {t('ccAgent.sidebar.sessionMenu.exportShare')}
                </DropdownMenuItem>
              )
            }
            move={
              canMoveToProject && (
                <SessionProjectMoveSubmenu
                  projectOptions={projectOptions}
                  currentSession={session}
                  isDialogue={session.workspaceKind === 'dialogue'}
                  onSelectProject={(workingDir) =>
                    void handleMoveSession({ kind: 'project', workingDir })
                  }
                  onBrowseProject={() => void handleMoveSession({ kind: 'browseProject' })}
                  onNewProject={() => void handleMoveSession({ kind: 'newProject' })}
                  onMoveToDialogue={() => void handleMoveSession({ kind: 'dialogue' })}
                />
              )
            }
          />
        </DropdownMenu>
      )}

      {/* session-git-pr-context:当前分支 + 关联 PR 徽标(项目任务与对话一致;非 git 目录且无 PR 时自动隐藏) */}
      <GitContextBadge session={session} />
      <TaskMigrationStatus session={session} />

      {tagEditorOpen && <TaskTagEditor session={session} onClose={() => setTagEditorOpen(false)} />}

      {headerActions.dialog === 'picker' && (
        <SessionSnoozePickerDialog
          session={session}
          action={headerActions.action}
          onCustom={headerActions.openCustom}
          onDismiss={headerActions.dismiss}
        />
      )}
      {headerActions.dialog === 'custom' && (
        <SessionSnoozeCustomDialog
          session={session}
          action={headerActions.action}
          onDismiss={headerActions.dismiss}
        />
      )}

      {projectDialog}

      {/* 导出 .cshare 弹窗:仅打开时挂载,与 SessionItem 同款。 */}
      {shareExportOpen && (
        <SessionShareExportDialog
          open={shareExportOpen}
          sessionId={session.id}
          onOpenChange={setShareExportOpen}
        />
      )}
    </div>
  );
}
