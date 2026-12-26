// 改编自 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.）。
import { DeviceLinkError, isScopedPeer, type InvokeResultPayload } from '@cindy/device-link';
import type { ArchiveSessionsDeps, CompleteSessionItem, CompleteSessionsResult, SessionStatusChangeItem } from '@cindy/mcps';
import { TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE } from '../localDb/archiveBusyGuard.js';
import { assertTaskActionCurrent, captureTaskActionSyncGuard } from '../maker-ipc/taskActionAuthorization.js';

type Failure = { errorCode: string; message: string };
export { failure as remoteSessionMutationFailure };
const unknownOutcome = (): Failure => ({
  errorCode: 'REMOTE_RESULT_UNKNOWN',
  message: '未收到可信回执，失败项可能已生效；请先查询目标任务状态再决定是否重试。后续项未执行。',
});

function failure(code: string, message: string, beforeSend = false): Failure {
  const actual = code === 'IPC_ERROR'
    ? /(?:^|:\s*(?:Error:\s*)?)\[([A-Z0-9_]+)]/.exec(message)?.[1] ?? code
    : code;
  switch (actual) {
    case 'CHANNEL_NOT_ALLOWED':
    case 'VERSION_MISMATCH':
      return { errorCode: 'REMOTE_UNSUPPORTED', message: '目标电脑的版本不支持此任务状态操作。' };
    case 'DEVICE_OFFLINE':
      return { errorCode: 'REMOTE_DEVICE_OFFLINE', message: '目标电脑不在线。' };
    case 'ACCESS_REVOKED':
      return { errorCode: 'REMOTE_ACCESS_REVOKED', message: '目标电脑已撤销远程控制授权。' };
    case 'PERMISSION_DENIED':
    case 'REMOTE_DISABLED':
    case 'DEVICE_LINK_CONTROL_DISABLED':
      return { errorCode: 'REMOTE_DISABLED', message: '未允许远程控制目标电脑。' };
    case 'BACKPRESSURE':
      if (!beforeSend) return unknownOutcome();
      return { errorCode: 'REMOTE_UNAVAILABLE', message: '发送队列拥塞，尚未发送到目标电脑。' };
    case 'LINK_NOT_OPEN':
    case 'NOT_CONNECTED':
    case 'DEVICE_LINK_NOT_CONNECTED':
    case 'DEVICE_LINK_STANDBY':
    case 'DEVICE_UNRESPONSIVE':
      return { errorCode: 'REMOTE_UNAVAILABLE', message: '暂时无法连接目标电脑。' };
    case 'INVALID_PARAMS':
      return { errorCode: 'INVALID_ARGS', message: '目标电脑拒绝了任务状态参数。' };
    case 'PRECONDITION_FAILED':
      if (message.includes('[PRECONDITION_FAILED] Inbox activity changed before completion')) {
        return { errorCode: 'PRECONDITION_FAILED', message: '目标任务在标记完成前收到了新活动，已保留在待处理中。' };
      }
      if (message.includes(`[PRECONDITION_FAILED] ${TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE}`)
          || (code === 'PRECONDITION_FAILED' && message.includes(TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE))) {
        return { errorCode: 'PRECONDITION_FAILED', message: '目标任务仍在运行或准备运行，无法归档。' };
      }
      if (message.includes('[PRECONDITION_FAILED] 已删除的任务不能恢复或归档') ||
          message.includes('[PRECONDITION_FAILED] Bot task lifecycle is managed by teammate recovery and history controls')) {
        return { errorCode: 'PRECONDITION_FAILED', message: '目标任务已删除或由专属生命周期管理，不能通过此工具恢复或归档。' };
      }
      return unknownOutcome();
    case 'NOT_FOUND':
      if (message.includes('[NOT_FOUND] Session 不存在')) {
        return { errorCode: 'NOT_FOUND', message: '目标任务不存在。' };
      }
      return unknownOutcome();
    default:
      return unknownOutcome();
  }
}

