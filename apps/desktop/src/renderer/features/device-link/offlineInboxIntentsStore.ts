import { useSyncExternalStore } from 'react';
import {
  createOfflineArchiveIntent,
  createOfflineCompleteIntent,
  normalizeOfflineInboxIntents,
  offlineInboxIntentKey,
  resolveOfflineSnoozeIntent,
  type OfflineInboxIntent,
  type OfflineInboxSessionSnapshot,
} from '@cindy/maker-shared/offline-inbox-intent';
import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushStampCurrent,
} from '@/contexts/dataOwnerGeneration';
import { createLogger } from '@/lib/logger';

const log = createLogger('device-link:offline-inbox');

type OfflineInboxBridge = typeof window.electronAPI.deviceLink.offlineInboxIntents;

function bridge(): OfflineInboxBridge | null {
  if (typeof window === 'undefined') return null;
  return (window.electronAPI?.deviceLink?.offlineInboxIntents as OfflineInboxBridge | undefined) ?? null;
}

function ownerStamp(owner: ReturnType<typeof getDataOwnerGeneration>) {
  return { dataOwnerId: owner.dataOwnerId, ownerGeneration: owner.generation };
}

let intentsByKey = new Map<string, OfflineInboxIntent>();
let revision = 0;
let writeSeq = 0;
const keyWriteSeq = new Map<string, number>();
const listeners = new Set<() => void>();
const archiveReplayWrites = new Map<string, { owner: ReturnType<typeof getDataOwnerGeneration>; settled: Promise<void> }>();

export function getOfflineArchiveReplayWrite(deviceId: string, sessionId: string): Promise<void> | undefined {
  const write = archiveReplayWrites.get(offlineInboxIntentKey(deviceId, sessionId));
  return write && isDataOwnerGenerationCurrent(write.owner) ? write.settled : undefined;
}

export function beginOfflineArchiveReplayWrite(deviceId: string, sessionId: string): () => void {
  const key = offlineInboxIntentKey(deviceId, sessionId);
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => { settle = resolve; });
  const write = { owner: getDataOwnerGeneration(), settled };
  archiveReplayWrites.set(key, write);
  return () => {
    if (archiveReplayWrites.get(key) === write) archiveReplayWrites.delete(key);
    settle();
  };
}

function emit(): void {
  revision += 1;
  for (const listener of listeners) listener();
}

function replaceAll(raw: unknown, notifySettled = false): void {
  const next = new Map<string, OfflineInboxIntent>();
  for (const intent of normalizeOfflineInboxIntents(raw)) {
    next.set(offlineInboxIntentKey(intent.deviceId, intent.sessionId), intent);
  }
  // 主进程推送的是整个队列。任一条保存的回执都不能覆盖其它尚未落盘的修改或撤销。
  for (const key of keyWriteSeq.keys()) {
    const pending = intentsByKey.get(key);
    if (pending) next.set(key, pending);
    else next.delete(key);
  }
  if (
    !notifySettled &&
    next.size === intentsByKey.size &&
    [...next].every(([key, value]) => JSON.stringify(intentsByKey.get(key)) === JSON.stringify(value))
  ) {
    return;
  }
  intentsByKey = next;
  emit();
}

