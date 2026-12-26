import {
  DL_HISTORY_QUERY_CHANNEL,
  DeviceLinkError,
  type InvokeResultPayload,
} from '@cindy/device-link';
import { isCindyApp, isMobilePlatform } from '@cindy/maker-shared/device-list';
import type { HistoryRemoteDeps, HostDeviceEntry, HostDevicesResult } from '@cindy/mcps';
import type { DeviceLinkDeviceView } from '../../shared/deviceLinkIpc.js';
import { classifyRemoteHistoryError } from './remoteChatHistory.js';

// 沿用 Cindy v0.1.198 设备目录。HarmonyOS 仅在此查询排除，保持其他控制入口的现有范围。
export function projectHostDevices(devices: readonly DeviceLinkDeviceView[]): HostDeviceEntry[] {
  const result: HostDeviceEntry[] = devices
    .filter((d) => {
      if (d.isSelf) return true;
      // 保留 local 和 all 的路由含义，拒绝能改变 device::session 解析结果的远端标识。
      const id = d.deviceId;
      if (!id || id.trim() !== id || id === 'local' || id === 'all' || id.includes('::')) return false;
      return isCindyApp(d.app) && !isMobilePlatform(d.platform) && d.platform !== 'harmonyos';
    })
    .map((d) => ({
      deviceId: d.isSelf ? 'local' : d.deviceId,
      deviceName: d.name,
      local: d.isSelf,
      online: d.isSelf ? true : d.online,
      available: d.isSelf || (d.online && d.controlEnabled && d.remoteControlEnabled),
      ...(!d.isSelf && (!d.online || !d.controlEnabled || !d.remoteControlEnabled)
        ? { unavailableReason: !d.online ? ('REMOTE_DEVICE_OFFLINE' as const) : ('REMOTE_DISABLED' as const) }
        : {}),
    }));
  if (!result.some((d) => d.local)) {
    result.unshift({ deviceId: 'local', deviceName: 'Local', local: true, online: true, available: true });
  }
  return result;
}

export function isHostDevicesSessionBlocked(input: {
  sharedTaskActive: boolean;
  sharedGuestTurnActive: boolean;
  accountScopedInput: boolean;
  channelRequesterIsOwner?: boolean;
}): boolean {
  if (input.sharedTaskActive || input.sharedGuestTurnActive) return true;
  if (input.channelRequesterIsOwner === false) return true;
  return !input.accountScopedInput;
}

export interface HostDeviceDirectorySnapshot {
  devices: readonly DeviceLinkDeviceView[];
  stale?: boolean;
  partial?: boolean;
}

export interface DesktopHostDevicesReaderPorts {
  withAccountDataAccess<T>(
    sessionId: string | undefined,
    operation: (assertCurrent: () => Promise<void>) => Promise<T>,
  ): Promise<T>;
  isSharedSessionBlocked(sessionId: string): boolean;
  canUseDeviceLink(): boolean;
  isBoundaryPending(): boolean;
  listDeviceDirectory?: () => Promise<HostDeviceDirectorySnapshot>;
  listDevices?: () => Promise<readonly DeviceLinkDeviceView[]>;
  captureRemoteAccess?: () => () => void;
}

export function createDesktopHostDevicesReader(
  ports: DesktopHostDevicesReaderPorts,
): (context: { sessionId?: string }) => Promise<HostDevicesResult> {
  const listDevices = ports.listDevices;
  const readDirectory: (() => Promise<HostDeviceDirectorySnapshot>) | undefined = ports.listDeviceDirectory
    ?? (listDevices ? async () => ({ devices: await listDevices() }) : undefined);
  const assertSession = (sessionId: string | undefined): void => {
    if (!sessionId || ports.isBoundaryPending() || ports.isSharedSessionBlocked(sessionId)) {
      throw new Error('PERMISSION_DENIED');
    }
  };
  return async (context) => {
    let assertRemote: (() => void) | undefined;
    try {
      const result = await ports.withAccountDataAccess(context.sessionId, async (assertCurrent) => {
        await assertCurrent();
        assertSession(context.sessionId);
        if (!ports.canUseDeviceLink() || !readDirectory) {
          await assertCurrent();
          assertSession(context.sessionId);
          return {
            devices: projectHostDevices([]),
            crossDeviceAvailable: false,
          };
        }
        assertRemote = ports.captureRemoteAccess?.();
        const directory = await readDirectory();
        await assertCurrent();
        assertSession(context.sessionId);
        assertRemote?.();
        return {
          devices: projectHostDevices(directory.devices),
          crossDeviceAvailable: true,
          ...(directory.stale === true ? { stale: true } : {}),
          ...(directory.partial === true ? { partial: true } : {}),
        };
      });
      // 账号访问包装器还有一次异步尾检查。此时变为访客或切号也不能交付之前读到的目录。
      assertSession(context.sessionId);
      assertRemote?.();
      if (result.crossDeviceAvailable && !ports.canUseDeviceLink()) throw new Error('PERMISSION_DENIED');
      return result;
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      let remoteInvalidated = false;
      if (assertRemote) {
        try {
          assertRemote();
        } catch {
          remoteInvalidated = true;
        }
      }
      if (
        remoteInvalidated
        || ports.isBoundaryPending()
        || message === 'PERMISSION_DENIED'
        || message === 'History owner changed'
        || message === 'Account data is unavailable for this task'
        || message === 'Account data is unavailable for plugin-managed tasks'
        || message === 'Account changed'
        || message === 'Account data caller unavailable'
      ) {
        throw new Error('PERMISSION_DENIED');
      }
      throw error;
    }
  };
}

export function createHistoryRemoteDeps(deps: {
  listDevices(): Promise<{ devices: DeviceLinkDeviceView[] }>;
  getLocalDeviceId?(): string | null;
  captureAccess(): () => void;
  invoke(
    deviceId: string,
    channel: string,
    args: unknown[],
    options?: { preSend?: () => void },
  ): Promise<InvokeResultPayload>;
}): HistoryRemoteDeps {
  return {
    captureAccess: deps.captureAccess,
    getLocalDeviceId: deps.getLocalDeviceId,
    async listDevices() {
      const assertCurrent = deps.captureAccess();
      const { devices } = await deps.listDevices();
      assertCurrent();
      return projectHostDevices(devices).map(({ deviceId, deviceName, local, available, unavailableReason }) => ({
        deviceId, deviceName, local, available,
        ...(unavailableReason ? { unavailableReason } : {}),
      }));
    },
    async query(deviceId, tool, args) {
      const assertCurrent = deps.captureAccess();
      try {
        const response = await deps.invoke(deviceId, DL_HISTORY_QUERY_CHANNEL, [{ tool, args }], {
          preSend: assertCurrent,
        });
        assertCurrent();
        if (!response.ok)
          return {
            ok: false,
            ...classifyRemoteHistoryError(response.error.code, response.error.message),
          };
        if (
          !response.result ||
          typeof response.result !== 'object' ||
          Array.isArray(response.result) ||
          typeof (response.result as Record<string, unknown>).ok !== 'boolean'
        ) {
          return { ok: false, errorCode: 'REMOTE_INVALID_RESPONSE' };
        }
        return response.result as Record<string, unknown>;
      } catch (error) {
        assertCurrent();
        return {
          ok: false,
          ...(error instanceof DeviceLinkError
            ? classifyRemoteHistoryError(error.code, error.message)
            : { errorCode: 'REMOTE_UNAVAILABLE' }),
        };
      }
    },
  };
}