interface RemoteInvokeDeps {
  captureAccess(): () => void;
  invoke(
    deviceId: string,
    channel: string,
    args: unknown[],
    options?: { preSend?: () => void; onRequestWritten?: () => void },
  ): Promise<InvokeResultPayload>;
}

/** Reuse the remote UI's narrow patch-meta service; no new channel, DB writes or retries. */
export function createRemoteSessionsStatusSetter(deps: RemoteInvokeDeps): NonNullable<ArchiveSessionsDeps['setRemoteSessionsStatus']> {
  return async ({ deviceId, sessionIds, status }) => {
    const assertActionCurrent = captureTaskActionSyncGuard();
    const changed: SessionStatusChangeItem[] = [];
    const fail = (index: number, reason: Failure) => ({
      ok: false as const,
      ...reason,
      changed,
      failedSessionId: sessionIds[index],
      remainingSessionIds: sessionIds.slice(index + 1),
    });
    let assertCurrent: () => void;
    try {
      assertCurrent = deps.captureAccess();
    } catch {
      return fail(0, { errorCode: 'HOST_NOT_READY', message: '账号正在切换，没有写入。' });
    }
    for (const [index, sessionId] of sessionIds.entries()) {
      try {
        assertCurrent();
      } catch {
        // Preserve receipts without returning the previous account's metadata.
        changed.forEach((item) => { item.title = null; item.workingDir = null; });
        return fail(index, { errorCode: 'HOST_NOT_READY', message: '账号已切换，当前项及后续项未执行。' });
      }
      try {
        await assertTaskActionCurrent();
        assertCurrent();
      } catch {
        // The async authorization check can also cross an account boundary.
        changed.forEach((item) => { item.title = null; item.workingDir = null; });
        return fail(index, {
          errorCode: 'TASK_ACTION_AUTHORIZATION_EXPIRED',
          message: '请求来源已失效，当前项及后续项未执行。',
        });
      }
      let response: InvokeResultPayload;
      let actionExpiredBeforeSend = false;
      try {
        response = await deps.invoke(deviceId, 'local-db:sessions:patch-meta', [sessionId, { status }], {
          preSend: () => {
            assertCurrent();
            try { assertActionCurrent?.(); } catch (error) {
              actionExpiredBeforeSend = true;
              throw error;
            }
          },
        });
      } catch (error) {
        if (actionExpiredBeforeSend) {
          changed.forEach((item) => { item.title = null; item.workingDir = null; });
          return fail(index, {
            errorCode: 'TASK_ACTION_AUTHORIZATION_EXPIRED',
            message: '请求来源已失效，当前项及后续项未执行。',
          });
        }
        try { assertCurrent(); } catch {
          changed.forEach((item) => { item.title = null; item.workingDir = null; });
        }
        const reason = error instanceof DeviceLinkError
          ? (error.inFlight ? unknownOutcome() : failure(error.code, error.message, true))
          : failure('IPC_ERROR', error instanceof Error ? error.message : '');
        return fail(index, reason);
      }
      try {
        assertCurrent();
      } catch {
        changed.forEach((item) => { item.title = null; item.workingDir = null; });
        return fail(index, unknownOutcome());
      }
      if (!response.ok) return fail(index, failure(response.error.code, response.error.message));
      const row = response.result as Record<string, unknown> | null;
      if (!row || typeof row !== 'object' || Array.isArray(row) || row.id !== sessionId || row.status !== status) {
        return fail(index, unknownOutcome());
      }
      changed.push({
        sessionId,
        status,
        title: typeof row.title === 'string' ? row.title : null,
        workingDir: typeof row.workingDir === 'string' ? row.workingDir : null,
      });
    }
    return { ok: true, changed };
  };
}

