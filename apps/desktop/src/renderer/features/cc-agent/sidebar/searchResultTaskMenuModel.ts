import { useCallback, useEffect, useState, type ComponentType } from 'react';
import { isSharedTaskPeer } from '@cindy/device-link';

import type { FolderPickerOption } from '@/components/new-chat/FolderPickerPopover';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
} from '@/contexts/dataOwnerGeneration';
import type { DeviceLinkConnectionStatus, Session } from '@/lib/ccAgent.types';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../../../shared/sessionSource';
import { searchSessionKey } from '@/lib/conversationSearchFanout';
import type { ConversationSearchSessionSummary } from '../../../../shared/conversationSearch';
import type { SessionMoveTarget } from './sessionMoveTarget';

// 沿用 Cindy v0.1.206 maker-shared/sessionIdentity 的可见性判断，限搜索模块使用。
interface TaskListSessionIdentity {
  orcaRole?: string | null;
  orcaRemoteLead?: { releasedAt?: number | null } | null;
  status?: string;
}

type SessionSearchScope = 'active' | 'archived' | 'all';

export function isTaskListSession(row: TaskListSessionIdentity): boolean {
  return row.orcaRole !== 'worker' && row.orcaRemoteLead == null;
}

export function isSearchableSession(row: TaskListSessionIdentity, scope: SessionSearchScope = 'all'): boolean {
  if (isTaskListSession(row)) return true;
  if (row.status === 'archived') return scope !== 'active';
  return row.orcaRole !== 'worker' && row.orcaRemoteLead?.releasedAt != null && scope === 'all';
}

export const CONVERSATION_SEARCH_KEEPALIVE_SELECTOR =
  '[data-conversation-search-surface],[data-radix-popper-content-wrapper],[role="dialog"],[role="alertdialog"],.modal-scrim';

export type SearchSessionHydrationStatus = 'ready' | 'loading' | 'failed';

export interface SearchResultTaskMenuProps {
  session: Session;
  isLiveInStore: boolean;
  hydrationStatus?: SearchSessionHydrationStatus;
  onRetryHydration?: () => void;
  menuPos: { x: number; y: number } | null;
  isEditing: boolean;
  actions: SearchResultTaskMenuActions;
  onCloseMenu: () => void;
  onStartRename: () => void;
  onOutOfWindowPatch: (patch: Partial<Session>) => void;
  returnFocus: () => void;
}

export interface SearchResultTaskMenuActions {
  MenuComponent: ComponentType<SearchResultTaskMenuProps>;
  resolveSession: (summary: ConversationSearchSessionSummary) => Session | null;
  getRemoteConnectionStatus?: (deviceId: string) => DeviceLinkConnectionStatus | null;
  onAction: (
    sessionId: string,
    action: 'delete' | 'archive' | 'unarchive',
    session?: Session,
    onDeleteSuccess?: () => void,
  ) => void | Promise<unknown>;
  onRename: (sessionId: string, newTitle: string, session?: Session) => void | Promise<unknown>;
  onTogglePin: (
    sessionId: string,
    currentlyPinned: boolean,
    session?: Session,
  ) => void | Promise<unknown>;
  onMoveSession?: (
    sessionId: string,
    target: SessionMoveTarget,
    session?: Session,
  ) => void | Promise<unknown>;
  projectOptions?: readonly FolderPickerOption[];
}

export function canOpenSearchResultTaskMenu(summary: ConversationSearchSessionSummary, known?: Session): boolean {
  const role = summary.companion?.role;
  const row = known ?? summary;
  return (summary.deviceLinkDeviceId == null || !!summary.deviceLinkDeviceId.trim()) &&
    isTaskListSession(summary) && isTaskListSession(row) &&
    !known?.hiddenAt && (row.status === 'active' || row.status === 'archived') &&
    (!row.source || DESKTOP_TASK_LIST_SESSION_SOURCES.includes(row.source)) &&
    (!summary.source || DESKTOP_TASK_LIST_SESSION_SOURCES.includes(summary.source)) &&
    role !== 'canonical' && role !== 'history';
}

export function buildFallbackSessionFromSearchSummary(
  summary: ConversationSearchSessionSummary,
  remoteConnectionStatus?: DeviceLinkConnectionStatus | null,
): Session {
  return {
    id: summary.id,
    userId: '',
    title: summary.title,
    workingDir: summary.workingDir,
    projectDir: summary.projectDir,
    workspaceKind: summary.workspaceKind,
    model: '',
    effort: 'medium',
    permissionMode: 'auto',
    sdkSessionId: null,
    totalTokenUsage: 0,
    totalCostUsd: 0,
    contextTokens: 0,
    contextWindow: 0,
    fastMode: false,
    clearedAt: null,
    pinnedAt: null,
    userSendAt: summary.userSendAt,
    status: summary.status,
    agentKind: summary.agentKind as Session['agentKind'],
    source: summary.source,
    orcaRole: summary.orcaRole,
    parentSessionId: summary.parentSessionId,
    extraDirs: [],
    ...(summary.deviceLinkDeviceId
      ? {
          deviceLinkDeviceId: summary.deviceLinkDeviceId,
          deviceLinkDeviceName: summary.deviceLinkDeviceName ?? undefined,
          deviceLinkConnectionStatus: remoteConnectionStatus ?? 'disconnected',
        }
      : {}),
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    _count: summary._count,
  };
}

