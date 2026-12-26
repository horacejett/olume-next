// 由 Cindy v0.1.206 CCAgentSidebarUpper.buildSearchTaskMenuHandlers 适配。
// 搜索会返回分页窗口外的任务，命令只能使用已加载的原行，不按裸 ID 重找归属。
import { isTaskListSession } from '@cindy/maker-shared/session-identity';
import { isSharedTaskPeer } from '@cindy/device-link';
import type { useTranslation } from 'react-i18next';
import type { useConfirmDialog } from '@/components/ui/confirm-dialog-provider';
import type { AuthContextValue } from '@/contexts/AuthContext';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import type { Session } from '@/lib/ccAgent.types';
import { createLogger } from '@/lib/logger';
import { patchMeta, type SessionStatusWriteTarget } from '@/lib/sessionService';
import { toast } from '@/lib/toast';
import { fetchDirtyWorktreeForRemoval } from '@/lib/worktreeRemovalWarning';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../../../shared/sessionSource';
import type { useInboxArchiveAction } from '../hooks/useInboxArchiveAction';
import type { useSessionLifecycleActions } from '../hooks/useSessionLifecycleActions';
import { isEmptyDraftSession, toStoredSessionTitle } from '../lib/sessionDisplayTitle';
import { canArchiveUnsharedTask } from '../lib/taskArchiveSharing';
import type { SearchResultTaskMenuActions } from './searchResultTaskMenuModel';
import { sessionRowKey } from './sessionRowKey';
import type { useTaskProjectMove } from './useTaskProjectMove';

const log = createLogger('SearchTaskMenu');
export type SearchTaskMenuHandlers = Pick<SearchResultTaskMenuActions,
  'onAction' | 'onRename' | 'onTogglePin' | 'onMoveSession'>;

interface SearchCommands {
  authMode: AuthContextValue['mode'];
  t: ReturnType<typeof useTranslation>['t'];
  patchLocal: (id: string, patch: Partial<Session>) => void;
  promotePin: (id: string) => Promise<void>;
  moveSession: ReturnType<typeof useTaskProjectMove>['moveSession'];
  viewedSessionId?: string;
  attachedSessionIds: ReadonlySet<string>;
  sharedRowKeys: ReadonlySet<string>;
  archiveSearchTask: ReturnType<typeof useInboxArchiveAction>;
  runSessionAction: ReturnType<typeof useSessionLifecycleActions>['runSessionAction'];
  confirmDialog: ReturnType<typeof useConfirmDialog>['confirm'];
  resolveSessionRemovalRedirect: (ids: ReadonlySet<string>, anchorId: string) => Promise<string | null>;
}

