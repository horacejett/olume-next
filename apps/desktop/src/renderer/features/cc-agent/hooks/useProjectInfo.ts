import { useSyncExternalStore } from 'react';
import {
  PROJECT_SETTINGS_SET_CHANNEL,
  type HostProjectAliasesSnapshot,
  type ProjectAliasesByDevice,
} from '@cindy/maker-shared/project-alias-sync';
import { remoteProjectAliases } from '../../device-link/remoteProjectAliases';
import {
  subscribeDataOwnerGeneration,
  getDataOwnerGeneration,
  isDataOwnerGenerationCurrent,
  isDataOwnerPushStampCurrent,
} from '@/contexts/dataOwnerGeneration';

let snapshot: HostProjectAliasesSnapshot | undefined;
const listeners = new Set<() => void>();
let unsubscribe: (() => void) | undefined;
let revision = 0;
let pendingRevision: number | undefined;

function notifyListeners() {
  listeners.forEach((fn) => fn());
}

export function applyLocalProjectInfoSnapshot(next: HostProjectAliasesSnapshot): void {
  if (!isDataOwnerPushStampCurrent(next.ownerStamp)) return;
  revision++;
  snapshot = next;
  notifyListeners();
}

async function refresh() {
  const api = window.electronAPI?.localDb?.projectAliases;
  if (!api?.snapshot) return;
  const currentRevision = ++revision;
  pendingRevision = currentRevision;
  const owner = getDataOwnerGeneration();
  try {
    const next = await api.snapshot();
    if (currentRevision !== revision || !isDataOwnerGenerationCurrent(owner)) return;
    applyLocalProjectInfoSnapshot(next);
  } catch { /* A later subscription or owner notification can retry. */ } finally {
    if (pendingRevision === currentRevision) pendingRevision = undefined;
  }
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  if (listeners.size === 1) {
    const stopOwner = subscribeDataOwnerGeneration(() => {
      snapshot = undefined;
      revision++;
      notifyListeners();
      void refresh();
    });
    const stopChanges = window.electronAPI?.localDb?.projectAliases?.onChanged?.(() => {
      void refresh();
    });
    unsubscribe = () => { stopOwner(); stopChanges?.(); };
  }
  if (!getLocalSnapshot() && pendingRevision !== revision) void refresh();
  return () => {
    listeners.delete(fn);
    if (!listeners.size) {
      unsubscribe?.();
      unsubscribe = undefined;
      snapshot = undefined;
      revision++;
    }
  };
}
const NOOP_SUBSCRIBE = () => () => {};

function getLocalSnapshot(): HostProjectAliasesSnapshot | undefined {
  return isDataOwnerPushStampCurrent(snapshot?.ownerStamp) ? snapshot : undefined;
}

export function useProjectInfo(deviceId: string | null) {
  const local = useSyncExternalStore(
    deviceId ? NOOP_SUBSCRIBE : subscribe,
    () => (deviceId ? undefined : getLocalSnapshot()),
  );
  const remote = useSyncExternalStore(
    deviceId ? remoteProjectAliases.subscribe : NOOP_SUBSCRIBE,
    () => (deviceId ? remoteProjectAliases.getSnapshot().get(deviceId) : undefined),
  );
  return deviceId ? remote : local;
}

export function useAllProjectInfo(): {
  local: HostProjectAliasesSnapshot | undefined;
  remote: ProjectAliasesByDevice;
} {
  const local = useSyncExternalStore(subscribe, getLocalSnapshot);
  const remote = useSyncExternalStore(
    remoteProjectAliases.subscribe,
    remoteProjectAliases.getSnapshot,
  );
  return { local, remote };
}

export async function toggleProjectNotificationsMuted(
  input: { hostKey: string; deviceId: string | null },
  muted: boolean,
  currentSnapshot: HostProjectAliasesSnapshot,
): Promise<void> {
  if (!input.hostKey || !currentSnapshot.ownerStamp) {
    throw new Error('Project settings unavailable');
  }
  const owner = getDataOwnerGeneration();
  const request = {
    projectKey: input.hostKey,
    field: 'notificationsMuted' as const,
    value: muted,
    ...currentSnapshot.ownerStamp,
  };
  if (input.deviceId) {
    await window.electronAPI.deviceLink.invoke(
      input.deviceId,
      PROJECT_SETTINGS_SET_CHANNEL,
      [request],
    );
    if (isDataOwnerGenerationCurrent(owner)) {
      await remoteProjectAliases.refresh(input.deviceId, () => true, true);
    }
    return;
  }
  const next = await window.electronAPI.localDb.projectAliases.updateInfo(request);
  if (next && isDataOwnerGenerationCurrent(owner)) {
    applyLocalProjectInfoSnapshot(next);
  }
}

export async function setInboxProjectMuted(projectKey: string, muted: boolean) {
  const owner = getDataOwnerGeneration();
  await window.electronAPI.localDb.projectAliases.inboxMutes({ ...owner, projectKey, muted });
  if (isDataOwnerGenerationCurrent(owner)) refresh();
}
