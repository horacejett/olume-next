// 改编自 Cindy v0.1.198 的同名文件（Apache-2.0，Copyright 2026 XD Inc.）。
import { eq, inArray, sql } from 'drizzle-orm';

import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../shared/sessionSource.js';
import { hasInboxBinding, imRouteColumns, isBoundInboxSession, isInboxImSource } from '../hook-control/inboxBinding.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import { assertTaskNotBusyForArchive } from './archiveBusyGuard.js';
import type { DbClient } from './client/DbClient.js';
import { botSessionLinks, imBindings, sessions } from './schema.js';
import { inboxTargetNotShared } from './sharedTasks.js';
import { inboxSessionColumns, queryFollowingSessionIds } from './taskInboxViewCore.js';

export async function markHandledInboxRunsRead<T>(sessionId: string, assertCommit: () => void, deps: {
  list(): Promise<readonly { sessionId?: string | null; runId: string; readAt?: unknown; status: string }[]>;
  mark(runId: string): Promise<T>;
}): Promise<Set<NonNullable<T>>> {
  assertCommit();
  const touched = new Set<NonNullable<T>>();
  for (const run of await deps.list()) {
    if (run.sessionId !== sessionId || run.readAt != null ||
        !['success', 'failed', 'aborted', 'interrupted'].includes(run.status)) continue;
    assertCommit();
    const scheduleId = await deps.mark(run.runId);
    if (scheduleId != null) touched.add(scheduleId);
  }
  return touched;
}

export interface CompleteSessionChangeRow {
  sessionId: string;
  title: string | null;
  workingDir: string | null;
  mode: 'handled' | 'archived';
  inboxHandledAt?: string | null;
}

export interface CompleteSessionsCoreDeps {
  db: DbClient['drizzle'];
  callerSessionId?: string;
  beforeMutation?(sessionId: string): Promise<void>;
  isShared?(sessionId: string): boolean;
  isBusyForArchive?: (sessionId: string) => boolean;
  patchInboxHandled(
    sessionId: string,
    expectedActivity: string | null,
  ): Promise<{ title: string | null; workingDir: string | null; inboxHandledAt: string | null }>;
  onMarkedHandled?(sessionId: string): Promise<void> | void;
  archiveSession(
    sessionId: string,
    expectedActivity: string | null,
  ): Promise<{ title: string | null; workingDir: string | null }>;
}

const msToIso = (ms: number | null | undefined): string | null =>
  ms == null ? null : new Date(ms).toISOString();

/** 预检和持锁写入共用一个读取口径。临时接管缺少可靠绑定状态时禁止回退到普通归档。 */
async function readCompletionTargets(db: DbClient['drizzle'], sessionIds: readonly string[]) {
  const columns = await inboxSessionColumns(db);
  const rows = await db
    .select({
      id: sessions.id,
      status: sessions.status,
      source: sessions.source,
      hiddenAt: sessions.hiddenAt,
      privateTarget: inboxTargetNotShared(),
      orcaRole: sessions.orcaRole,
      orcaRemoteLead: sessions.orcaRemoteLead,
      remoteHostId: sessions.remoteHostId,
      agentDeviceId: sessions.agentDeviceId,
      botLink: botSessionLinks.sessionId,
      ...imRouteColumns(sessions),
      imChannel: columns.imChannel,
      imDefaultRoute: sessions.imDefaultRoute,
      attached: sql<number>`EXISTS (SELECT 1 FROM ${imBindings} WHERE ${imBindings.targetSessionId} = ${sessions.id})`,
      title: sessions.title,
      workingDir: sessions.workingDir,
      projectDir: columns.projectDir,
      pinnedAt: sessions.pinnedAt,
      lastActivityAt: sessions.lastActivityAt,
      userSendAt: sessions.userSendAt,
    })
    .from(sessions)
    .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, sessions.id))
    .where(inArray(sessions.id, [...sessionIds]));
  const byId = new Map(rows.map(row => [row.id, row]));
  const followingIds = await queryFollowingSessionIds(db);

  return (id: string) => {
    const row = byId.get(id);
    if (!row || row.hiddenAt != null || row.orcaRole === 'worker' || row.orcaRemoteLead != null) {
      throwIpcError('NOT_FOUND', '找不到可完成的目标任务。');
    }
    // 当前桌面归档事务要求全部 BOT 走专用生命周期，不能只在执行到该项时才拒绝。
    if (!row.privateTarget || row.source === 'bot' || row.botLink != null || row.source === 'plugin' || row.source === 'shared') {
      throwIpcError('PRECONDITION_FAILED', '无法在收件箱中完成受管任务或共享任务。');
    }
    if (row.remoteHostId != null || row.agentDeviceId != null) {
      throwIpcError('PRECONDITION_FAILED', '无法在本机核实远程任务的运行状态。');
    }
    if (!DESKTOP_TASK_LIST_SESSION_SOURCES.includes(row.source)) {
      throwIpcError('NOT_FOUND', '找不到可完成的目标任务。');
    }
    if (row.status !== 'active' && row.status !== 'archived') {
      throwIpcError('PRECONDITION_FAILED', '已删除或状态未知的任务不能标记完成。');
    }
    const bound = isBoundInboxSession(row);
    const routeIds = [row.imChannel, row.imBotContextId, row.imUserId, row.feishuBotAppId, row.feishuOpenId];
    const hasRoute = isInboxImSource(row) || row.source === 'feishu-hook' || row.imDefaultRoute != null ||
      routeIds.some(value => value != null) || hasInboxBinding(row.id, row);
    const incomplete = routeIds.some(value => value != null && !value.trim()) ||
      (row.imBotContextId == null) !== (row.imUserId == null) ||
      (row.feishuBotAppId == null) !== (row.feishuOpenId == null);
    if (row.attached || (row.status === 'active' && hasRoute && (!bound || incomplete))) {
      throwIpcError('PRECONDITION_FAILED', '请先确认任务的消息渠道绑定状态。');
    }
    const keepActive = bound || row.pinnedAt != null || followingIds.has(id);
    return { row, keepActive, expectedActivity: msToIso(row.lastActivityAt ?? row.userSendAt) };
  };
}

