// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SHARED_TASK_HOST_CHANNEL, sharedTaskHostPeer } from '@cindy/device-link';
import { canArchiveUnsharedTask } from '../taskArchiveSharing';

const local = { id: 'same' };
const remote = { ...local, deviceLinkDeviceId: 'studio' };
const host = vi.fn();
const invoke = vi.fn();

beforeEach(() => {
  vi.stubGlobal('electronAPI', { sharedTask: { host }, deviceLink: { invoke } });
});
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it('纯本地账号不依赖云端共享服务，切号中、错设备和访客不发查询', async () => {
  expect(await canArchiveUnsharedTask(local, 'local')).toBe(true);
  expect(await canArchiveUnsharedTask(local, 'signed-out')).toBe(false);
  expect(await canArchiveUnsharedTask(remote, 'local')).toBe(false);
  expect(await canArchiveUnsharedTask({
    ...local, deviceLinkDeviceId: sharedTaskHostPeer('shared', 'host'),
  }, 'cloud')).toBe(false);
  expect(host).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
});

it('侧栏未挂载时同名任务只查所在设备，不能归档本人正在共享的任务', async () => {
  host.mockResolvedValue({ available: false, detail: null });
  invoke.mockResolvedValue({ available: true, detail: { sessionId: 'same', status: 'active' } });
  expect(await canArchiveUnsharedTask(remote, 'cloud')).toBe(false);
  expect(invoke).toHaveBeenCalledExactlyOnceWith('studio', SHARED_TASK_HOST_CHANNEL, [{ action: 'state', sessionId: 'same' }]);
  expect(host).not.toHaveBeenCalled();
  expect(await canArchiveUnsharedTask(local, 'cloud')).toBe(true);
  expect(host).toHaveBeenCalledExactlyOnceWith({ action: 'state', sessionId: 'same' });
});

it.each([
  [{ available: true, detail: { sessionId: 'same', status: 'active' } }, false],
  [{ available: true, detail: { sessionId: 'same', status: 'closed' } }, true],
  [{ available: true, detail: { sessionId: 'other', status: 'closed' } }, false],
  [{ available: true, detail: null }, true],
  [{ available: true }, false],
  [null, false],
] as const)('检查共享返回值 %j', async (response, allowed) => {
  host.mockResolvedValue(response);
  expect(await canArchiveUnsharedTask(local, 'cloud')).toBe(allowed);
});

it.each([
  ['UNSUPPORTED_CAPABILITY', true],
  ['DEVICE_LINK_CHANNEL_NOT_ALLOWED', true],
  ['DEVICE_LINK_NOT_CONNECTED', false],
  ['PERMISSION_DENIED', false],
  ['DEVICE_LINK_TIMEOUT', false],
])('只兼容明确缺失共享能力的旧设备，忽略错误正文 %s', async (code, allowed) => {
  invoke.mockRejectedValue(new Error('[' + code + '] UNSUPPORTED_CAPABILITY'));
  expect(await canArchiveUnsharedTask(remote, 'cloud')).toBe(allowed);
});