export function useHydratedSearchSession({
  summary,
  liveSession,
  sessionPatch,
  menuOpen,
  remoteConnectionStatus,
}: {
  summary: ConversationSearchSessionSummary;
  liveSession: Session | null;
  sessionPatch?: Partial<Session> | null;
  menuOpen: boolean;
  remoteConnectionStatus?: DeviceLinkConnectionStatus | null;
}): {
  session: Session;
  hydrationStatus: SearchSessionHydrationStatus;
  resetHydration: () => void;
  retryHydration: () => void;
  applyOutOfWindowPatch: (patch: Partial<Session>) => void;
} {
  const identityKey = searchSessionKey(summary);
  const [hydrationState, setHydrationState] = useState<{
    key: string;
    status: SearchSessionHydrationStatus;
    session: Session | null;
  } | null>(null);
  const [outOfWindowPatch, setOutOfWindowPatch] = useState<{
    key: string;
    patch: Partial<Session>;
  } | null>(null);
  const [retrySeq, setRetrySeq] = useState(0);

  const remoteDeviceId = summary.deviceLinkDeviceId ?? null;
  // 列表外任务重新开菜单时重读。断线、切换来源或出现实时行后不沿用旧详情。
  useEffect(() => {
    if (liveSession || (remoteDeviceId && remoteConnectionStatus !== 'connected')) {
      setHydrationState(null);
    }
  }, [liveSession, remoteConnectionStatus, remoteDeviceId]);
  const skipHydration =
    liveSession !== null ||
    (remoteDeviceId !== null &&
      (!remoteDeviceId || isSharedTaskPeer(remoteDeviceId) ||
        remoteConnectionStatus !== 'connected'));

  const hydrated =
    hydrationState?.key === identityKey && hydrationState.status === 'ready'
      ? hydrationState.session
      : null;
  const activePatch = outOfWindowPatch?.key === identityKey ? outOfWindowPatch.patch : null;

  const hydrationStatus: SearchSessionHydrationStatus =
    skipHydration ? 'ready' : hydrationState?.key === identityKey ? hydrationState.status : 'loading';

  useEffect(() => {
    if (!menuOpen || skipHydration || hydrated !== null) return;
    let disposed = false;
    const owner = getDataOwnerGeneration();
    setHydrationState({ key: identityKey, status: 'loading', session: null });
    const fetchSession = async () => {
      try {
        const valid = remoteDeviceId
          ? remoteProjectsStore.captureSessionRead(remoteDeviceId, summary.id)
          : null;
        const fetched = remoteDeviceId
          ? ((await window.electronAPI.deviceLink?.invoke(remoteDeviceId, 'local-db:sessions:get', [
              summary.id,
            ])) as Session | null | undefined)
          : await window.electronAPI.localDb.sessions.get(summary.id);
        if (disposed || !isDataOwnerGenerationCurrent(owner)) return;
        if (!fetched || fetched.id !== summary.id || (valid && !valid()) ||
            (fetched.deviceLinkDeviceId != null && fetched.deviceLinkDeviceId !== remoteDeviceId)) {
          setHydrationState({ key: identityKey, status: 'failed', session: null });
          return;
        }
        const stamped: Session = remoteDeviceId
          ? {
              ...(valid ? valid.mergeActivity(fetched) : fetched),
              deviceLinkDeviceId: remoteDeviceId,
              deviceLinkDeviceName:
                fetched.deviceLinkDeviceName ?? summary.deviceLinkDeviceName ?? undefined,
              deviceLinkConnectionStatus: remoteConnectionStatus ?? 'disconnected',
            }
          : fetched;
        setHydrationState({ key: identityKey, status: 'ready', session: stamped });
        setOutOfWindowPatch((prev) => (prev?.key === identityKey ? null : prev));
      } catch {
        if (!disposed && isDataOwnerGenerationCurrent(owner)) {
          setHydrationState({ key: identityKey, status: 'failed', session: null });
        }
      }
    };
    void fetchSession();
    return () => {
      disposed = true;
    };
  }, [
    hydrated,
    identityKey,
    menuOpen,
    remoteConnectionStatus,
    remoteDeviceId,
    retrySeq,
    skipHydration,
    summary.deviceLinkDeviceName,
    summary.id,
  ]);

  const resetHydration = useCallback(() => {
    setHydrationState(null);
  }, []);

  const retryHydration = useCallback(() => {
    setRetrySeq((seq) => seq + 1);
  }, []);

  const applyOutOfWindowPatch = useCallback(
    (patch: Partial<Session>) => {
      setOutOfWindowPatch((prev) => ({
        key: identityKey,
        patch: prev?.key === identityKey ? { ...prev.patch, ...patch } : patch,
      }));
    },
    [identityKey],
  );

  const base = hydrated ?? buildFallbackSessionFromSearchSummary(summary, remoteConnectionStatus);
  const session = liveSession ?? {
    ...base,
    ...activePatch,
    ...sessionPatch,
    id: summary.id,
    ...(remoteDeviceId && {
      deviceLinkDeviceId: remoteDeviceId,
      deviceLinkConnectionStatus: remoteConnectionStatus ?? base.deviceLinkConnectionStatus,
    }),
  };

  return { session, hydrationStatus, resetHydration, retryHydration, applyOutOfWindowPatch };
}
