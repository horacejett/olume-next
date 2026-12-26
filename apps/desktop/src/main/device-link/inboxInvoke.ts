// 改编自 Cindy v0.1.206 的任务控制链路（Apache-2.0，Copyright 2026 XD Inc.）。
import { isScopedPeer, type InvokeResultPayload } from '@cindy/device-link';
import type { CompleteSessionsResult } from '@cindy/mcps';
import { isSessionDeviceId } from '../../shared/deepLinkSchemes.js';
import { getActiveAppSession } from '../appSessionState.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import { assertRemoteInboxCompletionCurrent } from '../localDb/completeSessionsCore.js';
import { queryVisibleOpenSessionTarget } from '../localDb/taskInboxViewCore.js';
import { isSessionSharedTaskActive } from './sharedTaskDispatch.js';

export function isInboxInvoke(channel?: string, args?: unknown[]): boolean {
  const intent = args?.[1];
  if (!intent || typeof intent !== 'object') return false;
  return (channel === 'local-db:sessions:get' && 'openInbox' in intent) ||
    (channel === 'local-db:sessions:patch-meta' && 'completeInbox' in intent);
}

interface ReceiptAccess {
  assertCurrent(): void;
  verify(): Promise<void>;
}

// 与 BOT 原图相同，缓存只持有回执本身。复验必须仍使用首次受理的授权，不能用重连后的授权代替。
const receipts = new WeakMap<object, ReceiptAccess>();

function deny(): never {
  throw new Error('[NOT_FOUND] Session does not exist');
}

export function inboxReceiptAccess(result: unknown): ReceiptAccess {
  if (!result || typeof result !== 'object') deny();
  return receipts.get(result) ?? deny();
}

export function expiredInboxReceipt(channel: string | undefined): InvokeResultPayload {
  const message = channel === 'local-db:sessions:patch-meta'
    ? '[REMOTE_RESULT_UNKNOWN] Inbox receipt expired' : '[NOT_FOUND] Session does not exist';
  return { ok: false, error: { code: 'IPC_ERROR', message } };
}

// 已进入可靠传输队列的帧仍可能因背压延迟。沿用 v206 的发送守卫，失效后只能发无内容的错误回执。
export function inboxSendGuard(channel: string | undefined, result: unknown) {
  return receiptSendGuard(() => inboxReceiptAccess(result).assertCurrent(), expiredInboxReceipt(channel));
}

export function receiptSendGuard(assertCurrent: (() => void) | undefined, revokedPayload: InvokeResultPayload) {
  let valid = true;
  return {
    isAuthorized: () => {
      if (!valid || !assertCurrent) return false;
      try {
        assertCurrent();
        return true;
      } catch {
        valid = false;
        return false;
      }
    },
    revokedPayload,
  };
}

export function admitInboxInvoke(
  src: string,
  channel: string,
  args: unknown[],
  assertLinkedAccess: (() => void) | undefined,
  selfDeviceId: () => string | null,
) {
  const deviceId = selfDeviceId();
  const snapshot = getCurrentDbClientSnapshot();
  const [id, intent] = args;
  const open = channel === 'local-db:sessions:get';
  if (!isSessionDeviceId(src) || isScopedPeer(src) || !isSessionDeviceId(deviceId) || deviceId === src ||
      !assertLinkedAccess || !snapshot?.userId) deny();
  if (args.length !== 2 || typeof id !== 'string' || !id || id.trim() !== id || id.includes('::') ||
      (open && (!intent || typeof intent !== 'object' || !('openInbox' in intent) ||
        intent.openInbox !== true || Object.keys(intent).length !== 1))) {
    throw new Error('[INVALID_PARAMS] Invalid inbox request');
  }
  const assertCurrent = () => {
    assertLinkedAccess();
    if (selfDeviceId() !== deviceId || snapshot !== getCurrentDbClientSnapshot() ||
        snapshot.userId !== getActiveAppSession().dataOwnerId || isSessionSharedTaskActive(id)) deny();
  };
  assertCurrent();
  return {
    assertCurrent,
    async project(value: unknown) {
      assertCurrent();
      const db = snapshot.client.drizzle;
      const result = value as CompleteSessionsResult;
      const row = value as Record<string, unknown> | null;
      if (open && (!row || row.id !== id || (row.status !== 'active' && row.status !== 'archived'))) deny();
      if (!open && (!result || !Array.isArray(result.changed) ||
          (result.ok ? result.changed.length !== 1 : result.failedSessionId !== id || result.changed.length !== 0))) deny();
      const verify = async () => {
        assertCurrent();
        if (open) {
          const target = await queryVisibleOpenSessionTarget(db, id);
          if (!row || !target || target.id !== id || target.agentKind === 'acp' ||
              target.source !== row.source || target.status !== row.status || target.title !== row.title) deny();
        } else if (result.ok) {
          await assertRemoteInboxCompletionCurrent(db, id, result.changed[0]);
        }
        assertCurrent();
      };
      // 只回复导航所需的摘要，来源取实际连接。完成回执保留上游的逐项状态。
      const receipt = open
        ? { deviceId, id, title: row?.title, source: row?.source, status: row?.status }
        : { ...result, deviceId };
      await verify();
      receipts.set(receipt, { assertCurrent, verify });
      return receipt;
    },
  };
}
