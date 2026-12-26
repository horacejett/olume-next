// 改编自 Cindy v0.1.198（Apache-2.0，Copyright 2026 XD Inc.）。
import type { CompleteSessionsDeps } from '@cindy/mcps';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { isIpcError } from '../../shared/ipc-errors.js';
import { clearSessionAttention } from '../appBadgeService.js';
import { captureDataOwnerBroadcastScope, isDataOwnerBroadcastScopeCurrent } from '../device-link/broadcast-tap.js';
import { taskActionRevocationCode } from '../maker-ipc/taskActionAuthorization.js';
import { getScheduleStorageIfInitialized } from '../scheduler-host/index.js';
import { assertTaskNotBusyForArchive } from './archiveBusyGuard.js';
import { isDbClientNotReadyError } from './client/current.js';
import type { DbClient } from './client/DbClient.js';
import {
  assertInboxCompletionTargetCurrent, completeSessionsInCore, markHandledInboxRunsRead,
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
  callerSessionId: string;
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

async function markHandled(access: InboxAccess, sessionId: string, activity: string | null) {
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
  await assertInboxCompletionTargetCurrent(client.drizzle, sessionId, 'handled', activity);
  assertCommit();
  const inboxGuard = and(
    inboxTargetNotShared(), isNull(sessions.hiddenAt), isNull(sessions.orcaRemoteLead),
    isNull(sessions.remoteHostId), isNull(sessions.agentDeviceId),
    sql`orca_role IS NOT 'worker' AND source NOT IN ('bot', 'shared', 'plugin', 'review', 'side-chat')
      AND NOT EXISTS (SELECT 1 FROM bot_session_links WHERE session_id = sessions.id)
      AND NOT EXISTS (SELECT 1 FROM im_bindings WHERE target_session_id = sessions.id)`,
  );
  const updated = await patchSessionMetaInDb(sessionId, { inboxHandled: activity }, {
    routeLockHeld: true, beforeWrite: assertCommit, inboxGuard,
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
    isShared: access.isShared,
    isBusyForArchive: access.isBusyForArchive,
    beforeMutation: id => access.verify([id]),
    patchInboxHandled: (id, activity) => withSessionRouteLock(id, () => markHandled(access, id, activity)),
    archiveSession: async (id, activity) => {
      const [row] = await setSessionsStatusInDb([id], 'archived', async () => {
        await access.verify([id]);
        await assertInboxCompletionTargetCurrent(db, id, 'archived', activity);
        assertWritable(access, id);
      }, activity);
      return row;
    },
  });
  // 提交后再切号或换输入时保留已处理的 ID，不能把旧账号的标题和目录带到新一轮。
  try {
    access.assertCurrent(access.callerSessionId);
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