/** 只承认目标端明确拒绝本项的结果。对端返回的内部报错、路径和未知错误码不可出现在工具消息中。 */
function completionRefusal(code: string): Failure {
  switch (code) {
    case 'PRECONDITION_FAILED':
      return { errorCode: code, message: '任务正在运行、状态已变化或不支持完成，请重新查询。' };
    case 'NOT_FOUND':
      return { errorCode: code, message: '找不到可完成的目标任务。' };
    case 'OWNER_CHANGED':
      return { errorCode: code, message: '目标电脑已切换账号，当前项及后续项未执行。' };
    case 'HOST_NOT_READY':
      return { errorCode: code, message: '目标电脑尚未就绪。' };
    case 'INVALID_ARGS':
    case 'INVALID_PARAMS':
      return { errorCode: 'INVALID_ARGS', message: '目标电脑拒绝了完成任务的参数。' };
    case 'PERMISSION_DENIED':
    case 'NOT_AUTHORIZED':
      return { errorCode: code, message: '无权在目标电脑上完成此任务。' };
    default:
      return unknownOutcome();
  }
}

function receiptForDevice(value: unknown, deviceId: string): value is Record<string, unknown> {
  // 传输层已用 pending.dst 校验帧来源。上游回执不要求重复携带设备 ID，但不能与目标矛盾。
  return !!value && typeof value === 'object' && !Array.isArray(value) &&
    (!('deviceId' in value) || value.deviceId === deviceId);
}

/** 每次请求只有一项；迟到、混批和不完整的回执都不能当作本项已完成。 */
function readCompletionReceipt(
  reply: unknown,
  deviceId: string,
  sessionId: string,
): CompleteSessionItem | Failure {
  if (!receiptForDevice(reply, deviceId)) return unknownOutcome();
  if (reply.ok === false) {
    if ('result' in reply || !receiptForDevice(reply.error, deviceId)) return unknownOutcome();
    const { code, message } = reply.error;
    if (typeof code !== 'string' || typeof message !== 'string') return unknownOutcome();
    if (code === 'IPC_ERROR' && message === '[OWNER_CHANGED] Host account changed before inbox completion') {
      return completionRefusal('OWNER_CHANGED');
    }
    if ((code === 'IPC_ERROR' || code === 'INVALID_PARAMS') &&
        message.includes('field not allowed in patch-meta: completeInbox')) {
      return { errorCode: 'REMOTE_UNSUPPORTED', message: '目标电脑的版本不支持完成任务。' };
    }
    return failure(code, message);
  }
  if (reply.ok !== true || 'error' in reply) return unknownOutcome();
  const result = reply.result;
  if (!receiptForDevice(result, deviceId) || 'error' in result || !Array.isArray(result.changed)) return unknownOutcome();
  const remaining = result.remainingSessionIds;
  if (remaining !== undefined && (!Array.isArray(remaining) || remaining.length !== 0)) return unknownOutcome();
  if (result.ok === false && result.failedSessionId === sessionId && result.changed.length === 0 &&
      typeof result.errorCode === 'string' && typeof result.message === 'string') {
    return completionRefusal(result.errorCode);
  }
  const item: unknown = result.changed.length === 1 ? result.changed[0] : null;
  if (result.ok !== true || result.failedSessionId !== undefined || result.errorCode !== undefined ||
      !receiptForDevice(item, deviceId) || item.sessionId !== sessionId) return unknownOutcome();
  const { mode, inboxHandledAt } = item;
  if (mode !== 'archived' && !(mode === 'handled' && typeof inboxHandledAt === 'string' &&
      Number.isFinite(Date.parse(inboxHandledAt)))) return unknownOutcome();
  return {
    sessionId,
    title: typeof item.title === 'string' ? item.title : null,
    workingDir: typeof item.workingDir === 'string' ? item.workingDir : null,
    mode,
    ...(mode === 'handled' && typeof inboxHandledAt === 'string' ? { inboxHandledAt } : {}),
  };
}

