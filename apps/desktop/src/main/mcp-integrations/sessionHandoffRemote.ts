import { normalizeAutoTitle } from '@cindy/maker-shared/session-title';
import { creationOperation, remoteSessionCreationSchema, remoteSessionCreatedSchema, type RemoteSessionCreation, type RemoteSessionCreated } from '../../shared/remoteSessionCreation.js';
import { captureTaskActionSyncGuard } from '../maker-ipc/taskActionAuthorization.js';
import type { CapturedAgentRequest } from '../maker-ipc/forwardedRequest.js';
import type { ForwardedRequestSource } from '../../shared/forwardedRequest.js';
import {
  DeviceLinkError,
  DL_SESSION_HANDOFF_CHANNEL,
  type InvokeResultPayload,
} from '@cindy/device-link';
import { issueRemoteTaskActionReceipt, releaseRemoteTaskActionReceipt } from '../maker-ipc/remoteTaskActionReceipt.js';

/**
 * send_to_session 的跨电脑发送端：把消息交给目标电脑，由它用本机 send_to_session 的
 * 同一条通路新建或投递到既有任务（恢复、排队、落库一致）。授权沿用同账号远程控制。
 * 不重试：没有回执时报 DELIVERY_UNKNOWN，由调用方先查再决定是否重发。
 */
export interface QualifiedSessionTarget {
  deviceId: string;
  sessionId: string;
}

export interface RemoteSessionHandoffRequest {
  sessionId: string;
  message: string;
  sender: { sessionId: string; title?: string };
  requestSource?: ForwardedRequestSource;
  taskActionReceipt?: string;
  action?: 'create';
  create?: RemoteSessionCreation;
}

export type RemoteSessionHandoffResult =
  | {
      ok: true;
      agentKind: 'claude-code' | 'codex' | 'pi';
      wakeKind: 'resumed' | 'already-active' | 'queued';
      targetTitle: string | null;
      targetLastUserSendAt: string | null;
    }
  | { ok: false; errorCode: RemoteSessionHandoffErrorCode; message: string };

export type RemoteSessionHandoffErrorCode =
  | 'NOT_FOUND'
  | 'ARCHIVED'
  | 'DELETED'
  | 'UNSUPPORTED_CAPABILITY'
  | 'INVALID_ARGS'
  | 'HOST_NOT_READY'
  | 'REMOTE_UNSUPPORTED'
  | 'REMOTE_DEVICE_OFFLINE'
  | 'REMOTE_DISABLED'
  | 'REMOTE_UNAVAILABLE'
  | 'DELIVERY_UNKNOWN'
  | 'CREATED_NOT_DELIVERED'
  | 'WORKTREE_UNAVAILABLE'
  | 'BUDGET_MODEL_REQUIRES_API_MODE'
  | 'PROVIDER_ROUTE_UNAVAILABLE'
  | 'REQUEST_CANCELLED'
  | 'TASK_ACTION_AUTHORIZATION_EXPIRED';

type CreationResult =
  | (RemoteSessionCreated & { ok: true; wakeKind: 'created'; targetLastUserSendAt: string | null })
  | Extract<RemoteSessionHandoffResult, { ok: false }>;

interface HandoffInput {
  assertSourceCurrent?(): void;
  message: string;
  sender(): Promise<RemoteSessionHandoffRequest['sender']>;
}

const CREATE_REJECTIONS = new Set([
  'CREATED_NOT_DELIVERED', 'WORKTREE_UNAVAILABLE', 'BUDGET_MODEL_REQUIRES_API_MODE',
  'PROVIDER_ROUTE_UNAVAILABLE', 'TASK_ACTION_AUTHORIZATION_EXPIRED', 'REQUEST_CANCELLED',
]);

/**
 * 目标电脑明确拒绝、消息没有进入目标任务的错误码（与本机 send_to_session 同名同义）。
 * AGENT_NOT_READY 不在其中：它可能发生在消息已记入目标任务之后，按结果未知处理。
 */
const TARGET_REJECTIONS = new Set<string>([
  'NOT_FOUND',
  'ARCHIVED',
  'DELETED',
  'UNSUPPORTED_CAPABILITY',
  'INVALID_ARGS',
  'HOST_NOT_READY',
]);
const AGENT_KINDS = new Set(['claude-code', 'codex', 'pi']);
const WAKE_KINDS = new Set(['resumed', 'already-active', 'queued']);

