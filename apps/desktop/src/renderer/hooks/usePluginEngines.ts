import { useSyncExternalStore } from 'react';

import {
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushCurrent,
  subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { createLogger } from '@/lib/logger';

import type { PluginEngineView } from '../../shared/pluginEngines';

const log = createLogger('usePluginEngines');

const NO_ENGINES: readonly PluginEngineView[] = Object.freeze([]);

interface PluginEnginesApi {
  listPluginEngines?: () => Promise<PluginEngineView[]>;
  refreshPluginEngines?: (targetGhostId?: string) => Promise<void>;
  onPluginEnginesChanged?: (cb: (engines: unknown, stamp: unknown) => void) => () => void;
}

function pluginEnginesApi(): PluginEnginesApi | null {
  return (window as unknown as { electronAPI?: { maker?: PluginEnginesApi } }).electronAPI?.maker ?? null;
}

/**
 * The model picker opened with plugin engines in it: ask their plugins to republish their models,
 * like the provider model refresh at the same moment. Main applies a per-plugin cooldown; new
 * models arrive through the change push. Fire-and-forget.
 */
export function requestPluginEnginesRefresh(targetGhostId?: string): void {
  void pluginEnginesApi()?.refreshPluginEngines?.(targetGhostId).catch((err: unknown) => log.warn('plugin engine refresh failed', err));
}

let engines: readonly PluginEngineView[] = NO_ENGINES;
const listeners = new Set<() => void>();
let detachPush: (() => void) | null = null;
let detachOwner: (() => void) | null = null;
let snapshotOwner = getDataOwnerGeneration();
/** Bumped by every push, so a slower initial read never overwrites a newer pushed list. */
let generation = 0;
/**
 * Whether `engines` is what this computer offers now: true once a push or the read of the current
 * subscription has arrived (or that read has failed, so nothing more is coming). The list kept from
 * an earlier subscription is shown meanwhile, but it may miss an engine enabled since.
 */
let settled = false;

function settle(): void {
  if (settled) return;
  settled = true;
  for (const listener of listeners) listener();
}

function setEngines(next: readonly PluginEngineView[]): void {
  snapshotOwner = getDataOwnerGeneration();
  engines = next.length === 0 ? NO_ENGINES : next;
  for (const listener of listeners) listener();
}

function sanitize(raw: unknown): readonly PluginEngineView[] {
  if (!Array.isArray(raw)) return NO_ENGINES;
  return raw.filter((engine): engine is PluginEngineView =>
    !!engine && typeof engine === 'object'
    && typeof (engine as PluginEngineView).providerId === 'string'
    && typeof (engine as PluginEngineView).name === 'string'
    && Array.isArray((engine as PluginEngineView).models));
}

function attach(): void {
  const api = pluginEnginesApi();
  if (!api?.listPluginEngines || !api.onPluginEnginesChanged) {
    // No engines can ever arrive here: an empty list is the answer, not a pending read.
    settled = true;
    return;
  }
  const owner = getDataOwnerGeneration();
  snapshotOwner = owner;
  detachPush = api.onPluginEnginesChanged((list, stamp) => {
    if (!isDataOwnerGenerationCurrent(owner) || !isDataOwnerPushCurrent(stamp)) return;
    generation += 1;
    settled = true;
    setEngines(sanitize(list));
  });
  const readGeneration = generation;
  api.listPluginEngines()
    .then((list) => {
      if (readGeneration !== generation || !isDataOwnerGenerationCurrent(owner)) return;
      settled = true;
      setEngines(sanitize(list));
    })
    .catch((err: unknown) => {
      log.warn('plugin engines unavailable', err);
      if (readGeneration === generation && isDataOwnerGenerationCurrent(owner)) settle();
    });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    detachOwner = subscribeDataOwnerGeneration(() => {
      generation += 1;
      detachPush?.();
      detachPush = null;
      settled = false;
      setEngines(NO_ENGINES);
      attach();
    });
    attach();
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      generation += 1;
      detachOwner?.();
      detachOwner = null;
      detachPush?.();
      detachPush = null;
      // Changes are no longer heard: the kept list is a cache until the next subscription reads again.
      settled = false;
    }
  };
}

function subscribeDisabled(): () => void {
  return () => {};
}

function snapshot(): readonly PluginEngineView[] {
  return isDataOwnerGenerationCurrent(snapshotOwner) ? engines : NO_ENGINES;
}

function emptySnapshot(): readonly PluginEngineView[] {
  return NO_ENGINES;
}

function settledSnapshot(): boolean {
  return settled && isDataOwnerGenerationCurrent(snapshotOwner);
}

function unsettledSnapshot(): boolean {
  return false;
}

/**
 * Whether `usePluginEngines()` already shows this computer's current engines. False while it still
 * shows the list of an earlier visit: wait for it before concluding that an engine does not exist.
 * Pass `enabled = false` when the caller does not read local engines, avoiding an active subscription.
 */
export function usePluginEnginesSettled(enabled = true): boolean {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeDisabled,
    enabled ? settledSnapshot : unsettledSnapshot,
    unsettledSnapshot,
  );
}

/** The engines this computer offers; empty when `enabled` is false or no plugin declares one. */
export function usePluginEngines(enabled = true): readonly PluginEngineView[] {
  return useSyncExternalStore(
    enabled ? subscribe : subscribeDisabled,
    enabled ? snapshot : emptySnapshot,
    emptySnapshot,
  );
}
