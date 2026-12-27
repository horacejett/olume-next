// Copyright 2026 XD Inc. Apache-2.0。适配 v0.1.206 bootstrap-electron.ts 中的
// installHostClientMode 和连接撤销。此为隔离进程唯一主窗口，不复用普通桌面的账号及服务。
import { Socket } from 'node:net';
import { join } from 'node:path';
import { app, BrowserWindow, nativeTheme, session } from 'electron';
import { createAttachedThemeModeArgument } from '../shared/windowBackdrop.js';
import { HOST_CLIENT_CONNECT, HOST_CLIENT_CONNECTION, HOST_CLIENT_PRESENTED } from '../shared/hostClientWindow.js';
import { setHostClientMode } from './host-client-mode.js';
import { registerHostIpcProxies } from './host-ipc-proxy.js';
import { openAttachedSession, receiveHostHandoff } from './hostClientHandoff.js';
import type { HostClientStartup } from './hostClientStartup.js';
import { createDesktopReadyInitializer } from './desktopStartupLifecycle.js';
import { markAppContentWindow } from './windowFocusClassifier.js';
import { installContentSecurityPolicy } from './security/csp.js';
import { assertTrustedAppRendererEvent, isTrustedAppRendererWindow } from './security/trustedAppRenderer.js';
import { readWindowThemeSnapshot } from './window-theme-mode-store.js';
import { throwIpcError } from './utils/ipcValidate.js';

export async function startHostClient(startup: HostClientStartup): Promise<void> {
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) throw new Error('隔离桌面只允许本地构建');
  const pipe = new Socket({ fd: 3, readable: true, writable: true });
  const { lifetime, layout, parent } = startup;
  let win: BrowserWindow | undefined;
  let binding: Awaited<ReturnType<typeof registerHostIpcProxies>> | undefined;
  let presented = false;

  function revoke() {
    lifetime.abort();
    binding?.revoke();
    setHostClientMode(false);
  }
  function close() {
    revoke();
    app.quit();
  }
  function offline() {
    if (lifetime.signal.aborted) return;
    revoke();
    if (!win || !presented || !isTrustedAppRendererWindow(win)) return close();
    win.webContents.send(HOST_CLIENT_CONNECTION, { status: 'disconnected' });
    if (pipe.writable) pipe.write('disconnected\n');
  }
  app.once('before-quit', revoke);
  app.once('window-all-closed', close);
  const message = await receiveHostHandoff(pipe, offline, close);
  const connected = () => !pipe.destroyed && !pipe.readableEnded && process.ppid === parent;
  const { session: host, allowQueueEdits, startupResumeConfirmation } = await openAttachedSession(startup, message, connected);

  const initialize = createDesktopReadyInitializer(app, connected, async () => {
    host.assertCurrent();
    setHostClientMode(true);
    const chrome = session.defaultSession;
    installContentSecurityPolicy(chrome, { isDev: false, devServerOrigin: null, hostClient: true });
    chrome.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    chrome.setPermissionCheckHandler(() => false);
    chrome.on('will-download', event => event.preventDefault());
    chrome.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
      (_request, done) => done({ cancel: true }));

    const theme = readWindowThemeSnapshot(layout);
    const dark = theme.mode === 'dark' || (theme.mode === 'system' && nativeTheme.shouldUseDarkColors);
    // 复用 resource-usage-window/window.ts 的窗口安全选项。作为独立进程的主窗口，
    // 关闭即释放管道及授权，不保留可再次唤醒的旧 WebContents。
    const window = new BrowserWindow({
      title: 'OLUME', width: 900, height: 610, minWidth: 590, minHeight: 440, show: false,
      backgroundColor: dark ? '#1f1f1e' : '#f8f8f6',
      webPreferences: {
        additionalArguments: theme.attachedMode ? [createAttachedThemeModeArgument(theme.attachedMode)] : [],
        preload: join(__dirname, 'hostClientPreload.js'),
        sandbox: true, contextIsolation: true, nodeIntegration: false,
        nodeIntegrationInSubFrames: false, nodeIntegrationInWorker: false,
        webSecurity: true, allowRunningInsecureContent: false, experimentalFeatures: false,
        plugins: false, navigateOnDragDrop: false, spellcheck: false, webviewTag: false, devTools: false,
      },
    });
    win = window;
    markAppContentWindow(window);
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', event => event.preventDefault());
    contents.on('will-attach-webview', event => event.preventDefault());
    contents.once('render-process-gone', close);
    contents.once('preload-error', close);
    let connecting = false;
    contents.ipc.handle(HOST_CLIENT_CONNECT, async event => {
      assertTrustedAppRendererEvent(event);
      if (event.sender !== contents || connecting || lifetime.signal.aborted) {
        throwIpcError('PERMISSION_DENIED', '该窗口不能再次接入');
      }
      connecting = true;
      try {
        // 首次已提交的主文档主动握手。此前没有安装任何全局业务 handler。
        binding = await registerHostIpcProxies(contents, host, { allowQueueEdits, startupResumeConfirmation }, offline);
        host.assertCurrent();
        return { mode: dark ? 'dark' : 'light', allowQueueEdits };
      } catch {
        offline();
        throwIpcError('CONNECTION_FAILED', '隔离 Host 接入失败');
      }
    });
    contents.ipc.on(HOST_CLIENT_PRESENTED, (event, loaded: unknown) => {
      if (presented || lifetime.signal.aborted || event.sender !== contents) return;
      try {
        assertTrustedAppRendererEvent(event);
        if (loaded !== true || !binding) return close();
        host.assertCurrent();
        presented = true;
        window.show();
        pipe.write('ready\n');
      } catch { offline(); }
    });
    // 首次导航后禁止重载复用旧身份。失联时保留离线页，不能重放请求或打开本地库。
    contents.once('did-navigate', () => {
      contents.on('did-start-navigation', details => {
        if (details.isMainFrame && !details.isSameDocument) close();
      });
    });
    await window.loadFile(join(__dirname, '../renderer/' + MAIN_WINDOW_VITE_NAME + '/index.html'));
  });
  await initialize();
}
