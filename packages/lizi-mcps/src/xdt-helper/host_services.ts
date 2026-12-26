// 改编自 Cindy v0.1.198（Apache-2.0，Copyright 2026 XD Inc.），当前桌面仅接入只读设备目录。
import type { LiziMcpSessionContext } from '../types.js';
import type { XdtHelperToolRegistry } from '../lizi_xdtHelperToolRegistry.js';
import { errorPayload, okPayload } from './_payload.js';

export interface HostDeviceEntry {
  deviceId: string;
  deviceName: string;
  local: boolean;
  online: boolean;
  available: boolean;
  unavailableReason?: 'REMOTE_DEVICE_OFFLINE' | 'REMOTE_DISABLED';
}

export interface HostDevicesResult {
  devices: HostDeviceEntry[];
  crossDeviceAvailable: boolean;
  stale?: boolean;
  partial?: boolean;
}

export interface HostServicesToolCallbacks {
  listDevices?(context: LiziMcpSessionContext): HostDevicesResult | Promise<HostDevicesResult>;
}

export function registerHostServiceTools(registry: XdtHelperToolRegistry, callbacks: HostServicesToolCallbacks,
  current: () => LiziMcpSessionContext): void {
  const listDevices = callbacks.listDevices;
  if (!listDevices) return;
  registry.register({
    name: 'host_devices',
    category: 'discovery',
    description: '只读列出同账号的 OLUME 电脑和可用状态。本机标识为 local。available 表示可远控。stale 表示缓存过期，partial 表示目录可能不完整。仅对支持跨机调用的工具使用返回的 deviceId。',
    inputShape: {},
    handler: async () => {
      const context = current();
      if (context.remoteHostId || !context.sessionId) {
        return errorPayload('CAPABILITY_NOT_AVAILABLE', '此设备发现接口仅支持执行电脑上的本机任务。');
      }
      try {
        const result = await listDevices(context);
        return okPayload({ ...result });
      } catch (error) {
        if (error instanceof Error && error.message === 'PERMISSION_DENIED') {
          return errorPayload('PERMISSION_DENIED', '当前调用无权读取同账号设备列表。');
        }
        return errorPayload('DEVICE_DISCOVERY_FAILED', '无法取得同账号设备列表，请稍后重试。');
      }
    },
  });
}
