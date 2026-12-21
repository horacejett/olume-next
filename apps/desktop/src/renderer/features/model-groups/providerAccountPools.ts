import { useCallback, useEffect, useMemo, useState } from 'react';

import { isScopedPeer } from '@cindy/device-link';
import { isProviderShareAgentDeviceId } from '../../../shared/providerShare';
import { useLiveQuotaForeground } from '@/hooks/useLiveQuotaForeground';
import { getDataOwnerGeneration, isDataOwnerGenerationCurrent } from '@/contexts/dataOwnerGeneration';
import { createOwnerScopedLruCache } from '@/lib/ownerScopedCache';
import { isDeviceLinkRemotePushCurrent } from '@/lib/remoteDataOwnerPushFence';
import { createLogger } from '@/lib/logger';

const log = createLogger('providerAccountPools');
const SUBSCRIPTION_ACCOUNTS_CHANNEL = 'maker:subscription-accounts';
const SUBSCRIPTION_ACCOUNTS_CHANGED = 'subscription-accounts:changed';

// 这里只读取订阅池快照。旧宿主没有这组接口，不能退回普通账户或其他机器的登录态。
interface SubscriptionPoolView {
  providerId: string;
  configured: boolean;
  accounts: readonly {
    id: string;
    identity?: string;
    paused?: boolean;
    status?: 'ready' | 'signed-out' | 'unavailable' | 'limited';
  }[];
}

interface AccountPoolSource {
  api: {
    command(command: { action: 'read'; providerId: string }): Promise<SubscriptionPoolView | null>;
    onChanged(listener: (event: { providerId: string }) => void): () => void;
  };
}

function isPoolView(value: unknown, providerId: string): value is SubscriptionPoolView {
  return !!value && typeof value === 'object' && 'providerId' in value && value.providerId === providerId
    && 'configured' in value && typeof value.configured === 'boolean'
    && 'accounts' in value && Array.isArray(value.accounts)
    && value.accounts.every(account => typeof account?.id === 'string');
}

function hasAccountPoolApi(api: unknown): api is AccountPoolSource['api'] {
  return !!api && typeof api === 'object'
    && 'command' in api && typeof api.command === 'function'
    && 'onChanged' in api && typeof api.onChanged === 'function';
}

function readHostApi(): AccountPoolSource['api'] | undefined {
  const host = window.electronAPI;
  const api = host && 'subscriptionAccounts' in host ? host.subscriptionAccounts : undefined;
  return hasAccountPoolApi(api) ? api : undefined;
}

const validKeyPart = (id: string): boolean => id.length > 0 && !id.includes('\n') && !id.includes('\u0000');

const emptyAccountPools: ReadonlyMap<string, SubscriptionPoolView> = new Map();
const accountPoolsCache = createOwnerScopedLruCache<string, SubscriptionPoolView>(128);

function readCachedAccountPools(
  ids: readonly string[],
  source: AccountPoolSource | undefined,
): ReadonlyMap<string, SubscriptionPoolView> {
  if (ids.length === 0) return emptyAccountPools;
  const out = new Map<string, SubscriptionPoolView>();
  const owner = getDataOwnerGeneration();
  for (const id of ids) {
    const value = accountPoolsCache.get(id, owner, source);
    if (value) out.set(id, value);
  }
  return out.size > 0 ? out : emptyAccountPools;
}

function writeCachedAccountPool(
  providerId: string,
  value: SubscriptionPoolView | null,
  source: AccountPoolSource | undefined,
  owner: ReturnType<typeof getDataOwnerGeneration>,
): void {
  if (value) accountPoolsCache.set(providerId, value, owner, undefined, source);
  else accountPoolsCache.delete(providerId, owner, source);
}

