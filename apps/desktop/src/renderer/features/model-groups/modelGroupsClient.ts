import { useEffect, useState, useSyncExternalStore } from 'react';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';
import { createLogger } from '@/lib/logger';
import {
  MODEL_GROUPS_DEFAULTS, type ModelGroupResolveRequest, type ModelGroupResolveResult,
  type ModelGroupSelection, type ModelGroupsConfig, type ModelGroupSwitchOffer, type ModelGroupSessionBindingView,
} from '../../../shared/modelGroups';
import { confirmSessionRoute } from './confirmSessionRoute';

const log = createLogger('model-groups');

let cached: {
  owner: string | null;
  generation: number;
  config: ModelGroupsConfig;
  visible: ModelGroupsConfig;
} | null = null;
let loading: {
  owner: string | null;
  generation: number;
  watchEpoch: number;
  promise: Promise<void | 'failed'>;
  explicitDirty: boolean;
  pushDirty: boolean;
} | null = null;
let saving: Promise<unknown> = Promise.resolve();
const listeners = new Set<() => void>();
let activeWatchers = 0;
let watchEpoch = 0;
let detachSharedWatch: (() => void) | null = null;

const isCachedCurrent = (): boolean =>
  !!cached && isDataOwnerGenerationCurrent({ dataOwnerId: cached.owner, generation: cached.generation });
const currentConfig = (): ModelGroupsConfig => (isCachedCurrent() ? cached!.config : MODEL_GROUPS_DEFAULTS);
const currentVisible = (): ModelGroupsConfig => (isCachedCurrent() ? cached!.visible : MODEL_GROUPS_DEFAULTS);

function publish(owner: string | null, generation: number, next: ModelGroupsConfig): void {
  if (!isDataOwnerGenerationCurrent({ dataOwnerId: owner, generation })) return;
  const hidden = next.routes.some((route) => route.hidden);
  cached = {
    owner,
    generation,
    config: next,
    visible: hidden ? { ...next, routes: next.routes.filter((route) => !route.hidden) } : next,
  };
  for (const listener of listeners) listener();
}

function runModelGroupsRefresh(reason: 'join' | 'explicit' | 'push'): Promise<void | 'failed'> {
  const { dataOwnerId: owner, generation } = getDataOwnerGeneration();
  const isCurrent = () => isDataOwnerGenerationCurrent({ dataOwnerId: owner, generation });
  if (loading && loading.owner === owner && loading.generation === generation) {
    if (reason === 'explicit') {
      loading.explicitDirty = true;
    } else if (reason === 'push') {
      loading.pushDirty = true;
    } else if (loading.watchEpoch !== watchEpoch) {
      loading.explicitDirty = true;
      loading.watchEpoch = watchEpoch;
    }
    return loading.promise;
  }
  const state: NonNullable<typeof loading> = {
    owner,
    generation,
    watchEpoch,
    promise: Promise.resolve(),
    explicitDirty: false,
    pushDirty: false,
  };
  const promise = (async (): Promise<void | 'failed'> => {
    try {
      while (true) {
        let result: 'failed' | undefined;
        try {
          const pendingSave = saving;
          await pendingSave;
          if (!isCurrent()) return;
          state.explicitDirty = false;
          state.pushDirty = false;
          const next = await window.electronAPI.modelGroups.get();
          if (!isCurrent()) return;
          if (pendingSave === saving) {
            publish(owner, generation, next);
          } else {
            const reload = saving.then(async () => {
              if (!isCurrent()) return;
              state.explicitDirty = false;
              state.pushDirty = false;
              const latest = await window.electronAPI.modelGroups.get();
              publish(owner, generation, latest);
            });
            saving = reload.catch(() => undefined);
            await reload;
          }
        } catch (err: unknown) {
          log.warn('model groups unavailable', err);
          result = 'failed';
        }
        const shouldRepeat = isCurrent() && (state.explicitDirty || (state.pushDirty && activeWatchers > 0));
        if (!shouldRepeat) return result;
      }
    } finally {
      if (loading === state) loading = null;
    }
  })();
  state.promise = promise;
  loading = state;
  return promise;
}

export function refreshModelGroups(): Promise<void | 'failed'> {
  return runModelGroupsRefresh('explicit');
}

function retainModelGroupsSubscription(): () => void {
  activeWatchers += 1;
  if (activeWatchers === 1) {
    watchEpoch += 1;
    const api = (typeof window !== 'undefined' ? window.electronAPI : undefined) as typeof window.electronAPI | undefined;
    const maker = api?.maker;
    const notifyPush = () => {
      if (activeWatchers > 0) void runModelGroupsRefresh('push');
    };
    const offProviders = maker?.onProvidersChanged?.(notifyPush);
    detachSharedWatch = () => {
      if (typeof offProviders === 'function') offProviders();
    };
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeWatchers = Math.max(0, activeWatchers - 1);
    if (activeWatchers === 0) {
      const detach = detachSharedWatch;
      detachSharedWatch = null;
      detach?.();
    }
  };
}

