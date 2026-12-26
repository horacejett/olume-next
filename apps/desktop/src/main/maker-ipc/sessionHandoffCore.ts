import { z } from 'zod';
import { normalizeAutoTitle } from '@cindy/maker-shared/session-title';
import { remoteSessionCreationSchema, creationOperation, type RemoteSessionCreated } from '../../shared/remoteSessionCreation.js';
import type { createRemoteSessionOpener } from './remoteSessionCreation.js';
import type { IpcHandlerRegistry } from './ipcHandlerRegistry.js';
import { PluginFollowUpLookupError } from './pluginFollowUpLookupError.js';
import { matchesForwardedRequest, readForwardedRequestSource, type AgentRequestReceipt } from '../../shared/forwardedRequest.js';
import { DL_SESSION_HANDOFF_CHANNEL } from '@cindy/device-link';
import { sanitizeSourceMessageClientId, sanitizeSourceName } from '@cindy/maker-shared/message-source';
import type { AgentInputQueuedMessage } from '../../shared/agentInputQueue.js';
import { getDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { hasRemoteBotSessionLookup } from '../device-link/remoteBotSessionBoundary.js';
import { requireObject, throwIpcError } from '../utils/ipcValidate.js';
import type { TaskActionDeliveryGuard } from './taskActionAuthorization.js';
import { RemoteTaskActionSourceControlDisabled, validateRemoteTaskActionReceipt } from './remoteTaskActionReceipt.js';
import { readTaskActionLeaseIds, TASK_ACTION_LEASE_ACTION, TASK_ACTION_LEASE_VERSION, TaskActionLeaseBook } from './taskActionLease.js';

/**
 * `maker:session:handoff` 的被控端业务体：同账号另一台电脑上的任务，把一条消息发给
 * 本机的既有任务或新建普通任务。投递复用本机 send_to_session 的同一条通路（恢复、繁忙排队、落库）。
 *
 * - 新建必须绑定独立的建档参数和目标 UUID，不向第三台电脑转发。
 * - 来源只用于归属展示，不是权限判据：发送方任务 id 加上**服务端认证的控制端设备 id**
 *   前缀（`deviceId::sessionId`，接收方可原样用它回信）；标题来自对端，按不可信文本清洗。
 * - 恢复不在运行的目标任务时按它落库的权限档启动，另一台电脑的来信不提权。
 */
const MAX_MESSAGE_CHARS = 200_000;

export interface SessionHandoffSendParams {
  autoReviewUserText: AgentRequestReceipt;
  clientId?: string;
  forceQueue?: boolean;
  taskActionDeliveryGuard?: TaskActionDeliveryGuard;
  assertDispatchCurrent?: () => void;
  targetSessionId: string;
  message: string;
  origin: NonNullable<AgentInputQueuedMessage['origin']>;
  resumeWithStoredPermissionMode: true;
}

export type SessionHandoffSendResult =
  | {
      ok: true;
      agentKind: string;
      wakeKind: 'resumed' | 'already-active' | 'created' | 'queued';
      targetTitle: string | null;
      targetLastUserSendAt: string | null;
    }
  | { ok: false; errorCode: string; message: string };

function boundedString(value: unknown, name: string, max: number): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) {
    throwIpcError('INVALID_PARAMS', `Invalid ${name}`);
  }
  return value;
}

function initialTaskActionReceiptRejection(error?: unknown) {
  const message = error instanceof RemoteTaskActionSourceControlDisabled
    ? '发起操作的电脑已关闭远程控制。请在目标任务中继续操作。'
    : 'Task action authorization expired; no message was sent.';
  return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message } as const;
}

/** 从主进程分发器捕获当前账号和连接代次，排队后仍使用原来的访问检查。 */
export function captureSessionHandoffAccess(deviceId: string): () => void {
  const context = getDeviceLinkInvokeContext();
  if (!context?.assertTaskActionAccess || context.channel !== DL_SESSION_HANDOFF_CHANNEL ||
      context.controllerDeviceId !== deviceId || context.sharedTask) {
    throwIpcError('PERMISSION_DENIED', 'An authorized device link is required');
  }
  context.assertTaskActionAccess();
  return context.assertTaskActionAccess;
}

function leaseDeliveryGuard(
  leases: TaskActionLeaseBook,
  controllerDeviceId: string,
  receiptId: string,
  assertAccess: (() => void) | undefined,
  canDeliver?: () => Promise<boolean>,
): TaskActionDeliveryGuard & { onSettled: () => Promise<void> } {
  const guard = async () => {
    assertAccess?.();
    await leases.assertCurrent(controllerDeviceId, receiptId);
    assertAccess?.();
    // 等待续租时目标可能转为共享任务；查询目标时也可能收到撤权。
    if (canDeliver) {
      const eligible = await canDeliver().catch(() => false);
      assertAccess?.();
      if (eligible !== true) throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
      await leases.assertCurrent(controllerDeviceId, receiptId);
      assertAccess?.();
    }
  };
  return Object.assign(guard, {
    beforeEnqueue: guard,
    onSettled: async () => { leases.settle(controllerDeviceId, receiptId); },
  });
}

