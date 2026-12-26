import type { DeviceLinkSettings, readDeviceLinkSettings } from './settings-store.js';

export function effectiveControllerRevocationVersion(
  settings: Pick<DeviceLinkSettings, 'controllerRevocationVersions' | 'controllerRevocationFloor'>,
  deviceId: string,
): number {
  if (!deviceId) return 0;
  const versions = settings.controllerRevocationVersions;
  return versions && Object.hasOwn(versions, deviceId)
    ? versions[deviceId]
    : (settings.controllerRevocationFloor ?? 0);
}

export type RemoteControlAccessScope = 'all' | { deviceId: string };
type Listener = (scope: RemoteControlAccessScope) => void;
export interface RemoteControlAccessPorts {
  readDeviceLinkSettings: typeof readDeviceLinkSettings;
  deviceGenerationLimit?: number;
}
export function createRemoteControlAccess(ports: RemoteControlAccessPorts) {
  const { readDeviceLinkSettings } = ports;
  const deviceGenerationLimit =
    typeof ports.deviceGenerationLimit === 'number' &&
    Number.isSafeInteger(ports.deviceGenerationLimit) &&
    ports.deviceGenerationLimit >= 1
      ? ports.deviceGenerationLimit
      : 4096;

  const listeners = new Set<Listener>();
  let generation = 0;
  let observed: boolean | null = null;
  let observedRevocationVersion: number | null = null;
  let notifiedGeneration = 0;
  const deviceGenerations = new Map<string, number>();
  let localDeviceGenerationFloor = 0;
  const observedRevoked = new Set<string>();
  const OBSERVED_REVOKED_LIMIT = 1024;

  function observe(): boolean {
    const settings = readDeviceLinkSettings();
    const enabled = settings.remoteControlEnabled;
    const persistedVersion = settings.remoteControlRevocationVersion ?? 0;
    if (observed === null) {
      observed = enabled;
      observedRevocationVersion = persistedVersion;
      return false;
    }
    const enabledChanged = observed !== enabled;
    const versionAdvanced = persistedVersion > (observedRevocationVersion ?? 0);
    if (!enabledChanged && !versionAdvanced) return false;
    observed = enabled;
    if (versionAdvanced) observedRevocationVersion = persistedVersion;
    generation += 1;
    return true;
  }

  function remoteControlAccessGeneration(): number {
    observe();
    return generation;
  }

  function syncRemoteControlAccessGeneration(): number {
    observe();
    if (notifiedGeneration === generation) return generation;
    notifiedGeneration = generation;
    if (readDeviceLinkSettings().remoteControlEnabled) return generation;
    notifyAll();
    return generation;
  }

  // OLUME 支持在不关闭远控开关时一键断开所有设备，旧导出同样应即刻失效。
  function invalidateRemoteControlAccess(): void {
    generation += 1;
    notifiedGeneration = generation;
    notifyAll();
  }

  function notifyAll(): void {
    for (const listener of listeners) {
      try {
        listener('all');
      } catch {
        // 单个监听器无法清理时，其他设备的撤销仍须继续。
      }
    }
  }

  function deviceAccessGeneration(deviceId: string): number {
    if (!deviceId) return 0;
    const local = deviceGenerations.get(deviceId) ?? localDeviceGenerationFloor;
    const persisted = effectiveControllerRevocationVersion(readDeviceLinkSettings(), deviceId);
    return local + persisted;
  }

  function isControllerAccessAllowed(deviceId: string): boolean {
    const settings = readDeviceLinkSettings();
    const allowed = settings.remoteControlEnabled && !settings.revokedControllers.includes(deviceId);
    if (allowed) observedRevoked.delete(deviceId);
    return allowed;
  }

  function notifyDeviceAccessChanged(deviceId: string): void {
    if (!deviceId) return;
    for (const listener of listeners) {
      try {
        listener({ deviceId });
      } catch {
        // 单个监听器无法清理时，其他设备的撤销仍须继续。
      }
    }
  }

  function bumpDeviceAccessGeneration(deviceId: string): number {
    if (!deviceId) return 0;
    const currentLocal = Math.max(deviceGenerations.get(deviceId) ?? 0, localDeviceGenerationFloor);
    deviceGenerations.delete(deviceId);
    while (deviceGenerations.size >= deviceGenerationLimit) {
      const [evictedId, evictedLocal] = deviceGenerations.entries().next().value!;
      deviceGenerations.delete(evictedId);
      if (evictedLocal > localDeviceGenerationFloor) {
        localDeviceGenerationFloor = evictedLocal;
      }
    }
    const nextLocal = Math.max(currentLocal, localDeviceGenerationFloor) + 1;
    deviceGenerations.set(deviceId, nextLocal);
    notifyDeviceAccessChanged(deviceId);
    return deviceAccessGeneration(deviceId);
  }

  function noteControllerAccessDenied(deviceId: string): void {
    if (!deviceId || observedRevoked.has(deviceId)) return;
    if (observedRevoked.size >= OBSERVED_REVOKED_LIMIT) {
      observedRevoked.delete(observedRevoked.values().next().value!);
    }
    observedRevoked.add(deviceId);
    bumpDeviceAccessGeneration(deviceId);
  }

  function noteControllerAccessAllowed(deviceId: string): void {
    observedRevoked.delete(deviceId);
  }

  function onRemoteControlAccessChanged(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  return {
    invalidateRemoteControlAccess,
    remoteControlAccessGeneration,
    syncRemoteControlAccessGeneration,
    deviceAccessGeneration,
    isControllerAccessAllowed,
    bumpDeviceAccessGeneration,
    notifyDeviceAccessChanged,
    noteControllerAccessDenied,
    noteControllerAccessAllowed,
    onRemoteControlAccessChanged,
  };
}
