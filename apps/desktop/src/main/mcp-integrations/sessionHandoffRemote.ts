import { normalizeAutoTitle } from '@cindy/maker-shared/session-title';
import { creationOperation, remoteSessionCreationSchema, remoteSessionCreatedSchema, type RemoteSessionCreation, type RemoteSessionCreated } from '../../shared/remoteSessionCreation.js';
import { captureTaskActionSyncGuard } from '../maker-ipc/taskActionAuthorization.js';
import type { CapturedAgentRequest } from '../maker-ipc/forwardedRequest.js';
import type { ForwardedRequestSource } from '../../shared/forwardedRequest.js';
import {
  DeviceLinkError,
  isScopedPeer,
  DL_SESSION_HANDOFF_CHANNEL,
  type InvokeResultPayload,
} from '@cindy/device-link';
import {
  assertRemoteTaskActionReceiptCurrent,
  confirmRemoteTaskActionReceiptAdmission,
  issueRemoteTaskActionReceipt,
  releaseRemoteTaskActionReceipt,
} from '../maker-ipc/remoteTaskActionReceipt.js';
import { TASK_ACTION_LEASE_VERSION } from '../maker-ipc/taskActionLease.js';

export type ReplyAccessBlock = 'remote-control' | 'controller-revoked';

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
  sender: { sessionId: string; title?: string; replyUnavailable?: true };
  requestSource?: ForwardedRequestSource;
  taskActionReceipt?: string;
  taskActionLease?: typeof TASK_ACTION_LEASE_VERSION;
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
      replyAccess?: ReplyAccessBlock;
    }
  | { ok: false; errorCode: RemoteSessionHandoffErrorCode; message: string; replyAccess?: ReplyAccessBlock };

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
  | (RemoteSessionCreated & { ok: true; wakeKind: 'created'; targetLastUserSendAt: string | null; replyAccess?: ReplyAccessBlock })
  | Extract<RemoteSessionHandoffResult, { ok: false }>;