export function useProviderAccountPools(
  providerIds: readonly string[],
  refreshKey: unknown = null,
  active = true,
  source?: AccountPoolSource,
): ReadonlyMap<string, SubscriptionPoolView> {
  const key = [...new Set(providerIds.filter(validKeyPart))].sort().join('\n');
  const ids = useMemo(() => (key ? key.split('\n') : []), [key]);
  const owner = getDataOwnerGeneration();
  const [snapshot, setSnapshot] = useState<{ owner: typeof owner; source?: AccountPoolSource; pools: ReadonlyMap<string, SubscriptionPoolView> }>(() => ({
    owner,
    source,
    pools: readCachedAccountPools(ids, source),
  }));
  const pools = snapshot.owner === owner && snapshot.source === source
    ? snapshot.pools
    : readCachedAccountPools(ids, source);
  useEffect(() => {
    const api = source ? source.api : readHostApi();
    const setPools = (update: (previous: ReadonlyMap<string, SubscriptionPoolView>) => ReadonlyMap<string, SubscriptionPoolView>) => {
      setSnapshot(current => ({
        owner,
        source,
        pools: update(current.owner === owner && current.source === source ? current.pools : readCachedAccountPools(ids, source)),
      }));
    };
    if (!api || ids.length === 0) {
      setPools(() => emptyAccountPools);
      return;
    }
    if (!active) return undefined;
    let cancelled = false;
    const reading = new Map<string, { again: boolean }>();
    const read = async (providerId: string) => {
      const current = reading.get(providerId);
      if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
      if (current) {
        current.again = true;
        return;
      }
      const state = { again: false };
      reading.set(providerId, state);
      try {
        do {
          state.again = false;
          let next: SubscriptionPoolView | null = null;
          try {
            next = await api.command({ action: 'read', providerId });
          } catch {
            log.warn('provider accounts unavailable for the routing map');
          }
          if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
          const valid = isPoolView(next, providerId) ? next : null;
          writeCachedAccountPool(providerId, valid, source, owner);
          setPools((previous) => {
            const merged = new Map(previous);
            if (valid) merged.set(providerId, valid);
            else merged.delete(providerId);
            return merged;
          });
        } while (state.again && !cancelled);
      } finally {
        reading.delete(providerId);
      }
    };
    setPools((previous) => {
      const merged = new Map([...previous].filter(([id]) => ids.includes(id)));
      for (const [id, value] of readCachedAccountPools(ids, source)) {
        if (!merged.has(id)) merged.set(id, value);
      }
      return merged;
    });
    for (const providerId of ids) void read(providerId);
    const off = api.onChanged((event) => { if (ids.includes(event.providerId)) void read(event.providerId); });
    return () => {
      cancelled = true;
      off();
    };
  }, [ids, refreshKey, active, source, owner]);
  return pools;
}

export interface RemoteAccountPoolTarget { deviceId: string; providerId: string }
export const remoteAccountPoolKey = (target: RemoteAccountPoolTarget): string => `${target.deviceId}\u0000${target.providerId}`;
const REMOTE_POOL_MIN_GAP_MS = 15_000;
const REMOTE_POOL_TARGET_LIMIT = 12;
interface SharedRead<T> { at: number; flight: Promise<T | null>; dirty: boolean; hasValue?: boolean; value?: T | null }
const sharedRemotePoolReads = new Map<string, SharedRead<SubscriptionPoolView>>();
function rememberSharedRead<T>(reads: Map<string, SharedRead<T>>, key: string, read: SharedRead<T>): void {
  for (const [known, value] of reads) if (read.at - value.at > 10 * 60_000) reads.delete(known);
  reads.set(key, read);
}
export function resetSharedQuotaReadsForTest(): void {
  sharedRemotePoolReads.clear();
  accountPoolsCache.clear();
}

function hydrateRemotePools(list: readonly RemoteAccountPoolTarget[]): ReadonlyMap<string, SubscriptionPoolView> {
  const owner = getDataOwnerGeneration();
  const out = new Map<string, SubscriptionPoolView>();
  for (const target of list) {
    const shared = sharedRemotePoolReads.get(JSON.stringify([owner, target.deviceId, target.providerId]));
    if (shared && !shared.dirty && shared.hasValue && shared.value) {
      out.set(remoteAccountPoolKey(target), shared.value);
    }
  }
  return out;
}