function encodedIpcCode(message: string): string | null {
  return /(?:^|:\s*(?:Error:\s*)?)\[([A-Z0-9_]+)]/.exec(message)?.[1] ?? null;
}

/** 只有能证明「请求没有到达对方业务处理」的错误才报未发出；其余一律按结果未知。 */
function transportFailure(
  code: string,
  message: string,
): RemoteSessionHandoffResult & { ok: false } {
  const actual = code === 'IPC_ERROR' ? (encodedIpcCode(message) ?? code) : code;
  switch (actual) {
    case 'CHANNEL_NOT_ALLOWED':
    case 'VERSION_MISMATCH':
      return {
        ok: false,
        errorCode: 'REMOTE_UNSUPPORTED',
        message: '目标电脑的版本不支持接收其它电脑的任务消息，消息没有发出。',
      };
    case 'DEVICE_OFFLINE':
      return {
        ok: false,
        errorCode: 'REMOTE_DEVICE_OFFLINE',
        message: '目标电脑不在线，消息没有发出。',
      };
    case 'REMOTE_DISABLED':
    case 'DEVICE_LINK_CONTROL_DISABLED':
    case 'ACCESS_REVOKED':
    case 'PERMISSION_DENIED':
      return {
        ok: false,
        errorCode: 'REMOTE_DISABLED',
        message: '目标电脑未允许本机远程控制，消息没有发出。',
      };
    case 'LINK_NOT_OPEN':
    case 'NOT_CONNECTED':
    case 'BACKPRESSURE':
    case 'DEVICE_LINK_NOT_CONNECTED':
    case 'DEVICE_LINK_STANDBY':
      return {
        ok: false,
        errorCode: 'REMOTE_UNAVAILABLE',
        message: '暂时无法连接目标电脑，消息没有发出。',
      };
    // 隧道层的 NOT_FOUND 不在此列：被控端在 handler 完成后复核可见性与账号时也抛它，
    // 无法与投递前的拒绝区分，落到下面的结果未知。目标任务不存在由 handler 以数据返回。
    case 'INVALID_PARAMS':
      return { ok: false, errorCode: 'INVALID_ARGS', message: '目标电脑拒绝了这条消息的参数。' };
    default:
      return {
        ok: false,
        errorCode: 'DELIVERY_UNKNOWN',
        message: '没有收到目标电脑的回执，消息可能已送达。重发前请先读取该任务的聊天记录确认。',
      };
  }
}

