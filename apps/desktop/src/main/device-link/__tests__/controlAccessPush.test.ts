// 适配 v206 memberAuthority.test.ts 的隔离设置目录，验证桌面本地交接提示依赖的订阅。
import { app, BrowserWindow, contextBridge, ipcRenderer } from 'electron';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, onTestFinished, vi } from 'vitest';
import { DEVICE_LINK_PUSH } from '../../../shared/deviceLinkIpc.js';

// 隔离无需启动的远端和插件服务，保留真实设置读写、广播和 preload 订阅。
vi.mock('../../contacts-sync/driver.js', () => ({}));
vi.mock('../filePeer.js', () => ({}));
vi.mock('../../authManager.js', () => ({}));
vi.mock('../providerShareRuntime.js', () => ({}));
vi.mock('../../remote-desktop/credentialHost.js', () => ({}));
vi.mock('../desktopAgentNetTransport.js', () => ({}));
vi.mock('../sharedTaskRuntime.js', () => ({}));
vi.mock('../../lifecycle.js', () => ({}));
vi.mock('../../cindy-brain/index.js', () => ({ pluginDeviceSync: { invalidatePeer: vi.fn() } }));
vi.mock('../../plugin-oauth/runtime.js', () => ({ invalidatePluginOauth: vi.fn() }));
vi.mock('../dispatch.js', () => ({
  forgetControllerInvokeState: vi.fn(), handleControllerOffline: vi.fn(), purgeRevokedController: vi.fn(),
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

it('待命时仍推送开关、撤权和恢复后的完整状态，交接提示取消订阅后不再收到事件', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'control-push-'));
  vi.spyOn(app, 'getPath').mockReturnValue(directory);
  onTestFinished(() => {
    vi.restoreAllMocks();
    rmSync(directory, { recursive: true, force: true });
  });
  const win = new BrowserWindow();
  vi.spyOn(BrowserWindow, 'getAllWindows').mockReturnValue([win]);
  vi.spyOn(win.webContents, 'send').mockImplementation((channel, ...args) => {
    ipcRenderer.emit(channel, {}, ...args);
  });
  vi.spyOn(ipcRenderer, 'sendSync').mockImplementation(channel =>
    channel === 'get-app-display-version-info' ? { display: 'test', detail: 'test' } : null,
  );
  const expose = vi.spyOn(contextBridge, 'exposeInMainWorld');
  await import('../../../preload/preload.js');
  const api = expose.mock.calls.find(([key]) => key === 'electronAPI')?.[1] as Window['electronAPI'];
  const receive = vi.fn();
  const unsubscribe = api.deviceLink.onControlEnabledChanged!(receive);
  const { setRemoteControlEnabled, revokeController, restoreController } = await import('../index.js');
  await setRemoteControlEnabled(true);
  await revokeController('peer');
  await setRemoteControlEnabled(false);
  await restoreController('peer');
  expect(receive.mock.calls.map(([state]) => state)).toEqual([
    { remoteControlEnabled: true, revokedControllers: [] },
    { remoteControlEnabled: true, revokedControllers: ['peer'] },
    { remoteControlEnabled: false, revokedControllers: ['peer'] },
    { remoteControlEnabled: false, revokedControllers: [] },
  ]);
  unsubscribe();
  expect(ipcRenderer.listenerCount(DEVICE_LINK_PUSH.CONTROL_ENABLED_CHANGED)).toBe(0);
  await setRemoteControlEnabled(true);
  expect(receive).toHaveBeenCalledTimes(4);
});