interface RemoteCompletionDeps extends RemoteInvokeDeps {
  verifyAccess?(): Promise<void>;
}

const redactCompletionErrors = new Set([
  'OWNER_CHANGED', 'REMOTE_ACCESS_REVOKED', 'REMOTE_DISABLED', 'NOT_AUTHORIZED', 'PERMISSION_DENIED',
  'REMOTE_RESULT_UNKNOWN', 'TASK_ACTION_AUTHORIZATION_EXPIRED', 'HOST_NOT_READY',
]);

export function createRemoteSessionsCompleter(deps: RemoteCompletionDeps) {
  return async (deviceId: string, sessionIds: string[]): Promise<CompleteSessionsResult> => {
    const assertActionCurrent = captureTaskActionSyncGuard();
    const changed: CompleteSessionItem[] = [];
    const fail = (index: number, reason: Failure): CompleteSessionsResult => ({
      ok: false,
      ...reason,
      changed: redactCompletionErrors.has(reason.errorCode)
        ? changed.map(item => ({ ...item, title: null, workingDir: null }))
        : changed,
      failedSessionId: sessionIds[index],
      remainingSessionIds: sessionIds.slice(index + 1),
    });
    if (!deviceId || deviceId !== deviceId.trim() || deviceId === 'local' || deviceId === 'all' ||
        deviceId.includes('::') || isScopedPeer(deviceId)) {
      return fail(0, { errorCode: 'PERMISSION_DENIED', message: '只能在指定的同账号电脑上完成任务。' });
    }
    let assertCurrent: () => void;
    try {
      assertCurrent = deps.captureAccess();
    } catch {
      return fail(0, { errorCode: 'HOST_NOT_READY', message: '账号或目标电脑尚未就绪，没有写入。' });
    }
    const assertSend = () => {
      assertActionCurrent?.();
      assertCurrent();
    };
    const verify = async () => {
      await assertTaskActionCurrent();
      await deps.verifyAccess?.();
    };
    const expired = {
      errorCode: 'TASK_ACTION_AUTHORIZATION_EXPIRED',
      message: '请求来源已失效，当前项及后续项未执行。',
    };
    for (const [index, sessionId] of sessionIds.entries()) {
      try {
        assertCurrent();
      } catch {
        return fail(index, { errorCode: 'HOST_NOT_READY', message: '账号或目标授权已变化，当前项及后续项未执行。' });
      }
      try {
        await verify();
        assertSend();
      } catch {
        return fail(index, expired);
      }

      // 可靠传输可能为同一请求重新检查 preSend。首帧发出后撤权，不能再声称这条任务没有写入。
      let written = false;
      let revoked = false;
      let reply: InvokeResultPayload;
      try {
        reply = await deps.invoke(deviceId, 'local-db:sessions:patch-meta', [sessionId, { completeInbox: true }], {
          preSend: () => {
            try { assertSend(); } catch (error) {
              revoked = true;
              throw error;
            }
          },
          onRequestWritten: () => { written = true; },
        });
      } catch (error) {
        const inFlight = written || (error instanceof DeviceLinkError && error.inFlight);
        if (revoked) return fail(index, inFlight ? unknownOutcome() : expired);
        try {
          await verify();
          assertSend();
        } catch {
          return fail(index, unknownOutcome());
        }
        if (inFlight) return fail(index, unknownOutcome());
        return fail(index, error instanceof DeviceLinkError
          ? failure(error.code, error.message, true)
          : failure('IPC_ERROR', error instanceof Error ? error.message : ''));
      }

      try {
        await verify();
        assertSend();
        const receipt = readCompletionReceipt(reply, deviceId, sessionId);
        if ('errorCode' in receipt) return fail(index, receipt);
        changed.push(receipt);
      } catch {
        return fail(index, unknownOutcome());
      }
    }
    return { ok: true, changed };
  };
}
