import { useCallback, useSyncExternalStore } from 'react';

import { subscribeDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { PeerInboxAction, PeerInboxActionResult, PeerInboxSnapshot } from '@/../shared/peerInbox';

let current: PeerInboxSnapshot | null = null;
let loading: Promise<void> | null = null;
let stale = false;
let unsubscribe: (() => void) | null = null;
let generation = 0;
const listeners = new Set<() => void>();

function refresh(): Promise<void> {
  if (loading) {
    stale = true;
    return loading;
  }
  const scope = generation;
  loading = window.electronAPI.getPeerInboxSnapshot()
    .then((snapshot) => {
      if (scope !== generation) return;
      current = snapshot;
      listeners.forEach(listener => listener());
    })
    .catch(() => {
      if (scope !== generation) return;
      current = null;
      listeners.forEach(listener => listener());
    })
    .finally(() => {
      if (scope !== generation) return;
      loading = null;
      if (stale) {
        stale = false;
        void refresh();
      }
    });
  return loading;
}

function reset() {
  generation++;
  current = null;
  loading = null;
  stale = false;
  listeners.forEach(listener => listener());
}

function subscribe(listener: () => void): () => void {
  if (!window.electronAPI?.onPeerInboxChanged || !window.electronAPI.getPeerInboxSnapshot) return () => {};
  listeners.add(listener);
  if (!unsubscribe) {
    const stopOwner = subscribeDataOwnerGeneration(() => {
      reset();
      void refresh();
    });
    const stopChange = window.electronAPI.onPeerInboxChanged(() => void refresh());
    unsubscribe = () => { stopChange(); stopOwner(); };
    void refresh();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      unsubscribe?.();
      unsubscribe = null;
      reset();
    }
  };
}

const read = () => current;

export async function runPeerInboxAction<T = unknown>(action: PeerInboxAction): Promise<PeerInboxActionResult<T>> {
  const scope = generation;
  const result = await window.electronAPI.runPeerInboxAction(action)
    .catch((): PeerInboxActionResult => ({ ok: false, code: 'FAILED' }));
  if (scope === generation) await refresh();
  if (scope !== generation) return { ok: false, code: 'UNAVAILABLE' };
  return result as PeerInboxActionResult<T>;
}

export function usePeerInbox(): { snapshot: PeerInboxSnapshot | null; act: typeof runPeerInboxAction } {
  const snapshot = useSyncExternalStore(subscribe, read, read);
  const act = useCallback(runPeerInboxAction, []);
  return { snapshot, act };
}