export function useRemoteProviderAccountPools(targets: readonly RemoteAccountPoolTarget[], active = true): ReadonlyMap<string, SubscriptionPoolView> {
  // 供应商分享和共享任务只授权指定的资源，不能据此查询设备的账户池。
  const devices = targets.filter(({ deviceId, providerId }) => validKeyPart(deviceId) && validKeyPart(providerId)
    && !isScopedPeer(deviceId) && !isProviderShareAgentDeviceId(deviceId));
  const key = [...new Set(devices.map(remoteAccountPoolKey))].sort().slice(0, REMOTE_POOL_TARGET_LIMIT).join('\n');
  const list = useMemo((): RemoteAccountPoolTarget[] => (key ? key.split('\n').map((item) => {
    const [deviceId, providerId] = item.split('\u0000');
    return { deviceId: deviceId!, providerId: providerId! };
  }) : []), [key]);
  const foreground = useLiveQuotaForeground(active && list.length > 0);
  const ownerKey = JSON.stringify(getDataOwnerGeneration());
  const [snapshot, setSnapshot] = useState(() => ({ ownerKey, pools: hydrateRemotePools(list) }));
  const setPools = useCallback((update: (previous: ReadonlyMap<string, SubscriptionPoolView>) => ReadonlyMap<string, SubscriptionPoolView>) => {
    setSnapshot(current => {
      const next = update(current.ownerKey === ownerKey ? current.pools : emptyAccountPools);
      return current.ownerKey === ownerKey && next === current.pools ? current : { ownerKey, pools: next };
    });
  }, [ownerKey]);
  useEffect(() => {
    const wanted = new Set(list.map(remoteAccountPoolKey));
    const hydrated = hydrateRemotePools(list);
    setPools((previous) => {
      const next = new Map([...previous].filter(([id]) => wanted.has(id)));
      let changed = next.size !== previous.size;
      for (const [id, value] of hydrated) {
        if (!next.has(id)) {
          next.set(id, value);
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [list, setPools]);
  useEffect(() => {
    const link = window.electronAPI?.deviceLink;
    if (!link?.invoke || list.length === 0 || !active || !foreground) return undefined;
    const owner = getDataOwnerGeneration();
    let cancelled = false;
    const state = new Map(list.map((target) => [remoteAccountPoolKey(target), { target, reading: false, again: false, timer: 0, online: null as boolean | null }]));
    const offline = new Set<string>();
    const readPool = async (deviceId: string, providerId: string) => {
      const result = await link.invoke(deviceId, SUBSCRIPTION_ACCOUNTS_CHANNEL, [{ action: 'read', providerId }], { background: true });
      return isPoolView(result, providerId) ? result : null;
    };
    const sharedKey = (target: RemoteAccountPoolTarget) => JSON.stringify([owner, target.deviceId, target.providerId]);
    const read = async (entry: NonNullable<ReturnType<typeof state.get>>, changed = false) => {
      if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
      const key = sharedKey(entry.target);
      if (offline.has(key)) return;
      let shared = sharedRemotePoolReads.get(key);
      if (shared && changed) shared.dirty = true;
      if (entry.reading) { entry.again = true; return; }
      const wait = (shared?.at ?? 0) + REMOTE_POOL_MIN_GAP_MS - Date.now();
      if (shared && wait > 0 && shared.dirty) {
        if (!entry.timer) entry.timer = window.setTimeout(() => { entry.timer = 0; void read(entry); }, wait);
        return;
      }
      if (!shared || wait <= 0) {
        const { deviceId, providerId } = entry.target;
        const previousValue = shared && !shared.dirty && shared.hasValue ? shared.value : undefined;
        const nextShared: SharedRead<SubscriptionPoolView> = {
          at: Date.now(),
          dirty: false,
          ...(previousValue !== undefined ? { hasValue: true, value: previousValue } : {}),
          flight: readPool(deviceId, providerId).then((valid) => {
            if (!isDataOwnerGenerationCurrent(owner) || nextShared.dirty) return null;
            nextShared.hasValue = true;
            nextShared.value = valid;
            return valid;
          }),
        };
        shared = nextShared;
        rememberSharedRead(sharedRemotePoolReads, key, shared);
      }
      entry.reading = true;
      let next: SubscriptionPoolView | null = null;
      try {
        next = await shared.flight;
        if (!shared.dirty) entry.online = true;
      } catch {
        entry.online = false;
        log.warn('accounts on another computer unavailable for the routing map');
      } finally {
        entry.reading = false;
      }
      if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
      if (offline.has(key)) return;
      const id = remoteAccountPoolKey(entry.target);
      if (!shared.dirty) setPools((previous) => {
        const merged = new Map(previous);
        if (next) merged.set(id, next);
        else merged.delete(id);
        return merged;
      });
      if (entry.again) { entry.again = false; void read(entry); }
    };
    for (const entry of state.values()) void read(entry);
    const offPush = link.onRemotePush?.((push, stamp) => {
      if (cancelled || !isDataOwnerGenerationCurrent(owner) || push.channel !== SUBSCRIPTION_ACCOUNTS_CHANGED) return;
      const providerId = (push.payload as { providerId?: unknown } | null)?.providerId;
      const entry = typeof providerId === 'string' ? state.get(remoteAccountPoolKey({ deviceId: push.deviceId, providerId })) : undefined;
      if (entry && isDeviceLinkRemotePushCurrent(push, stamp)) {
        const shared = sharedRemotePoolReads.get(sharedKey(entry.target));
        if (shared) shared.dirty = true;
        if (!entry.timer) entry.timer = window.setTimeout(() => { entry.timer = 0; void read(entry); }, 0);
      }
    });
    const offPresence = link.onPresenceChanged?.((snapshot) => {
      if (cancelled || !isDataOwnerGenerationCurrent(owner)) return;
      for (const entry of state.values()) {
        if (entry.target.deviceId !== snapshot.deviceId) continue;
        const was = entry.online;
        const key = sharedKey(entry.target);
        if (!snapshot.online) {
          entry.online = false;
          offline.add(key);
          const shared = sharedRemotePoolReads.get(key);
          if (shared) {
            shared.dirty = true;
            shared.hasValue = false;
            shared.value = null;
          }
          const id = remoteAccountPoolKey(entry.target);
          setPools((previous) => {
            if (!previous.has(id)) return previous;
            const next = new Map(previous);
            next.delete(id);
            return next;
          });
        } else if (was === false || offline.has(key)) {
          offline.delete(key);
          const shared = sharedRemotePoolReads.get(sharedKey(entry.target));
          if (shared) shared.dirty = true;
          if (!entry.timer) entry.timer = window.setTimeout(() => { entry.timer = 0; void read(entry); }, 0);
        }
      }
    });
    return () => {
      cancelled = true;
      for (const entry of state.values()) if (entry.timer) window.clearTimeout(entry.timer);
      offPush?.();
      offPresence?.();
    };
  }, [list, active, foreground, setPools]);
  return snapshot.ownerKey === ownerKey ? snapshot.pools : emptyAccountPools;
}
