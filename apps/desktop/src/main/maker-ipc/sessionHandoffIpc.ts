import { z } from 'zod';
import { normalizeAutoTitle } from '@cindy/maker-shared/session-title';
import { remoteSessionCreationSchema, creationOperation, type RemoteSessionCreated } from '../../shared/remoteSessionCreation.js';
import type { createRemoteSessionOpener } from './remoteSessionCreation.js';
import { ipcMain } from 'electron';
import { PluginFollowUpLookupError } from './pluginFollowUpLookupError.js';
import { matchesForwardedRequest, readForwardedRequestSource, type AgentRequestReceipt } from '../../shared/forwardedRequest.js';
import { DL_SESSION_HANDOFF_CHANNEL } from '@cindy/device-link';
import { sanitizeSourceName } from '@cindy/maker-shared/message-source';
import type { AgentInputQueuedMessage } from '../../shared/agentInputQueue.js';
import { getDeviceLinkInvokeContext } from '../device-link/invoke-context.js';
import { hasRemoteBotSessionLookup } from '../device-link/remoteBotSessionBoundary.js';
import { requireObject, throwIpcError } from '../utils/ipcValidate.js';
import type { TaskActionDeliveryGuard } from './taskActionAuthorization.js';
import { validateRemoteTaskActionReceipt } from './remoteTaskActionReceipt.js';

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
  return value as string;
}

export function createSessionHandoffHandler(deps: {
  create?: ReturnType<typeof createRemoteSessionOpener>;
  send(params: SessionHandoffSendParams): Promise<SessionHandoffSendResult>;
  sendTaskReturn?(params: SessionHandoffSendParams, assertAccess: () => void): Promise<SessionHandoffSendResult>;
  captureAccess?(controllerDeviceId: string): () => void;
  validate?(controllerDeviceId: string, input: { receiptId: string; sessionId: string; targetSessionId: string; message: string; operation?: string; release?: boolean }): Promise<boolean>;
}) {
  // Claim before the first await. The sender receipt expires after one hour; retain
  // claims longer so transport replay cannot enqueue a second copy in that lifetime.
  const claimed = new Map<string, number>();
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
    // Same-account host transport, never an Agent tool argument. Old peers have no receipt.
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
    if (typeof request.taskActionReceipt !== 'string' || !deps.validate) {
      return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: 'Task action authorization is required; update the sending computer.' };
    }
    const receiptId = boundedString(request.taskActionReceipt, 'taskActionReceipt', 128);
    for (const [key, expires] of claimed) if (expires <= Date.now()) claimed.delete(key);
    const claimKey = JSON.stringify([controllerDeviceId, receiptId]);
    if (claimed.has(claimKey))
      return { ok: false, errorCode: 'DELIVERY_UNKNOWN', message: 'Task action already claimed; inspect the target before retrying.' };
    if (claimed.size >= 1024)
      return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: 'Pending task action limit reached; inspect the target before retrying.' };
    const assertAccess = deps.captureAccess?.(controllerDeviceId);
    const claimUntil = Date.now() + 2 * 60 * 60_000;
    const releaseLocalClaim = () => {
      if (claimed.get(claimKey) === claimUntil) claimed.delete(claimKey);
    };
    claimed.set(claimKey, claimUntil);
    const taskActionDeliveryGuard: TaskActionDeliveryGuard = async () => {
      assertAccess?.();
      if (!await deps.validate!(controllerDeviceId, { receiptId, sessionId: senderSessionId, targetSessionId, message: body, ...operation }))
        throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
      assertAccess?.();
    };
    taskActionDeliveryGuard.onSettled = async () => {
      assertAccess?.();
      // Once the sender forgets the receipt, a replay fails validation even after
      // removing our claim. Failed release keeps the original expiry as fallback.
      if (await deps.validate!(controllerDeviceId, { receiptId, sessionId: senderSessionId,
        targetSessionId, message: body, ...operation, release: true })) releaseLocalClaim();
    };
    try { await taskActionDeliveryGuard(); } catch {
      return { ok: false, errorCode: 'UNSUPPORTED_CAPABILITY', message: 'Task action authorization expired; no message was sent.' };
    }
    let created: RemoteSessionCreated | undefined;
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
      },
      resumeWithStoredPermissionMode: true,
    };
    let result: SessionHandoffSendResult;
    if (!creation && deps.sendTaskReturn) {
      try {
        result = await deps.sendTaskReturn(sendParams, () => assertAccess?.());
      } catch (error) {
        if (!(error instanceof PluginFollowUpLookupError)) throw error;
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
export function registerSessionHandoffIpc(
  deps: Parameters<typeof createSessionHandoffHandler>[0],
): void {
  const handle = createSessionHandoffHandler(deps);
  ipcMain.handle(DL_SESSION_HANDOFF_CHANNEL, async (_event, value: unknown) => {
    const context = getDeviceLinkInvokeContext();
    if (!context || context.sharedTask || context.channel !== DL_SESSION_HANDOFF_CHANNEL) {
      throwIpcError('PERMISSION_DENIED', 'An authorized device link is required');
    }
    if (!hasRemoteBotSessionLookup())
      throwIpcError('PRECONDITION_FAILED', 'Task visibility is not ready');
    const request = requireObject(value, 'request');
    if (request.action === 'task-action-capability') return {
      taskActionVersion: 1,
      ...(deps.create && deps.validate ? { ordinaryCreateVersion: 1 } : {}),
    };
    if (request.action === 'validate-task-action') {
      const valid = await validateRemoteTaskActionReceipt(context!.controllerDeviceId, {
        receiptId: boundedString(request.receiptId, 'receiptId', 128),
        sessionId: boundedString(request.sessionId, 'sessionId', 512),
        targetSessionId: boundedString(request.targetSessionId, 'targetSessionId', 512),
        message: boundedString(request.message, 'message', MAX_MESSAGE_CHARS),
        ...(request.operation !== undefined ? { operation: boundedString(request.operation, 'operation', 65536) } : {}),
        release: request.release === true,
      });
      return { valid, ...(valid && request.operation !== undefined ? { operationValidated: true } : {}), ...(request.release === true ? { released: valid } : {}) };
    }
    return handle(context!.controllerDeviceId, value);
  });
}
