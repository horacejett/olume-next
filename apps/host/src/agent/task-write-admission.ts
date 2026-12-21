// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。抽取 hostIpcRegistry 的身份校验与 provisional-session-commit 的写入准入。
import { throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';

export interface HostIpcOwnerStamp {
  readonly dataOwnerId: string | null;
  readonly ownerGeneration: number;
}

export function isHostIpcOwnerStamp(value: unknown): value is HostIpcOwnerStamp {
  if (!value || typeof value !== 'object') return false;
  const owner = value as { dataOwnerId?: unknown; ownerGeneration?: unknown };
  return (owner.dataOwnerId === null || typeof owner.dataOwnerId === 'string')
    && Number.isSafeInteger(owner.ownerGeneration) && (owner.ownerGeneration as number) >= 0;
}

export function matchesHostIpcOwnerStamp(stamp: unknown, active: HostIpcOwnerStamp): boolean {
  return isHostIpcOwnerStamp(stamp) && stamp.dataOwnerId === active.dataOwnerId
    && stamp.ownerGeneration === active.ownerGeneration;
}

export interface HostTaskWriteAdmissionDeps {
  readOwnerStamp(): HostIpcOwnerStamp;
  isOwnerBoundaryPending(): boolean;
  profileHoldGeneration(): number;
  assertWritable(): void;
}

export function assertHostTaskOwner(deps: HostTaskWriteAdmissionDeps, owner: HostIpcOwnerStamp): void {
  if (deps.isOwnerBoundaryPending() || !matchesHostIpcOwnerStamp(owner, deps.readOwnerStamp())) {
    throwIpcError('OWNER_CHANGED', '当前身份已变化');
  }
}

export function captureHostTaskWriteAdmission(
  deps: HostTaskWriteAdmissionDeps,
  { owner, signal }: { owner: HostIpcOwnerStamp; signal?: AbortSignal } = { owner: deps.readOwnerStamp() },
): () => void {
  const holdGeneration = deps.profileHoldGeneration();
  return () => {
    signal?.throwIfAborted();
    assertHostTaskOwner(deps, owner);
    deps.assertWritable();
    if (holdGeneration !== deps.profileHoldGeneration()) {
      throwIpcError('PRECONDITION_FAILED', '等待期间资料归属已变化');
    }
  };
}
