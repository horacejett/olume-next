import { randomUUID } from 'node:crypto';
import { DeviceLinkError, type InvokeResultPayload } from '@cindy/device-link';
import { captureTaskActionDeliveryGuard } from './taskActionAuthorization.js';
import { TASK_ACTION_LEASE_ACTION, TASK_ACTION_LEASE_MAX_IDS, TASK_ACTION_LEASE_RENEW_INTERVAL_MS } from './taskActionLease.js';

export class RemoteTaskActionSourceControlDisabled extends Error {}

export async function verifyTaskActionReceiptRemotely(
  invoke: () => Promise<InvokeResultPayload>,
  release: boolean | undefined,
  explainSourceControlDisabled = false,
  operation?: string,
): Promise<boolean> {
  let response: InvokeResultPayload;
  try {
    response = await invoke();
  } catch (error) {
    if (explainSourceControlDisabled && error instanceof DeviceLinkError && error.code === 'REMOTE_DISABLED') {
      throw new RemoteTaskActionSourceControlDisabled();
    }
    throw error;
  }
  if (!response.ok) {
    if (explainSourceControlDisabled && response.error.code === 'REMOTE_DISABLED') {
      throw new RemoteTaskActionSourceControlDisabled();
    }
    return false;
  }
  // 旧版建档还需确认操作参数已核对，不能只凭正文回执放行。
  const result = response.result as { valid?: unknown; operationValidated?: unknown; released?: unknown } | null;
  return result?.valid === true && (!operation || result.operationValidated === true) && (!release || result.released === true);
}

interface Receipt {
  deviceId: string;
  sessionId: string;
  senderSessionId: string;
  message: string;
  operation?: string;
  expiresAt: number;
  assertCurrent(): Promise<void>;
  lease?: { admitted: boolean; revoked: boolean };
}

export type TaskActionLeaseTransport = (deviceId: string, request: Record<string, unknown>) => Promise<InvokeResultPayload>;

// 回执只在进程内存活。恢复排队消息时不能同时恢复授权。
const receipts = new Map<string, Receipt>();
const RECEIPT_LIFETIME_MS = 60 * 60_000;
const LEASE_LOCAL_CHECK_MS = 3_000;

let leaseTransport: TaskActionLeaseTransport | null = null;
let leaseTimer: ReturnType<typeof setTimeout> | null = null;
let leaseTickRunning = false;
const lastLeaseSentAt = new Map<string, number>();
let leaseRequests = new Set<string>();
let urgentRevocations = new Set<string>();
let ownerGeneration = 0;

/** 在新账号可见前同步清空。旧请求的 finally 只能移除它自己的发送标记。 */
export function clearRemoteTaskActionReceipts(): void {
  ownerGeneration++;
  receipts.clear();
  lastLeaseSentAt.clear();
  leaseRequests = new Set();
  urgentRevocations = new Set();
  if (leaseTimer) clearTimeout(leaseTimer);
  leaseTimer = null;
  leaseTickRunning = false;
}

export function setTaskActionLeaseTransport(transport: TaskActionLeaseTransport | null): void {
  leaseTransport = transport;
  if (transport) scheduleLeaseTick();
  else if (leaseTimer) {
    clearTimeout(leaseTimer);
    leaseTimer = null;
  }
}

export function issueRemoteTaskActionReceipt(
  input: { deviceId: string; sessionId: string; senderSessionId: string; message: string; operation?: string },
  assertAccount: () => void,
  options: { lease?: boolean } = {},
): string {
  for (const [id, receipt] of receipts) if (receipt.expiresAt <= Date.now()) receipts.delete(id);
  if (receipts.size >= TASK_ACTION_LEASE_MAX_IDS) throw new Error('Too many pending remote task actions');
  const guard = captureTaskActionDeliveryGuard();
  const id = randomUUID();
  receipts.set(id, {
    ...input,
    expiresAt: Date.now() + RECEIPT_LIFETIME_MS,
    assertCurrent: async () => {
      assertAccount();
      await guard?.();
      assertAccount();
    },
    ...(options.lease ? { lease: { admitted: false, revoked: false } } : {}),
  });
  if (options.lease) scheduleLeaseTick();
  return id;
}

export async function assertRemoteTaskActionReceiptCurrent(id: string): Promise<void> {
  const receipt = receipts.get(id);
  if (!receipt || receipt.lease?.revoked || receipt.expiresAt <= Date.now()) throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
  await receipt.assertCurrent();
  if (receipts.get(id) !== receipt || receipt.lease?.revoked || receipt.expiresAt <= Date.now())
    throw new Error('TASK_ACTION_AUTHORIZATION_EXPIRED');
}

export function confirmRemoteTaskActionReceiptAdmission(id: string): void {
  const lease = receipts.get(id)?.lease;
  if (lease) lease.admitted = true;
}

