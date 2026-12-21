import type { XdtHelperHistoryDeps } from '@cindy/mcps';
import { isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { getCurrentDbClientSnapshot, isDbClientNotReadyError } from '../localDb/client/current.js';
import { readTaskInboxViewFromDb, resolveCallerTaskOwnerFromDb } from '../localDb/taskInboxViewCore.js';
import { isSessionProjectMutedSync } from '../projectNotificationMuteStore.js';

export type LocalTaskInboxDeps = Pick<Parameters<typeof readTaskInboxViewFromDb>[2],
  'getLiveSession' | 'listQueuedCounts'>;

type TaskInboxSource =
  | { remoteVisibleOnly: true }
  | (LocalTaskInboxDeps & { remoteVisibleOnly: false; isCallerBlocked?(sessionId: string): boolean });

const unavailable = { ok: false, errorCode: 'HOST_NOT_READY', message: '账号正在切换或数据尚未就绪，请重试。' } as const;

// 账号即使重新绑定同一个 client，也不能把旧查询结果交给新会话。
async function readForCurrentOwner<T extends object>(
  read: (db: DbClient['drizzle']) => Promise<T>,
  allowed: () => boolean = () => true,
) {
  const snapshot = getCurrentDbClientSnapshot();
  const current = () => !isAppSessionBoundaryPending() && snapshot === getCurrentDbClientSnapshot();
  if (!snapshot || !current()) return unavailable;
  const denied = { ok: false, errorCode: 'HISTORY_SCOPE_DENIED', message: '当前会话无权读取此任务范围。' } as const;
  try {
    if (!allowed()) return denied;
    const payload = await read(snapshot.client.drizzle);
    if (!current()) return unavailable;
    if (!allowed()) return denied;
    return { ok: true as const, ...payload };
  } catch (error) {
    if (!current() || isDbClientNotReadyError(error)) return unavailable;
    return { ok: false as const, errorCode: 'INTERNAL', message: '读取任务收件箱失败，请重试。' };
  }
}

/** 本机 MCP 与同账号设备查询共用读模型。可见性由宿主选择。 */
export function createTaskInboxHistory(source: TaskInboxSource):
  Pick<XdtHelperHistoryDeps, 'listTasks' | 'resolveCallerTaskOwner'> {
  const { getLiveSession, listQueuedCounts } = source.remoteVisibleOnly ? {} : source;
  return {
    resolveCallerTaskOwner: args => readForCurrentOwner(db => resolveCallerTaskOwnerFromDb(db, args)),
    listTasks(args) {
      const { callerSessionId, sessionIds } = args;
      const allowed = () => {
        if (source.remoteVisibleOnly) return true;
        if (!callerSessionId || sessionIds === undefined) return false;
        if (!source.isCallerBlocked?.(callerSessionId)) return true;
        return sessionIds !== null && sessionIds.every(id => id === callerSessionId);
      };
      return readForCurrentOwner(async (db) => {
        // IPC 注册阶段不加载 Agent Island 及其电源、窗口等 Electron 依赖。
        const { createCanonicalSessionActivityBatchReader } = await import('../maker-ipc/sessionActivityProjection.js');
        const result = await readTaskInboxViewFromDb(db, { ...args, remoteVisibleOnly: source.remoteVisibleOnly }, {
          createActivityReader: (persisted, rows) => {
            const terminalErrors = new Map(rows.map(row => [row.id, row.terminalErrorAt]));
            return createCanonicalSessionActivityBatchReader(persisted, async (sessionId) => {
              const createdAt = terminalErrors.get(sessionId);
              return createdAt == null ? undefined : { status: 'error', createdAt };
            }, getLiveSession && (id => getLiveSession(id)?.isTurnRunning() === true));
          },
          getLiveSession,
          listQueuedCounts,
          isProjectMuted: isSessionProjectMutedSync,
          getUserDataDir: () => ownerScopedUserDataPath(),
        });
        return { result };
      }, allowed);
    },
  };
}