export function createRemoteSessionHandoff(deps: {
  captureRequest?: (sessionId: string, supplement: string) => Promise<CapturedAgentRequest>;
  captureAccess(): () => void;
  inboundAccessBlock?(deviceId: string): boolean;
  invoke(
    deviceId: string,
    channel: string,
    args: unknown[],
    options?: { preSend?: () => void; onRequestWritten?: () => void },
  ): Promise<InvokeResultPayload>;
}) {
  function handoff(target: QualifiedSessionTarget, request: HandoffInput & { create(): Promise<RemoteSessionCreation> }): Promise<CreationResult>;
  function handoff(target: QualifiedSessionTarget, request: HandoffInput): Promise<RemoteSessionHandoffResult>;
  async function handoff(
    target: QualifiedSessionTarget,
    request: HandoffInput & { create?(): Promise<RemoteSessionCreation> },
  ): Promise<RemoteSessionHandoffResult | CreationResult> {
    const notSent = (): RemoteSessionHandoffResult => ({
      ok: false,
      errorCode: 'HOST_NOT_READY',
      message: '账号正在切换，消息没有发出。',
    });
    // 同一份账号记录覆盖整次调用：读来源之前记录，发送前与收到回执后各核对一次。
    const assertActionSync = captureTaskActionSyncGuard();
    let assertCurrent: () => void;
    let sender: RemoteSessionHandoffRequest['sender'];
    let creation: RemoteSessionCreation | undefined;
    let captured: CapturedAgentRequest | undefined;
    try {
      const assertAccount = deps.captureAccess();
      assertCurrent = () => {
        assertAccount();
        request.assertSourceCurrent?.();
        if (request.create && deps.inboundAccessBlock?.(target.deviceId))
          throw new Error('[ACCESS_REVOKED] 无法反向校验新建任务授权。');
      };
      if (request.create && deps.inboundAccessBlock?.(target.deviceId))
        return { ok: false, errorCode: 'REMOTE_DISABLED', message: '本机未允许目标电脑回查授权，任务未创建。' };
      if (request.create) {
        assertCurrent();
        const parsed = remoteSessionCreationSchema.safeParse(await request.create());
        if (!parsed.success) return { ok: false, errorCode: 'INVALID_ARGS', message: '远程任务参数无效。' };
        creation = parsed.data;
        assertCurrent();
      }
      sender = await request.sender();
      if (creation) assertCurrent();
      captured = await deps.captureRequest?.(sender.sessionId, request.message);
      assertCurrent();
    } catch {
      return notSent();
    }
    let response: InvokeResultPayload;
    let taskActionReceipt: string | undefined;
    let requestWritten = false;
    let continuedAfterWrite = false;
    let preSendRejection: RemoteSessionHandoffResult | undefined;
    const beforeWriteFailure = (): RemoteSessionHandoffResult => {
      if (creation && deps.inboundAccessBlock?.(target.deviceId))
        return { ok: false, errorCode: 'REMOTE_DISABLED', message: '远控授权已撤回，未发送建档请求。' };
      if (creation && request.assertSourceCurrent)
        return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: '发起任务授权已失效，未发送建档请求。' };
      return notSent();
    };
    const releaseReceipt = () => {
      if (taskActionReceipt) releaseRemoteTaskActionReceipt(taskActionReceipt);
    };
    const finishTransportFailure = (code: string, message: string, responseReceived = false) => {
      // The remote DB can overload while reading a receipt after its write.
      const actual = code === 'IPC_ERROR' ? encodedIpcCode(message) : code;
      const deliveryUncertain = requestWritten && (!responseReceived || continuedAfterWrite);
      // 收端在处理后还会复查账号与链路，不能把写入后的撤权当作未建档。
      const uncertainCreate = creation && requestWritten && responseReceived &&
        (actual === 'ACCESS_REVOKED' || actual === 'PERMISSION_DENIED');
      const uncertain = deliveryUncertain || uncertainCreate || (responseReceived && actual === 'BACKPRESSURE');
      const result = transportFailure(uncertain ? 'UNKNOWN' : code, message);
      if (result.errorCode !== 'DELIVERY_UNKNOWN') releaseReceipt();
      return result;
    };
    try {
      // Old Hosts cannot recheck queued authority. Probe before sending any content.
      const support = await deps.invoke(target.deviceId, DL_SESSION_HANDOFF_CHANNEL,
        [{ action: 'task-action-capability', sessionId: target.sessionId }], { preSend: assertCurrent });
      if (creation && !support.ok) {
        const failure = transportFailure(support.error.code, support.error.message);
        return failure.errorCode !== 'DELIVERY_UNKNOWN' ? failure :
          { ok: false, errorCode: 'REMOTE_UNAVAILABLE', message: '无法确认目标电脑能力，未发送建档请求。' };
      }
      if (!support.ok || (support.result as { taskActionVersion?: unknown } | null)?.taskActionVersion !== 1)
        return { ok: false, errorCode: 'REMOTE_UNSUPPORTED', message: 'The other computer must support task-action authorization before a message can be sent.' };
      const capability = support.result as { ordinaryCreateVersion?: unknown; ordinaryCreateAutoTitle?: unknown };
      if (creation && capability.ordinaryCreateVersion !== 1)
        return { ok: false, errorCode: 'REMOTE_UNSUPPORTED', message: '目标电脑版本不支持跨机新建，任务未创建。' };
      try { assertCurrent(); } catch { return beforeWriteFailure(); }
      if (creation && !creation.title?.trim() && capability.ordinaryCreateAutoTitle !== 1) {
        creation = { ...creation, title: normalizeAutoTitle(request.message) };
      }
      taskActionReceipt = issueRemoteTaskActionReceipt({
        ...target, senderSessionId: sender.sessionId, message: captured?.message ?? request.message,
        ...(creation ? { operation: creationOperation(creation) } : {}),
      }, assertCurrent);
      const wire: RemoteSessionHandoffRequest = {
        ...(creation ? { action: 'create' as const, create: creation } : {}),
        sessionId: target.sessionId,
        message: captured?.message ?? request.message,
        ...(captured?.autoReviewUserText.request?.userText != null
          ? { requestSource: captured.autoReviewUserText.request } : {}),
        sender,
        taskActionReceipt,
      };
      response = await deps.invoke(target.deviceId, DL_SESSION_HANDOFF_CHANNEL, [wire], {
        onRequestWritten: () => { requestWritten = true; },
        preSend: () => {
          if (requestWritten) continuedAfterWrite = true;
          try {
            assertCurrent();
          } catch (error) {
            preSendRejection = beforeWriteFailure();
            throw error;
          }
          try {
            assertActionSync?.();
          } catch (error) {
            preSendRejection = { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: '任务授权已失效，消息没有发出。' };
            throw error;
          }
        },
      });
      // Queued/unknown deliveries retain their receipt; completed or proven-unsent
      // attempts release it so offline retries cannot exhaust the live receipt cap.
      if (!creation && response.ok && (response.result as { ok?: boolean; wakeKind?: string } | null)?.ok === true
        && ['resumed', 'already-active'].includes((response.result as { wakeKind: string }).wakeKind)) releaseReceipt();
    } catch (error) {
      if (requestWritten || (taskActionReceipt && error instanceof DeviceLinkError && error.inFlight === true))
        return transportFailure('UNKNOWN', '');
      if (preSendRejection) {
        releaseReceipt();
        return preSendRejection;
      }
      if (creation && !taskActionReceipt) {
        const failure = error instanceof DeviceLinkError ? transportFailure(error.code, error.message) : null;
        return failure && failure.errorCode !== 'DELIVERY_UNKNOWN' ? failure :
          { ok: false, errorCode: 'REMOTE_UNAVAILABLE', message: '未能完成建档前检查，未发送建档请求。' };
      }
      // inFlight = 请求帧已发出、只是回执丢了：对端可能已执行，不能报「没有发出」。
      if (error instanceof DeviceLinkError) {
        if (error.inFlight === false) releaseReceipt();
        return finishTransportFailure(error.inFlight ? 'UNKNOWN' : error.code, error.message);
      }
      // 发送前的本机拒绝（另一实例持有连接、本机关闭了对该设备的控制等）以 [CODE] 前缀抛出。
      return finishTransportFailure('IPC_ERROR', error instanceof Error ? error.message : '');
    }
    try {
      assertCurrent();
    } catch {
      // 请求已发出、账号随后切换：回执属于上一个账号，不读取也不返回其中的任务信息。
      return transportFailure('UNKNOWN', '');
    }
    if (!response.ok) return finishTransportFailure(response.error.code, response.error.message, true);
    const result = response.result as Record<string, unknown> | null;
    if (!result || typeof result !== 'object' || Array.isArray(result))
      return transportFailure('UNKNOWN', '');
    if (result.ok === false) {
      // 其它错误（如目标电脑的内部错误）可能发生在消息已记入目标任务之后，不能说没有发出。
      if (typeof result.errorCode !== 'string' || (!TARGET_REJECTIONS.has(result.errorCode) && !(creation && CREATE_REJECTIONS.has(result.errorCode)))) {
        return transportFailure('UNKNOWN', '');
      }
      releaseReceipt();
      return {
        ok: false,
        errorCode: result.errorCode as RemoteSessionHandoffErrorCode,
        message:
          typeof result.message === 'string'
            ? result.message.slice(0, 500)
            : '目标电脑没有接受这条消息。',
      };
    }
    if (creation) {
      const parsed = remoteSessionCreatedSchema.safeParse(result);
      if (result.ok !== true || result.wakeKind !== 'created' || result.targetSessionId !== target.sessionId || !parsed.success)
        return transportFailure('UNKNOWN', '');
      return { ...parsed.data, ok: true, wakeKind: 'created',
        targetLastUserSendAt: typeof result.targetLastUserSendAt === 'string' ? result.targetLastUserSendAt : null };
    }
    if (
      result.ok !== true ||
      !AGENT_KINDS.has(String(result.agentKind)) ||
      !WAKE_KINDS.has(String(result.wakeKind))
    ) {
      return transportFailure('UNKNOWN', '');
    }
    return {
      ok: true,
      agentKind: result.agentKind as 'claude-code' | 'codex' | 'pi',
      wakeKind: result.wakeKind as 'resumed' | 'already-active' | 'queued',
      targetTitle: typeof result.targetTitle === 'string' ? result.targetTitle : null,
      targetLastUserSendAt:
        typeof result.targetLastUserSendAt === 'string' ? result.targetLastUserSendAt : null,
    };
  }
  return handoff;
}
