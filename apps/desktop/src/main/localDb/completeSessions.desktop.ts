// 改编自 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.）。
import type { CompleteSessionsDeps } from '@cindy/mcps';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { createIpcError, isIpcError } from '../../shared/ipc-errors.js';
import { activeOwnerScopeKey, getActiveAppSession, isAppSessionBoundaryPending } from '../appSessionState.js';
import { clearSessionAttention } from '../appBadgeService.js';
import { captureDataOwnerBroadcastScope, isDataOwnerBroadcastScopeCurrent } from '../device-link/broadcast-tap.js';
import { taskActionRevocationCode } from '../maker-ipc/taskActionAuthorization.js';
import { getScheduleStorageIfInitialized } from '../scheduler-host/index.js';
import { assertTaskNotBusyForArchive } from './archiveBusyGuard.js';
import { getCurrentDbClientSnapshot, isDbClientNotReadyError } from './client/current.js';
import type { DbClient } from './client/DbClient.js';
import {
  assertInboxCompletionTargetCurrent, assertRemoteInboxCompletionCurrent, completeSessionsInCore, markHandledInboxRunsRead,
} from './completeSessionsCore.js';
import { inboxHandledWhere } from './inboxHandled.js';
import { broadcastMessageRow } from './ipc/messages.js';
import { patchSessionMetaInDb, setSessionsStatusInDb } from './ipc/sessions.js';
import { sessions } from './schema.js';
import { dismissSessionAlerts, observeSessionAlerts } from './sessionAlertActions.js';
import { withSessionRouteLock } from './sessionRouteLock.js';
import { inboxTargetNotShared } from './sharedTasks.js';

export interface InboxAccess {
  client: DbClient;
  /** 受控端只有设备授权，本机工具必须提供调用会话。 */
  callerSessionId?: string;
  onInboxCommit?(): void;
  assertCurrent(id: string): void;
  verify(ids: string[]): Promise<void>;
  isShared(id: string): boolean;
  isBusyForArchive(id: string): boolean;
}

export function inboxFailure(error: unknown) {
  const revoked = taskActionRevocationCode(error);
  if (revoked) return { errorCode: revoked, message: '任务授权已变化，请重新确认。' };
  if (isDbClientNotReadyError(error) || (error instanceof Error && /^Account (changed|data caller)/.test(error.message))) {
    return { errorCode: 'HOST_NOT_READY', message: '账号或数据库尚未就绪。' };
  }
  if (error instanceof Error && error.message.startsWith('Account data is unavailable')) {
    return { errorCode: 'NOT_AUTHORIZED', message: '当前任务无权访问账号数据。' };
  }
  if (isIpcError(error)) {
    return { errorCode: error.code === 'INVALID_PARAMS' ? 'INVALID_ARGS' : error.code, message: error.message };
  }
  return { errorCode: 'INTERNAL', message: '无法完成此次操作，请重新查询任务状态。' };
}

function assertWritable(access: InboxAccess, sessionId: string) {
  access.assertCurrent(sessionId);
  assertTaskNotBusyForArchive(sessionId, access.isBusyForArchive);
}

async function markHandled(access: InboxAccess, sessionId: string, activity: string | null, markSilent: boolean) {
  const { client } = access;
  const owner = captureDataOwnerBroadcastScope();
  const assertCommit = () => assertWritable(access, sessionId);
  assertCommit();
  const storage = getScheduleStorageIfInitialized();
  const [alerts, runs] = await Promise.all([
    observeSessionAlerts(client, sessionId).catch(() => null),
    storage?.listSidebarIndexRuns().catch(() => []),
  ]);
  await access.verify([sessionId]);
  const { row, handledAt } = await assertInboxCompletionTargetCurrent(client.drizzle, sessionId, 'handled', activity, {
    markSilent, preserveHandled: !access.callerSessionId,
  });
  assertCommit();
  // 远端可能在收到回执前断线。持锁重读，重试不刷新时间，也不消掉后来的告警。
  if (!access.callerSessionId && handledAt) {
    return { title: row.title, workingDir: row.workingDir, inboxHandledAt: handledAt };
  }
  const inboxGuard = and(
    inboxTargetNotShared(), isNull(sessions.hiddenAt), isNull(sessions.orcaRemoteLead),
    access.callerSessionId ? undefined : sql`agent_kind IS NOT 'acp'`,
    isNull(sessions.remoteHostId), isNull(sessions.agentDeviceId),
    sql`orca_role IS NOT 'worker' AND source NOT IN ('bot', 'shared', 'plugin', 'review', 'side-chat')
      AND NOT EXISTS (SELECT 1 FROM bot_session_links WHERE session_id = sessions.id)
      AND NOT EXISTS (SELECT 1 FROM im_bindings WHERE target_session_id = sessions.id)`,
  );
  const updated = await patchSessionMetaInDb(sessionId, { inboxHandled: activity }, {
    routeLockHeld: true, beforeWrite: assertCommit, inboxGuard, markSilent, onInboxCommit: access.onInboxCommit,
  });
  const inboxHandledAt = updated.inboxHandledAt ?? null;
  const result = { title: updated.title ?? null, workingDir: updated.workingDir ?? null, inboxHandledAt };
  if (!inboxHandledAt || !isDataOwnerBroadcastScopeCurrent(owner)) return result;
  // 主状态已经提交。只处理之前观察到的告警和终态运行，辅助操作失败保留提醒，不能让模型误重试。
  const where = and(inboxGuard, inboxHandledWhere(sessionId, activity),
    eq(sessions.inboxHandledAt, Date.parse(inboxHandledAt)))!;
  try {
    assertCommit();
    clearSessionAttention(sessionId, 'explicit');
    if (alerts) await dismissSessionAlerts(alerts, {
      client, assertCommit, where,
      waitForError: async (sid, cid) => {
        const { whenTurnErrorPersisted } = await import('../messagePersistBroadcaster.js');
        await whenTurnErrorPersisted(sid, cid);
      },
      publishMessage: message => broadcastMessageRow(sessionId, message, owner),
    });
  } catch {
    // 新轮次或账号变化时不再清理。
  }
  try {
    if (storage && runs?.length) {
      const touched = await markHandledInboxRunsRead(sessionId, assertCommit, {
        list: async () => runs,
        mark: runId => storage.markRunRead(runId, { sessionId, where, assertCommit }),
      });
      if (touched.size) {
        const { broadcastSchedulerChanged } = await import('../maker-ipc/schedule.js');
        assertCommit();
        for (const id of touched) broadcastSchedulerChanged(id);
      }
    }
  } catch {
    // 运行记录可在下次同步时重新核对。
  }
  return result;
}