/** 在路由锁内重读，避免把排队期间已置顶、绑定、收到新消息的会话按原状态归档。 */
export async function assertInboxCompletionTargetCurrent(
  db: DbClient['drizzle'],
  sessionId: string,
  mode: CompleteSessionChangeRow['mode'],
  expectedActivity: string | null,
): Promise<void> {
  const target = await readCompletionTargets(db, [sessionId]);
  const current = target(sessionId);
  if (current.row.status !== 'active' || current.keepActive !== (mode === 'handled') ||
      current.expectedActivity !== expectedActivity) {
    throwIpcError('PRECONDITION_FAILED', '任务状态已变化，请重新查询后再操作。');
  }
}

export async function completeSessionsInCore(
  sessionIds: readonly string[],
  deps: CompleteSessionsCoreDeps,
): Promise<{ changed: CompleteSessionChangeRow[]; error?: { sessionId: string; cause: unknown; beforeWrites?: true } }> {
  if (!sessionIds.length) return { changed: [] };
  const getTarget = await readCompletionTargets(deps.db, sessionIds);
  const targets = [];
  for (const id of sessionIds) {
    try {
      const target = getTarget(id);
      if (deps.isShared?.(id)) throwIpcError('PERMISSION_DENIED', '无法在收件箱中完成共享任务。');
      if (!target.keepActive && target.row.status === 'active' && id === deps.callerSessionId) {
        throwIpcError('PRECONDITION_FAILED', '不能通过完成操作归档当前正在运行的任务本身。');
      }
      targets.push(target);
    } catch (cause) {
      return { changed: [], error: { sessionId: id, cause, beforeWrites: true } };
    }
  }

  const changed: CompleteSessionChangeRow[] = [];
  for (const { row, keepActive, expectedActivity } of targets) {
    const sessionId = row.id;
    try {
      await deps.beforeMutation?.(sessionId);
      if (row.status === 'archived') {
        changed.push({
          sessionId,
          title: row.title ?? null,
          workingDir: row.workingDir ?? null,
          mode: 'archived',
        });
        continue;
      }
      assertTaskNotBusyForArchive(sessionId, deps.isBusyForArchive);
      if (keepActive) {
        const updated = await deps.patchInboxHandled(sessionId, expectedActivity);
        await deps.onMarkedHandled?.(sessionId);
        changed.push({
          sessionId,
          title: updated.title ?? row.title ?? null,
          workingDir: updated.workingDir ?? row.workingDir ?? null,
          mode: 'handled',
          inboxHandledAt: updated.inboxHandledAt ?? null,
        });
      } else {
        const archived = await deps.archiveSession(sessionId, expectedActivity);
        changed.push({
          sessionId,
          title: archived.title ?? row.title ?? null,
          workingDir: archived.workingDir ?? row.workingDir ?? null,
          mode: 'archived',
        });
      }
    } catch (cause) {
      return { changed, error: { sessionId, cause } };
    }
  }
  return { changed };
}