export function createSessionHandoffHandler(deps: {
  create?: ReturnType<typeof createRemoteSessionOpener>;
  send(params: SessionHandoffSendParams): Promise<SessionHandoffSendResult>;
  sendTaskReturn?(params: SessionHandoffSendParams, assertAccess: () => void): Promise<SessionHandoffSendResult>;
  captureAccess?(controllerDeviceId: string): () => void;
  canLeaseTarget?(targetSessionId: string, allowCreate: boolean): Promise<boolean>;
  validate?(
    controllerDeviceId: string,
    input: { receiptId: string; sessionId: string; targetSessionId: string; message: string; operation?: string; release?: boolean },
    assertAccess?: () => void,
    explainSourceControlDisabled?: boolean,
  ): Promise<boolean>;
}, claimed = new Map<string, number>(), leases = new TaskActionLeaseBook()) {
  // 在首个异步操作前认领，保留时间长于发送端回执的有效期，避免传输重放导致重复入队。
  return async (controllerDeviceId: string, value: unknown): Promise<SessionHandoffSendResult> => {
    const request = requireObject(value, 'request');
    const targetSessionId = boundedString(request.sessionId, 'sessionId', 512);
    if (request.action !== undefined && request.action !== 'create')
      throwIpcError('INVALID_PARAMS', 'Unknown handoff action');
    const parsed = request.action === 'create' ? remoteSessionCreationSchema.safeParse(request.create) : undefined;
    if (parsed && (!parsed.success || !deps.create || !z.uuid().safeParse(targetSessionId).success))
      return { ok: false, errorCode: 'INVALID_ARGS', message: '新建任务需要有效参数和新的 UUID。' };
    if (!parsed && request.create !== undefined) throwIpcError('INVALID_PARAMS', 'Missing create action');
    const creation = parsed?.data;
    const operation = creation ? { operation: creationOperation(creation) } : {};
    // 目标必须是本机任务；带设备前缀的 id 属于别的电脑，不代为转发。
    if (targetSessionId.includes('::'))
      throwIpcError('INVALID_PARAMS', 'Handoff cannot forward to another device');
    const body = boundedString(request.message, 'message', MAX_MESSAGE_CHARS);
    // 仅同账号主机可携带来源回执，旧端仍需校验原始转发正文。
    const requestSource = readForwardedRequestSource(request.requestSource);
    if (request.requestSource !== undefined && (!requestSource || !matchesForwardedRequest(requestSource, body)))
      throwIpcError('INVALID_PARAMS', 'Request source does not match the forwarded body');
    const message = body;
    const sender = requireObject(request.sender, 'sender');
    // 任务 id 是不透明字符串（IM 任务的 id 可以很长）；只拒绝会伪造设备前缀或说明结构的写法。
    const senderSessionId = boundedString(sender.sessionId, 'sender.sessionId', 512);
    if (senderSessionId.includes('::') || /[\s()「」]/.test(senderSessionId)) {
      throwIpcError('INVALID_PARAMS', 'Invalid sender.sessionId');
    }
    const senderSessionTitle = sanitizeSourceName(sender.title);
    const senderMessageClientId = sanitizeSourceMessageClientId(sender.messageClientId);
    const leaseMode = request.taskActionLease === TASK_ACTION_LEASE_VERSION;
    if (request.taskActionLease !== undefined && (!leaseMode || !deps.captureAccess ||
        sender.kind === 'plugin' || sender.groupId !== undefined || sender.sessionRole === 'group' ||
        sender.groupReplyUnavailable === true || (request.silent !== undefined && request.silent !== false) ||
        (request.delivery !== undefined && request.delivery !== 'queue'))) {
      return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: '当前电脑仅支持普通会话的单向交接。' };
    }
    if (typeof request.taskActionReceipt !== 'string' || (!leaseMode && !deps.validate)) {
      return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: 'Task action authorization is required; update the sending computer.' };
    }
    const receiptId = boundedString(request.taskActionReceipt, 'taskActionReceipt', 128);
    const assertAccess = deps.captureAccess?.(controllerDeviceId);
    for (const [key, expires] of claimed) if (expires <= Date.now()) claimed.delete(key);
    const claimKey = JSON.stringify([controllerDeviceId, receiptId]);
    const claimUntil = Date.now() + 2 * 60 * 60_000;
    const releaseLocalClaim = () => {
      if (claimed.get(claimKey) === claimUntil) claimed.delete(claimKey);
    };
    let opened: ReturnType<TaskActionLeaseBook['open']> = 'opened';
    if (claimed.has(claimKey)) opened = 'duplicate';
    else if (claimed.size >= 1024) opened = 'full';
    else if (leaseMode) opened = leases.open(controllerDeviceId, receiptId, releaseLocalClaim);
    if (opened === 'revoked') return initialTaskActionReceiptRejection();
    if (opened === 'duplicate')
      return { ok: false, errorCode: 'DELIVERY_UNKNOWN', message: 'Task action already claimed; inspect the target before retrying.' };
    if (opened === 'full')
      return { ok: false, errorCode: creation ? 'DELIVERY_UNKNOWN' : 'UNSUPPORTED_CAPABILITY', message: 'Pending task action limit reached; inspect the target before retrying.' };
    claimed.set(claimKey, claimUntil);
    let created: RemoteSessionCreated | undefined;
    const canLeaseTarget = deps.canLeaseTarget;
    // 新建由建档器按 UUID 和目标唯一性校验；自落库起按已有任务复核。
    const canDeliver = canLeaseTarget && (async () => {
      if (creation && !created) return true;
      return canLeaseTarget(targetSessionId, false);
    });
    const receipt = { receiptId, sessionId: senderSessionId, targetSessionId, message: body, ...operation };
    const taskActionDeliveryGuard = leaseMode
      ? leaseDeliveryGuard(leases, controllerDeviceId, receiptId, assertAccess, canDeliver)
      : Object.assign(async (explainSourceControlDisabled = false) => {
          assertAccess?.();
          if (!await deps.validate!(controllerDeviceId, receipt, assertAccess, explainSourceControlDisabled))
            throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
          assertAccess?.();
        }, {
          onSettled: async () => {
            assertAccess?.();
            const released = await deps.validate!(controllerDeviceId, { ...receipt, release: true }, assertAccess);
            assertAccess?.();
            if (released) releaseLocalClaim();
          },
        });
    try { await taskActionDeliveryGuard(true); } catch (error) {
      if (leaseMode) leases.settle(controllerDeviceId, receiptId);
      return initialTaskActionReceiptRejection(error);
    }
    if (creation) {
      const initial = !creation.title?.trim() ? { ...creation, title: normalizeAutoTitle(body) } : creation;
      const opened = await deps.create!(targetSessionId, initial, taskActionDeliveryGuard);
      if (!opened.ok) {
        if (opened.errorCode !== 'DELIVERY_UNKNOWN') await taskActionDeliveryGuard.onSettled().catch(() => undefined);
        return opened;
      }
      created = opened;
      // 建档与首条消息是两个独立的写入边界。
      try { await taskActionDeliveryGuard(); } catch {
        await taskActionDeliveryGuard.onSettled().catch(() => undefined);
        return { ok: false, errorCode: 'CREATED_NOT_DELIVERED', message: '任务已创建，投递首条消息前授权失效。' };
      }
    }
    const sendParams: SessionHandoffSendParams = {
      autoReviewUserText: { kind: 'agent-request', request: requestSource ?? { userText: null } },
      clientId: `remote-task-action:${receiptId}`,
      forceQueue: true,
      taskActionDeliveryGuard,
      ...(assertAccess ? { assertDispatchCurrent: assertAccess } : {}),
      targetSessionId,
      message,
      origin: {
        kind: 'session',
        senderSessionId: `${controllerDeviceId}::${senderSessionId}`,
        displayText: message,
        ...(senderSessionTitle ? { senderSessionTitle } : {}),
        ...(senderMessageClientId ? { senderMessageClientId } : {}),
        ...(sender.replyUnavailable === true ? { replyUnavailable: true } : {}),
      },
      resumeWithStoredPermissionMode: true,
    };
    let result: SessionHandoffSendResult;
    if (!creation && deps.sendTaskReturn) {
      try {
        result = await deps.sendTaskReturn(sendParams, () => assertAccess?.());
      } catch (error) {
        if (!(error instanceof PluginFollowUpLookupError)) throw error;
        if (leaseMode) {
          leases.settle(controllerDeviceId, receiptId);
          return { ok: false, errorCode: 'DELIVERY_UNKNOWN', message: '无法核对交接记录，请先查看目标任务。' };
        }
        releaseLocalClaim();
        return { ok: false, errorCode: 'DELIVERY_UNKNOWN', message: 'Could not check the existing delivery. The same receipt can be checked again.' };
      }
    } else {
      result = await deps.send(sendParams);
    }
    if (!result.ok) {
      if (result.errorCode !== 'DELIVERY_UNKNOWN') await taskActionDeliveryGuard.onSettled().catch(() => undefined);
      if (created && result.errorCode !== 'DELIVERY_UNKNOWN')
        return { ok: false, errorCode: 'CREATED_NOT_DELIVERED', message: `任务已创建，请先查看队列和历史记录。${result.message}` };
      return { ok: false, errorCode: result.errorCode, message: result.message };
    }
    return {
      ...created,
      ok: true,
      agentKind: result.agentKind,
      wakeKind: created ? 'created' : result.wakeKind,
      targetTitle: result.targetTitle ?? created?.targetTitle ?? null,
      targetLastUserSendAt: result.targetLastUserSendAt,
    };
  };
}

