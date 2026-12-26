// 改编自 Cindy v0.1.198（Apache-2.0，Copyright 2026 XD Inc.）。
import type { CompleteSessionsDeps, OpenSessionDeps } from '@cindy/mcps';
import { and, inArray, ne } from 'drizzle-orm';
import { createIpcError } from '../../shared/ipc-errors.js';
import { activeOwnerScopeKey, isAppSessionBoundaryPending } from '../appSessionState.js';
import { openReadyMainWindowSession } from '../deepLink.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import {
  completeSessionsOnDesktop, inboxFailure, type InboxAccess,
} from '../localDb/completeSessions.desktop.js';
import { inboxTargetNotShared } from '../localDb/sharedTasks.js';
import { sessions } from '../localDb/schema.js';
import { queryVisibleOpenSessionTarget } from '../localDb/taskInboxViewCore.js';
import {
  assertTaskActionCurrent, captureTaskActionSyncGuard, hasTaskActionAuthorization, TaskActionAuthorizationError,
} from '../maker-ipc/taskActionAuthorization.js';

interface DesktopSessionInboxControlDeps {
  captureAccountAccess(sessionId: string): () => Promise<void>;
  isCurrentLocalSessionInstance?(sessionId: string, instanceId: string | undefined): boolean;
  isCallerBlocked(sessionId: string): boolean;
  isShared(sessionId: string): boolean;
  isBusyForArchive(sessionId: string): boolean;
}

function captureInboxAccess(
  deps: DesktopSessionInboxControlDeps,
  tool: 'open_session' | 'complete_sessions',
  caller: string | undefined,
  instance: string | undefined,
): InboxAccess {
  const snapshot = getCurrentDbClientSnapshot();
  if (!snapshot || isAppSessionBoundaryPending()) throw new Error('DbClient not ready');
  const action = captureTaskActionSyncGuard();
  if (!caller || !instance || !action || !hasTaskActionAuthorization(caller, tool)) {
    throw new TaskActionAuthorizationError();
  }
  const owner = activeOwnerScopeKey();
  const assertAccount = deps.captureAccountAccess(caller);
  const assertCurrent = (id: string) => {
    if (isAppSessionBoundaryPending() || activeOwnerScopeKey() !== owner || getCurrentDbClientSnapshot() !== snapshot) {
      throw createIpcError('PRECONDITION_FAILED', '账号或数据库已切换，请重新查询任务。');
    }
    action();
    if (!deps.isCurrentLocalSessionInstance?.(caller, instance) || deps.isCallerBlocked(caller) || deps.isShared(id)) {
      throw createIpcError('PERMISSION_DENIED', '当前调用无权操作这个任务。');
    }
  };
  const verify = async (ids: string[]) => {
    assertCurrent(caller);
    await assertAccount();
    await assertTaskActionCurrent();
    // 共享宿主重启时内存索引可能还未恢复，不能仅凭“未在共享”决定是否允许操作。
    const requested = new Set([caller, ...ids]);
    const rows = await snapshot.client.drizzle.select({ id: sessions.id }).from(sessions)
      .where(and(inArray(sessions.id, [...requested]), ne(sessions.source, 'shared'), inboxTargetNotShared()));
    assertCurrent(caller);
    const allowed = new Set(rows.map(row => row.id));
    for (const id of requested) {
      assertCurrent(id);
      if (!allowed.has(id)) throw createIpcError('NOT_FOUND', '找不到可操作的目标任务。');
    }
  };
  return { client: snapshot.client, callerSessionId: caller, assertCurrent, verify, isShared: deps.isShared, isBusyForArchive: deps.isBusyForArchive };
}

export function createDesktopOpenSessionHandler(
  deps: DesktopSessionInboxControlDeps,
): OpenSessionDeps['openSession'] {
  return async ({ sessionId, deviceId, callerSessionId, callerSessionInstanceId }) => {
    if (deviceId) return { ok: false, errorCode: 'REMOTE_UNSUPPORTED', message: '当前桌面只支持打开本机任务。' };
    try {
      const access = captureInboxAccess(deps, 'open_session', callerSessionId, callerSessionInstanceId);
      await access.verify([sessionId]);
      const target = await queryVisibleOpenSessionTarget(access.client.drizzle, sessionId);
      access.assertCurrent(sessionId);
      if (!target) return { ok: false, errorCode: 'NOT_FOUND', message: '找不到可打开的目标任务。' };
      if (!openReadyMainWindowSession(target.id, () => access.assertCurrent(sessionId))) {
        return { ok: false, errorCode: 'HOST_NOT_READY', message: '主窗口尚未就绪。' };
      }
      const title = (target.companionRole === 'canonical'
        ? target.companionName || target.title
        : target.title || target.companionName)?.trim();
      return { ok: true, sessionId: target.id, ...(title ? { title } : {}) };
    } catch (error) {
      return { ok: false, ...inboxFailure(error) };
    }
  };
}

export function createDesktopCompleteSessionsHandler(
  deps: DesktopSessionInboxControlDeps,
): CompleteSessionsDeps['completeSessions'] {
  return async ({ deviceId, sessionIds, callerSessionId, callerSessionInstanceId }) => {
    const fail = (errorCode: string, message: string) => ({
      ok: false as const, errorCode, message, changed: [],
      failedSessionId: sessionIds[0], remainingSessionIds: sessionIds.slice(1),
    });
    if (deviceId) return fail('REMOTE_UNSUPPORTED', '当前桌面只支持完成本机任务。');
    try {
      const access = captureInboxAccess(deps, 'complete_sessions', callerSessionId, callerSessionInstanceId);
      return await completeSessionsOnDesktop(sessionIds, access);
    } catch (error) {
      const { errorCode, message } = inboxFailure(error);
      return fail(errorCode, message);
    }
  };
}