interface HandoffInput {
  assertSourceCurrent?(): void;
  message: string;
  sender(): Promise<RemoteSessionHandoffRequest['sender'] & { requireReverseValidation?: boolean }>;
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

export const LEGACY_TARGET_NEEDS_INBOUND_MESSAGE =
  '对方当前需要回连本机验证授权，消息没有发出。请先确认是否允许对方控制本机。';

export function createRemoteSessionHandoff(deps: {
  captureRequest?: (sessionId: string, supplement: string) => Promise<CapturedAgentRequest>;
  captureAccess(): () => void;
  inboundAccessBlock?(deviceId: string): ReplyAccessBlock | null;
  assertLeaseSourceCurrent?(sessionId: string): void;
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
    let sender: Awaited<ReturnType<HandoffInput['sender']>>;
    let creation: RemoteSessionCreation | undefined;
    let captured: CapturedAgentRequest | undefined;
    try {
      const assertAccount = deps.captureAccess();
      assertCurrent = () => {
        assertAccount();
        request.assertSourceCurrent?.();
      };
      if (request.create) {
        assertCurrent();
        const parsed = remoteSessionCreationSchema.safeParse(await request.create());
        if (!parsed.success) return { ok: false, errorCode: 'INVALID_ARGS', message: '远程任务参数无效。' };
        creation = parsed.data;
        assertCurrent();
      }
      sender = await request.sender();
      assertCurrent();
      captured = await deps.captureRequest?.(sender.sessionId, request.message);
      assertCurrent();
    } catch {
      return notSent();
    }
    let response: InvokeResultPayload;
    let replyAccess: ReplyAccessBlock | undefined;
    let mutationStarted = false;
    let lease = false;
    // 旧通道需要目标机回查。协商通过的单向租约不要求本机开放入站控制。
    const assertDispatchCurrent = () => {
      assertCurrent();
      if (lease) deps.assertLeaseSourceCurrent?.(sender.sessionId);
      else if (deps.inboundAccessBlock?.(target.deviceId))
        throw new Error('[ACCESS_REVOKED] 无法反向校验任务授权。');
    };
    let taskActionReceipt: string | undefined;
    let requestWritten = false;
    let continuedAfterWrite = false;
    let preSendRejection: RemoteSessionHandoffResult | undefined;
    const beforeWriteFailure = (): RemoteSessionHandoffResult => {
      if (!lease && deps.inboundAccessBlock?.(target.deviceId))
        return { ok: false, errorCode: 'REMOTE_DISABLED', message: '远控授权已撤回，消息没有发出。' };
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
      // 接收端在处理后仍会复核账号与链路，写出后返回撤权不能证明业务未执行。
      const revokedAfterWrite = requestWritten && responseReceived &&
        (actual === 'ACCESS_REVOKED' || actual === 'PERMISSION_DENIED');
      const uncertain = deliveryUncertain || revokedAfterWrite || (responseReceived && actual === 'BACKPRESSURE');
      const result = transportFailure(uncertain ? 'UNKNOWN' : code, message);
      if (result.errorCode !== 'DELIVERY_UNKNOWN') releaseReceipt();
      return result;
    };
    const capabilityProbeFailure = (code: string, message: string) => {
      const failure = transportFailure(code, message);
      if (failure.errorCode !== 'DELIVERY_UNKNOWN') return failure;
      return creation
        ? { ok: false as const, errorCode: 'REMOTE_UNAVAILABLE' as const, message: '无法确认目标电脑能力，未发送建档请求。' }
        : transportFailure('NOT_CONNECTED', '');
    };
    try {
      // 探测只传目标 ID。确认设备与操作能力后才签发回执或传递正文。
      const support = await deps.invoke(target.deviceId, DL_SESSION_HANDOFF_CHANNEL,
        [{ action: 'task-action-capability', sessionId: target.sessionId }], { preSend: assertCurrent });
      try { assertCurrent(); } catch { return beforeWriteFailure(); }
      if (!support.ok) return capabilityProbeFailure(support.error.code, support.error.message);
      const capability = support.result as {
        taskActionVersion?: unknown; ordinaryCreateVersion?: unknown;
        ordinaryCreateAutoTitle?: unknown; taskActionLease?: unknown;
      } | null;
      if (capability?.taskActionVersion !== 1)
        return { ok: false, errorCode: 'REMOTE_UNSUPPORTED', message: '目标电脑的版本不支持任务授权，消息没有发出。' };
      if (creation && capability.ordinaryCreateVersion !== 1)
        return { ok: false, errorCode: 'REMOTE_UNSUPPORTED', message: '目标电脑版本不支持跨机新建，任务未创建。' };
      const { requireReverseValidation, ...origin } = sender;
      const ordinary = !requireReverseValidation && !isScopedPeer(target.deviceId);
      lease = ordinary && capability.taskActionLease === TASK_ACTION_LEASE_VERSION;
      replyAccess = deps.inboundAccessBlock?.(target.deviceId) ?? undefined;
      if (!lease && replyAccess) {
        if (!ordinary)
          return { ok: false, errorCode: 'REMOTE_DISABLED', message: '当前任务需要回连本机验证授权，消息没有发出。' };
        return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: LEGACY_TARGET_NEEDS_INBOUND_MESSAGE, replyAccess };
      }
      if (creation && !creation.title?.trim() && capability.ordinaryCreateAutoTitle !== 1) {
        creation = { ...creation, title: normalizeAutoTitle(request.message) };
      }
      taskActionReceipt = issueRemoteTaskActionReceipt({
        ...target, senderSessionId: sender.sessionId, message: captured?.message ?? request.message,
        ...(creation ? { operation: creationOperation(creation) } : {}),
      }, assertDispatchCurrent, { lease });
      if (lease) {
        try {
          await assertRemoteTaskActionReceiptCurrent(taskActionReceipt);
        } catch {
          releaseReceipt();
          return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: '任务授权已失效，消息没有发出。' };
        }
      }
      const wire: RemoteSessionHandoffRequest = {
        ...(creation ? { action: 'create' as const, create: creation } : {}),
        sessionId: target.sessionId,
        message: captured?.message ?? request.message,
        ...(captured?.autoReviewUserText.request?.userText != null
          ? { requestSource: captured.autoReviewUserText.request } : {}),
        sender: replyAccess ? { ...origin, replyUnavailable: true } : origin,
        taskActionReceipt,
        ...(lease ? { taskActionLease: TASK_ACTION_LEASE_VERSION } : {}),
      };
      mutationStarted = true;
      response = await deps.invoke(target.deviceId, DL_SESSION_HANDOFF_CHANNEL, [wire], {
        onRequestWritten: () => { requestWritten = true; },
        preSend: () => {
          if (requestWritten) continuedAfterWrite = true;
          try {
            assertDispatchCurrent();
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
    } catch (error) {
      if (mutationStarted && (requestWritten || (error instanceof DeviceLinkError && error.inFlight === true)))
        return transportFailure('UNKNOWN', '');
      if (preSendRejection) {
        releaseReceipt();
        return preSendRejection;
      }
      if (!mutationStarted) {
        releaseReceipt();
        return error instanceof DeviceLinkError ? capabilityProbeFailure(error.code, error.message)
          : capabilityProbeFailure('IPC_ERROR', error instanceof Error ? error.message : '');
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
      assertDispatchCurrent();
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
      if (taskActionReceipt) confirmRemoteTaskActionReceiptAdmission(taskActionReceipt);
      return { ...parsed.data, ok: true, wakeKind: 'created', ...(replyAccess ? { replyAccess } : {}),
        targetLastUserSendAt: typeof result.targetLastUserSendAt === 'string' ? result.targetLastUserSendAt : null };
    }
    if (
      result.ok !== true ||
      !AGENT_KINDS.has(String(result.agentKind)) ||
      !WAKE_KINDS.has(String(result.wakeKind))
    ) {
      return transportFailure('UNKNOWN', '');
    }
    if (result.wakeKind === 'resumed' || result.wakeKind === 'already-active') releaseReceipt();
    else if (taskActionReceipt) confirmRemoteTaskActionReceiptAdmission(taskActionReceipt);
    return {
      ok: true,
      ...(replyAccess ? { replyAccess } : {}),
      agentKind: result.agentKind as 'claude-code' | 'codex' | 'pi',
      wakeKind: result.wakeKind as 'resumed' | 'already-active' | 'queued',
      targetTitle: typeof result.targetTitle === 'string' ? result.targetTitle : null,
      targetLastUserSendAt:
        typeof result.targetLastUserSendAt === 'string' ? result.targetLastUserSendAt : null,
    };
  }
  return handoff;
}