export function saveModelGroups(change: (latest: ModelGroupsConfig) => ModelGroupsConfig): Promise<ModelGroupsConfig> {
  const { dataOwnerId: owner, generation } = getDataOwnerGeneration();
  const run = saving.then(async () => {
    if (
      !isDataOwnerGenerationCurrent({ dataOwnerId: owner, generation })
      || !cached
      || cached.owner !== owner
      || cached.generation !== generation
    ) {
      throw new Error('model groups are not loaded for this account');
    }
    const previous = await window.electronAPI.modelGroups.get();
    if (!isDataOwnerGenerationCurrent({ dataOwnerId: owner, generation })) throw new Error('model group owner changed');
    const next = change(previous);
    if (next === previous) return previous;
    const saved = await window.electronAPI.modelGroups.set(next);
    if (!isDataOwnerGenerationCurrent({ dataOwnerId: owner, generation })) throw new Error('model group owner changed');
    publish(owner, generation, saved);
    return saved;
  });
  saving = run.catch(() => undefined);
  return run;
}

function subscribeModelGroups(listener: () => void): () => void {
  listeners.add(listener);
  const offOwner = subscribeDataOwnerGeneration(listener);
  return () => {
    listeners.delete(listener);
    offOwner();
  };
}

const subscribeNoModelGroups = () => () => undefined;

export function useModelGroups(enabled = true, options: { includeHidden?: boolean } = {}) {
  const ownerState = useSyncExternalStore(
    subscribeDataOwnerGeneration,
    getDataOwnerGeneration,
    getDataOwnerGeneration,
  );
  const config = useSyncExternalStore(
    enabled ? subscribeModelGroups : subscribeNoModelGroups,
    options.includeHidden ? currentConfig : currentVisible,
    () => MODEL_GROUPS_DEFAULTS,
  );
  const [failedReadOwner, setFailedReadOwner] = useState<typeof ownerState | null>(null);
  useEffect(() => {
    if (!enabled) {
      setFailedReadOwner(null);
      return undefined;
    }
    const release = retainModelGroupsSubscription();
    let active = true;
    void runModelGroupsRefresh('join').then((result) => {
      if (active && result === 'failed' && isDataOwnerGenerationCurrent(ownerState) && !isCachedCurrent()) {
        setFailedReadOwner(ownerState);
      }
    });
    return () => {
      active = false;
      release();
    };
  }, [enabled, ownerState]);
  const loaded = !!cached && cached.owner === ownerState.dataOwnerId && cached.generation === ownerState.generation;
  return {
    config: enabled ? config : MODEL_GROUPS_DEFAULTS,
    loaded,
    loadFailed: enabled && !loaded && failedReadOwner === ownerState,
  };
}

export async function previewModelGroup(
  selection: ModelGroupSelection,
  context?: ModelGroupResolveRequest['context'],
  location?: ModelGroupResolveRequest['location'],
): Promise<ModelGroupResolveResult | null> {
  try {
    return await window.electronAPI.modelGroups.resolve({
      selection,
      ...(context ? { context } : {}),
      ...(location ? { location } : {}),
      dryRun: true,
    });
  } catch (err) {
    log.warn('model group preview failed', err);
    return null;
  }
}

export async function bindModelGroupSession(
  sessionId: string,
  selection: ModelGroupSelection,
  result: ModelGroupResolveResult | Pick<ModelGroupSwitchOffer, 'agentKind' | 'providerId' | 'model' | 'agentDeviceId' | 'accountId'> | null,
  options: { taskEffort?: boolean; taskEffortLevel?: string } = {},
): Promise<boolean> {
  try {
    return await confirmSessionRoute(
      sessionId, selection, result, options,
      request => window.electronAPI.modelGroups.bindSession(request),
    );
  } catch (err) {
    log.warn('model group session binding failed', err);
    return false;
  }
}

export async function unbindModelGroupSession(sessionId: string): Promise<boolean> {
  try {
    const api = window.electronAPI?.modelGroups;
    if (!api?.unbindSession) return false;
    const result = await api.unbindSession({ sessionId });
    return result?.unbound === true;
  } catch (err) {
    log.warn('model group session unbind failed', err);
    return false;
  }
}

export async function getModelGroupSessionBinding(sessionId: string): Promise<ModelGroupSessionBindingView | null> {
  try {
    const api = window.electronAPI?.modelGroups;
    if (!api?.getSessionBinding) return null;
    return await api.getSessionBinding({ sessionId });
  } catch (err) {
    log.warn('model group session binding read failed', err);
    return null;
  }
}
