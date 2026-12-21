import { useSyncExternalStore } from 'react';
import { remoteProjectAliases } from '@/features/device-link/remoteProjectAliases';
import type { HostProjectAliasesSnapshot } from '@cindy/maker-shared/project-alias-sync';
import {
  getDataOwnerGeneration, isDataOwnerGenerationCurrent, subscribeDataOwnerGeneration,
} from '@/contexts/dataOwnerGeneration';

const listeners = new Set<() => void>();
let snapshot: HostProjectAliasesSnapshot | null = null;
let revision = 0;
let unsubscribe: (() => void) | undefined;

function publish(value: HostProjectAliasesSnapshot | null) {
  snapshot = value;
  listeners.forEach(listener => listener());
}

function refresh() {
  const owner = getDataOwnerGeneration();
  const request = ++revision;
  void window.electronAPI?.localDb?.projectAliases?.inboxMutes?.(owner).then(value => {
    if (request === revision && isDataOwnerGenerationCurrent(owner)) publish(value);
  }).catch(() => {
    if (request === revision) publish(null);
  });
}

// 任务行、项目菜单和入口角标共用一份快照。切换账号立即丢弃旧值和未完成的读请求。
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    const stopOwner = subscribeDataOwnerGeneration(() => {
      publish(null);
      refresh();
    });
    const stopChanges = window.electronAPI?.localDb?.projectAliases?.onChanged?.(refresh);
    unsubscribe = () => { stopOwner(); stopChanges?.(); };
    refresh();
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      unsubscribe?.();
      unsubscribe = undefined;
      ++revision;
      snapshot = null;
    }
  };
}

export function useAllProjectInfo() {
  const local = useSyncExternalStore(subscribe, () => snapshot);
  const remote = useSyncExternalStore(remoteProjectAliases.subscribe, remoteProjectAliases.getSnapshot);
  return { local, remote };
}

export async function setInboxProjectMuted(projectKey: string, muted: boolean) {
  const owner = getDataOwnerGeneration();
  await window.electronAPI.localDb.projectAliases.inboxMutes({ ...owner, projectKey, muted });
  if (isDataOwnerGenerationCurrent(owner)) refresh();
}
