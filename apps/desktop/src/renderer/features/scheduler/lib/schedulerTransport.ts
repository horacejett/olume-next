// 同步自 makecindy/cindy v0.1.206，Apache-2.0。这里只使用按设备列出任务的接口。
import type { Schedule } from '@cindy/maker-scheduler';

async function routeDeviceCall<T>(
  deviceId: string | null | undefined,
  localCall: () => Promise<T>,
  channel: string,
  args: unknown[] = [],
): Promise<T> {
  if (!deviceId) return localCall();
  const invoke = window.electronAPI?.deviceLink?.invoke;
  if (!invoke) {
    throw new Error('Device Link is unavailable');
  }
  return (await invoke(deviceId, channel, args)) as T;
}

export interface ListSchedulesOptions {
  summaryOnly?: boolean;
}

export async function listSchedulesOnDevice(
  deviceId: string | null | undefined,
  options?: ListSchedulesOptions,
): Promise<Schedule[]> {
  const raw = await routeDeviceCall<unknown>(
    deviceId,
    () => window.electronAPI.maker.schedule.list(),
    'maker:schedule:list',
    options ? [null, options] : [],
  );
  return Array.isArray(raw) ? (raw as Schedule[]) : [];
}