export function subscribeOfflineInboxIntents(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getOfflineInboxIntentsRevision(): number {
  return revision;
}

export function useOfflineInboxIntentsRevision(): number {
  return useSyncExternalStore(
    subscribeOfflineInboxIntents,
    getOfflineInboxIntentsRevision,
    getOfflineInboxIntentsRevision,
  );
}

export function getOfflineInboxIntent(
  deviceId: string | null | undefined,
  sessionId: string | null | undefined,
): OfflineInboxIntent | undefined {
  if (!deviceId || !sessionId) return undefined;
  return intentsByKey.get(offlineInboxIntentKey(deviceId, sessionId));
}

export function useOfflineInboxIntent(
  deviceId: string | null | undefined,
  sessionId: string | null | undefined,
): OfflineInboxIntent | undefined {
  return useSyncExternalStore(
    subscribeOfflineInboxIntents,
    () => getOfflineInboxIntent(deviceId, sessionId),
    () => undefined,
  );
}

export function getOfflineInboxIntentsForDevice(deviceId: string): OfflineInboxIntent[] {
  const trimmed = deviceId.trim();
  if (!trimmed) return [];
  const list: OfflineInboxIntent[] = [];
  for (const intent of intentsByKey.values()) {
    if (intent.deviceId === trimmed && !keyWriteSeq.has(offlineInboxIntentKey(intent.deviceId, intent.sessionId))) {
      list.push(intent);
    }
  }
  return list;
}

export function listAllOfflineInboxIntents(): OfflineInboxIntent[] {
  return [...intentsByKey.values()];
}

export function upsertOfflineInboxIntent(intent: OfflineInboxIntent): Promise<void> {
  return writeOfflineInboxIntent(intent.deviceId, intent.sessionId, intent);
}

export function removeOfflineInboxIntent(deviceId: string, sessionId: string): Promise<void> {
  return writeOfflineInboxIntent(deviceId, sessionId, undefined);
}

async function writeOfflineInboxIntent(
  deviceId: string,
  sessionId: string,
  intent: OfflineInboxIntent | undefined,
): Promise<void> {
  const owner = getDataOwnerGeneration();
  const api = bridge();
  const key = offlineInboxIntentKey(deviceId, sessionId);
  const previous = intentsByKey.get(key);
  const token = ++writeSeq;
  if (api) keyWriteSeq.set(key, token);
  if (intent) intentsByKey.set(key, intent);
  else intentsByKey.delete(key);
  if (intent || previous) emit();
  if (!api) return;

  const current = () => isDataOwnerGenerationCurrent(owner) && keyWriteSeq.get(key) === token;
  try {
    const persisted = intent
      ? await api.upsert(intent, ownerStamp(owner))
      : await api.remove(deviceId, sessionId, ownerStamp(owner), previous);
    if (!current()) return;
    keyWriteSeq.delete(key);
    // 乐观投影只影响显示。主进程确认落盘后再通知重放订阅者。
    replaceAll(persisted, Boolean(intent));
  } catch (err) {
    if (current()) {
      keyWriteSeq.delete(key);
      if (previous) intentsByKey.set(key, previous);
      else intentsByKey.delete(key);
      emit();
    }
    log.warn('离线收件箱保存失败', err);
    throw err;
  }
}

export async function clearOfflineInboxIntentsForDevice(deviceId: string): Promise<void> {
  const trimmed = deviceId.trim();
  if (!trimmed) return;
  const owner = getDataOwnerGeneration();
  let changed = false;
  const next = new Map<string, OfflineInboxIntent>();
  for (const [key, intent] of intentsByKey) {
    if (intent.deviceId === trimmed) {
      keyWriteSeq.delete(key);
      changed = true;
    } else next.set(key, intent);
  }
  if (changed) {
    intentsByKey = next;
    emit();
  }
  const api = bridge();
  if (!api) return;
  try {
    const persisted = await api.clearDevice(trimmed, ownerStamp(owner));
    if (isDataOwnerGenerationCurrent(owner)) replaceAll(persisted);
  } catch (err) {
    log.warn('failed to clear device offline inbox intents', err);
  }
}

export function resetOfflineInboxIntents(): void {
  keyWriteSeq.clear();
  if (intentsByKey.size === 0) return;
  intentsByKey = new Map();
  emit();
}

export async function queueOfflineInboxSnooze(
  deviceId: string,
  sessionId: string,
  rawHostSession: OfflineInboxSessionSnapshot,
  snoozedUntil: string | null,
): Promise<void> {
  const intent = resolveOfflineSnoozeIntent(deviceId, sessionId, rawHostSession, snoozedUntil);
  if (!intent) {
    await removeOfflineInboxIntent(deviceId, sessionId);
    return;
  }
  await upsertOfflineInboxIntent(intent);
}

export async function queueOfflineSessionArchive(
  deviceId: string,
  sessionId: string,
  rawHostSession: OfflineInboxSessionSnapshot,
): Promise<void> {
  await upsertOfflineInboxIntent(createOfflineArchiveIntent(deviceId, sessionId, rawHostSession));
}

export async function queueOfflineInboxComplete(
  deviceId: string,
  sessionId: string,
  rawHostSession: OfflineInboxSessionSnapshot,
): Promise<void> {
  const intent = createOfflineCompleteIntent(deviceId, sessionId, rawHostSession);
  await upsertOfflineInboxIntent(intent);
}

export function startOfflineInboxIntentsSync(): () => void {
  const api = bridge();
  const owner = getDataOwnerGeneration();
  let disposed = false;
  const initialRevision = revision;
  if (api) {
    void api
      .list(ownerStamp(owner))
      .then((persisted) => {
        if (!disposed && initialRevision === revision && isDataOwnerGenerationCurrent(owner)) replaceAll(persisted);
      })
      .catch((err: unknown) => log.debug('failed to hydrate offline inbox intents', err));
  }
  const off = api?.onChanged?.((payload) => {
    if (!disposed && isDataOwnerGenerationCurrent(owner) && isDataOwnerPushStampCurrent(payload?.owner)) {
      replaceAll(payload.intents);
    }
  });
  return () => {
    disposed = true;
    off?.();
  };
}