/**
 * 不经 preload 暴露。只有已认证的同账号 device-link 隧道能派发；共享任务对端不可用。
 * 隐藏伙伴任务的可见性检查由 dispatch 在可见性查询就绪后执行，未就绪时这里直接拒绝。
 */
export function registerSessionHandoffHandlers(
  registry: IpcHandlerRegistry,
  deps: Parameters<typeof createSessionHandoffHandler>[0],
): () => void {
  function createReceiver() {
    const claimed = new Map<string, number>();
    const leases = new TaskActionLeaseBook();
    return { claimed, leases, handle: createSessionHandoffHandler(deps, claimed, leases) };
  }

  let receiver = createReceiver();
  registry.handle(DL_SESSION_HANDOFF_CHANNEL, async (_event, value: unknown) => {
    const context = getDeviceLinkInvokeContext();
    if (!context || context.sharedTask || context.channel !== DL_SESSION_HANDOFF_CHANNEL) {
      throwIpcError('PERMISSION_DENIED', 'An authorized device link is required');
    }
    if (!hasRemoteBotSessionLookup())
      throwIpcError('PRECONDITION_FAILED', 'Task visibility is not ready');
    const request = requireObject(value, 'request');
    if (request.action === 'task-action-capability') {
      const assertAccess = deps.captureAccess?.(context.controllerDeviceId);
      let lease = Boolean(assertAccess);
      if (assertAccess && deps.canLeaseTarget) {
        // 探测不携带建档参数。只为新 UUID 允许尚未落库的目标，已有会话签收时会再次检查。
        lease = false;
        if (request.sessionId !== undefined) {
          const id = boundedString(request.sessionId, 'sessionId', 512);
          const eligible = await deps.canLeaseTarget(id, z.uuid().safeParse(id).success).catch(() => false);
          assertAccess();
          lease = eligible === true;
        }
      }
      return {
        taskActionVersion: 1,
        ...(lease ? { taskActionLease: TASK_ACTION_LEASE_VERSION } : {}),
        ...(deps.create && deps.validate ? { ordinaryCreateVersion: 1 } : {}),
      };
    }
    if (request.action === TASK_ACTION_LEASE_ACTION) {
      if (!deps.captureAccess) throwIpcError('UNSUPPORTED_CAPABILITY', 'Task action leases are unavailable');
      const renew = readTaskActionLeaseIds(request.renew);
      const revoke = readTaskActionLeaseIds(request.revoke);
      if (!renew || !revoke) throwIpcError('INVALID_PARAMS', 'Invalid task action lease ids');
      const assertAccess = deps.captureAccess(context.controllerDeviceId);
      const result = receiver.leases.renew(context.controllerDeviceId, { renew, revoke });
      assertAccess();
      return result;
    }
    if (request.action === 'validate-task-action') {
      const assertAccess = deps.captureAccess?.(context.controllerDeviceId);
      const valid = await validateRemoteTaskActionReceipt(context.controllerDeviceId, {
        receiptId: boundedString(request.receiptId, 'receiptId', 128),
        sessionId: boundedString(request.sessionId, 'sessionId', 512),
        targetSessionId: boundedString(request.targetSessionId, 'targetSessionId', 512),
        message: boundedString(request.message, 'message', MAX_MESSAGE_CHARS),
        ...(request.operation !== undefined ? { operation: boundedString(request.operation, 'operation', 65536) } : {}),
        release: request.release === true,
      });
      assertAccess?.();
      return { valid, ...(valid && request.operation !== undefined ? { operationValidated: true } : {}), ...(request.release === true ? { released: valid } : {}) };
    }
    return receiver.handle(context.controllerDeviceId, value);
  });
  return () => {
    // 先唤醒等待者，再更换整套状态。旧队列的迟到结算只会触及上一代租约簿。
    receiver.leases.clear();
    receiver.claimed.clear();
    receiver = createReceiver();
  };
}