export async function completeSessionsOnDesktop(
  sessionIds: string[],
  access: InboxAccess,
): ReturnType<CompleteSessionsDeps['completeSessions']> {
  const db = access.client.drizzle;
  await access.verify([]);
  const { changed, error } = await completeSessionsInCore(sessionIds, {
    db,
    callerSessionId: access.callerSessionId,
    preserveHandled: !access.callerSessionId,
    isShared: access.isShared,
    isBusyForArchive: access.isBusyForArchive,
    beforeMutation: id => access.verify([id]),
    patchInboxHandled: (id, activity, options) =>
      withSessionRouteLock(id, () => markHandled(access, id, activity, options?.markSilent === true)),
    archiveSession: async (id, activity) => {
      const [row] = await setSessionsStatusInDb([id], 'archived', async () => {
        await access.verify([id]);
        await assertInboxCompletionTargetCurrent(db, id, 'archived', activity, { preserveHandled: !access.callerSessionId });
        assertWritable(access, id);
      }, activity, access.onInboxCommit);
      return row;
    },
  });
  // 提交后再切号或换输入时保留已处理的 ID，不能把旧账号的标题和目录带到新一轮。
  try {
    if (access.callerSessionId) access.assertCurrent(access.callerSessionId);
  } catch {
    for (const item of changed) {
      item.title = null;
      item.workingDir = null;
    }
  }
  if (!error) return { ok: true, changed };
  return {
    ok: false, ...inboxFailure(error.cause), changed, failedSessionId: error.sessionId,
    remainingSessionIds: error.beforeWrites
      ? sessionIds.filter(id => id !== error.sessionId)
      : sessionIds.slice(sessionIds.indexOf(error.sessionId) + 1),
  };
}

/** 受控端只接受分发器已授权的单个本机任务，按当前账号重新取数和判定。 */
export async function completeRemoteInboxOnDesktop(
  sessionId: string,
  assertAccess: () => void,
  deps: Pick<InboxAccess, 'isShared' | 'isBusyForArchive'>,
): ReturnType<CompleteSessionsDeps['completeSessions']> {
  const failure = (errorCode: string, message: string) => ({
    ok: false as const, changed: [], failedSessionId: sessionId, remainingSessionIds: [], errorCode, message,
  });
  const unknownOutcome = () => failure('REMOTE_RESULT_UNKNOWN', '无法确认目标电脑的处理结果，请重新查询任务。');
  let committed = false;
  try {
    const snapshot = getCurrentDbClientSnapshot();
    if (!snapshot || isAppSessionBoundaryPending()) return failure('HOST_NOT_READY', '目标电脑尚未就绪。');
    const owner = activeOwnerScopeKey();
    const assertCurrent = (id: string) => {
      if (!snapshot.userId || isAppSessionBoundaryPending() || activeOwnerScopeKey() !== owner ||
          getCurrentDbClientSnapshot() !== snapshot || snapshot.userId !== getActiveAppSession().dataOwnerId) {
        throw createIpcError('OWNER_CHANGED', 'Host account changed before inbox completion');
      }
      try {
        assertAccess();
      } catch {
        throw createIpcError('PERMISSION_DENIED', '当前设备授权已失效。');
      }
      if (id !== sessionId || deps.isShared(id)) throw createIpcError('PERMISSION_DENIED', '无法操作这个任务。');
    };
    const db = snapshot.client.drizzle;
    const verify = async () => {
      assertCurrent(sessionId);
      const [target] = await db.select({ id: sessions.id }).from(sessions)
        .where(and(eq(sessions.id, sessionId), sql`agent_kind IS NOT 'acp'`, inboxTargetNotShared()));
      assertCurrent(sessionId);
      if (!target) throw createIpcError('NOT_FOUND', '找不到可操作的目标任务。');
    };
    const result = await completeSessionsOnDesktop([sessionId], {
      ...deps, client: snapshot.client, assertCurrent, verify, onInboxCommit: () => { committed = true; },
    });
    if (!result.ok) {
      if (committed || result.errorCode === 'INTERNAL') return unknownOutcome();
      return failure(result.errorCode, '目标电脑拒绝完成这个任务。');
    }
    // 回执也受当前授权约束。包括无写入的幂等重试，都要确认结果仍属于同一任务。
    assertCurrent(sessionId);
    await assertRemoteInboxCompletionCurrent(db, sessionId, result.changed[0]);
    assertCurrent(sessionId);
    return result;
  } catch (error) {
    return committed ? unknownOutcome() : failure(inboxFailure(error).errorCode, '无法在目标电脑上完成这个任务。');
  }
}