export async function validateRemoteTaskActionReceipt(
  deviceId: string,
  input: {
    receiptId: string;
    sessionId: string;
    targetSessionId: string;
    message: string;
    release?: boolean;
    operation?: string;
  },
): Promise<boolean> {
  const receipt = receipts.get(input.receiptId);
  if (
    !receipt ||
    receipt.lease ||
    receipt.expiresAt <= Date.now() ||
    receipt.deviceId !== deviceId ||
    receipt.senderSessionId !== input.sessionId ||
    receipt.sessionId !== input.targetSessionId ||
    receipt.message !== input.message ||
    receipt.operation !== input.operation
  )
    return false;
  try {
    await receipt.assertCurrent();
  } catch {
    receipts.delete(input.receiptId);
    return false;
  }
  if (receipts.get(input.receiptId) !== receipt || receipt.expiresAt <= Date.now()) return false;
  if (input.release) receipts.delete(input.receiptId);
  return true;
}

export function releaseRemoteTaskActionReceipt(id: string): void {
  receipts.delete(id);
}

function hasLeaseReceipts(): boolean {
  for (const receipt of receipts.values()) if (receipt.lease) return true;
  return false;
}

function scheduleLeaseTick(): void {
  if (leaseTimer || leaseTickRunning || !leaseTransport || !hasLeaseReceipts()) return;
  leaseTimer = setTimeout(() => {
    leaseTimer = null;
    void runLeaseTick();
  }, LEASE_LOCAL_CHECK_MS);
  (leaseTimer as { unref?: () => void }).unref?.();
}

async function runLeaseTick(): Promise<void> {
  const generation = ownerGeneration;
  leaseTickRunning = true;
  try {
    await renewTaskActionLeases();
  } finally {
    if (generation === ownerGeneration) {
      leaseTickRunning = false;
      scheduleLeaseTick();
    }
  }
}

export async function renewTaskActionLeases(now: () => number = Date.now): Promise<void> {
  const generation = ownerGeneration;
  const transport = leaseTransport;
  if (!transport) return;
  const byDevice = new Map<string, Array<[string, Receipt]>>();
  for (const [id, receipt] of receipts) {
    if (!receipt.lease) continue;
    if (receipt.expiresAt <= now()) {
      receipts.delete(id);
      continue;
    }
    const list = byDevice.get(receipt.deviceId) ?? [];
    list.push([id, receipt]);
    byDevice.set(receipt.deviceId, list);
  }
  for (const deviceId of lastLeaseSentAt.keys()) if (!byDevice.has(deviceId)) lastLeaseSentAt.delete(deviceId);
  await Promise.all([...byDevice].map(async ([deviceId, entries]) => {
    const renew: string[] = [];
    const revoke: string[] = [];
    let newlyRevoked = false;
    for (const [id, receipt] of entries) {
      const lease = receipt.lease;
      if (!lease || receipts.get(id) !== receipt) continue;
      if (!lease.revoked) {
        try {
          await receipt.assertCurrent();
        } catch {
          lease.revoked = true;
          newlyRevoked = true;
        }
      }
      if (generation !== ownerGeneration) return;
      if (receipts.get(id) !== receipt) continue;
      (lease.revoked ? revoke : renew).push(id);
    }
    if (generation !== ownerGeneration || transport !== leaseTransport) return;
    if (!newlyRevoked && now() - (lastLeaseSentAt.get(deviceId) ?? -Infinity) < TASK_ACTION_LEASE_RENEW_INTERVAL_MS) return;
    if (renew.length === 0 && revoke.length === 0) return;
    const renewalPending = leaseRequests.has(deviceId);
    const revocationPending = urgentRevocations.has(deviceId);
    if (renewalPending && (revocationPending || revoke.length === 0)) return;
    if (renew.length === 0 && revocationPending) return;
    const pending = renewalPending ? urgentRevocations : leaseRequests;
    pending.add(deviceId);
    lastLeaseSentAt.set(deviceId, now());
    void sendLeaseUpdate(transport, deviceId, renewalPending ? [] : renew, revocationPending ? [] : revoke)
      .finally(() => pending.delete(deviceId));
  }));
}

async function sendLeaseUpdate(transport: TaskActionLeaseTransport, deviceId: string, renew: string[], revoke: string[]): Promise<void> {
  const admittedAtRenewal = new Set(renew.filter(id => receipts.get(id)?.lease?.admitted));
  let response: InvokeResultPayload;
  try {
    response = await transport(deviceId, { action: TASK_ACTION_LEASE_ACTION, renew, revoke });
  } catch {
    return;
  }
  if (!response.ok) return;
  for (const id of revoke) receipts.delete(id);
  const result = response.result as { settled?: unknown; unknown?: unknown } | null;
  for (const id of Array.isArray(result?.settled) ? result.settled : []) {
    if (typeof id === 'string' && renew.includes(id)) receipts.delete(id);
  }
  for (const id of Array.isArray(result?.unknown) ? result.unknown : []) {
    if (typeof id === 'string' && admittedAtRenewal.has(id) && !receipts.get(id)?.lease?.revoked) receipts.delete(id);
  }
}