export function buildSearchTaskMenuHandlers(commands: SearchCommands): SearchTaskMenuHandlers {
  const { t, patchLocal, promotePin, moveSession, viewedSessionId } = commands;
  const owner = getDataOwnerGeneration();
  function canWrite(id: string, session?: Session): session is Session {
    if (!isDataOwnerGenerationCurrent(owner) || !id || !session || session.id !== id ||
        session.hiddenAt || session.status === 'deleted' || !isTaskListSession(session) ||
        (session.source && !DESKTOP_TASK_LIST_SESSION_SOURCES.includes(session.source))) return false;
    const deviceId = session.deviceLinkDeviceId;
    if (deviceId == null) return true;
    if (!deviceId || isSharedTaskPeer(deviceId) || session.deviceLinkConnectionStatus !== 'connected' ||
        !remoteProjectsStore.getDeviceIds().includes(deviceId)) {
      toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
      return false;
    }
    return true;
  }

  function captureTarget({ deviceLinkDeviceId: deviceId }: Session) {
    const epoch = deviceId && remoteProjectsStore.getDeviceLifecycleEpoch(deviceId);
    const statusWriteTarget: SessionStatusWriteTarget = deviceId ? { kind: 'device-link', deviceId } : { kind: 'local' };
    const current = () => isDataOwnerGenerationCurrent(owner) &&
      (!deviceId || remoteProjectsStore.getDeviceLifecycleEpoch(deviceId) === epoch);
    return { statusWriteTarget, current };
  }

  async function update(session: Session, patch: { title: string } | { pinnedAt: string | null }) {
    const { id, deviceLinkDeviceId: deviceId } = session;
    const { statusWriteTarget, current } = captureTarget(session);
    const stillUnchanged = deviceId ? remoteProjectsStore.captureSessionRead(deviceId, id) : null;
    try {
      await patchMeta(id, patch, statusWriteTarget);
    } catch (error) {
      if (current()) {
        log.warn('搜索任务更新失败', error);
        toast.error(t('title' in patch ? 'ccAgent.sidebar.renameFailed' : 'ccAgent.sidebar.pinFailed'));
      }
      return false;
    }
    if (!current()) return false;
    const changes = 'pinnedAt' in patch && !patch.pinnedAt ? { ...patch, summary: null } : patch;
    if (deviceId) {
      if (stillUnchanged?.()) remoteProjectsStore.applyPatch(deviceId, id, changes);
    } else {
      patchLocal(id, changes);
      if ('pinnedAt' in patch && patch.pinnedAt) {
        void promotePin(id).catch(error => {
          if (!current()) return;
          log.warn('保存置顶顺序失败', error);
          toast.error(t('ccAgent.sidebar.pinFailed'));
        });
      }
    }
    return true;
  }

  return {
    async onRename(id, title, session) {
      if (!canWrite(id, session) || !title.trim()) return false;
      return update(session, { title: toStoredSessionTitle(session, title.trim()) });
    },
    async onTogglePin(id, pinned, session) {
      if (!canWrite(id, session) || session.status === 'archived') return false;
      return update(session, { pinnedAt: pinned ? null : new Date().toISOString() });
    },
    async onMoveSession(id, target, session) {
      if (!canWrite(id, session) || session.deviceLinkDeviceId || session.remoteHostId ||
          session.status !== 'active' || isEmptyDraftSession(session)) return false;
      await moveSession(session, target);
    },
    async onAction(id, action, session, onDeleteSuccess) {
      if (!canWrite(id, session)) return false;
      const { statusWriteTarget, current } = captureTarget(session);
      const deviceId = session.deviceLinkDeviceId;
      const activeSessionId = viewedSessionId === id && remoteProjectsStore.getSessionDeviceId(id) === deviceId
        ? id : null;
      // 普通搜索结果没有关闭共享的授权，沿用收件箱的宿主复核。
      if (commands.sharedRowKeys.has(sessionRowKey(session)) ||
          (action !== 'unarchive' && !await canArchiveUnsharedTask(session, commands.authMode))) {
        if (current()) toast.warning(t('ccAgent.remoteSession.actionsUnavailable'));
        return false;
      }
      if (!current()) return false;
      if (action !== 'delete') {
        const result = await commands.archiveSearchTask({
          sessionId: id, action, session, statusWriteTarget, activeSessionId,
          attached: !deviceId && commands.attachedSessionIds.has(id),
          beforeArchive: async () => current(),
        });
        return result === 'handled';
      }
      // 预取缓存只按任务 ID 编号，同 ID 跨设备时必须直接向原设备查询。
      const dirty = await fetchDirtyWorktreeForRemoval(id, deviceId);
      if (!current()) return false;
      const confirmed = await commands.confirmDialog({
        title: t('ccAgent.sidebar.confirmDelete.title'),
        description: t('ccAgent.sidebar.confirmDelete.description') +
          (dirty ? ' ' + t('ccAgent.sidebar.confirmDelete.dirtyWorktreeWarning') : ''),
        confirmText: t('ccAgent.sidebar.confirmDelete.confirm'),
        cancelText: t('ccAgent.sidebar.confirmDelete.cancel'),
      });
      if (!confirmed || !current()) return false;
      const deleteRedirectRoute = activeSessionId
        ? await commands.resolveSessionRemovalRedirect(new Set([id]), id) : null;
      if (!current()) return false;
      const deleted = await commands.runSessionAction(id, 'delete', {
        statusWriteTarget, activeSessionId, deleteRedirectRoute, fromSearchResult: true,
      });
      if (!deleted || !current()) return false;
      onDeleteSuccess?.();
      return true;
    },
  };
}
