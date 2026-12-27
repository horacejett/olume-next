// OLUME 修改：复用上游深链行为用例，接受独立协议并拒绝旧协议（2026-10-28）。
/**
 * deepLink: argv / URL 解析、pending handoff 与 OS 协议注册边界单测。
 *
 * 覆盖解析、脱敏和 mock Electron 下的主窗口交接；
 * 端到端“点链接 / 右键唤起”需要 packaged build 手验，本单测不涵盖。
 */

import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { app, type BrowserWindow } from 'electron';
import { previewProviderImport } from '../provider-import/providerImport';
import { registerWindowsDeepLinkName } from '../deepLinkWindowsRegistration';
import { DEEP_LINK_SCHEMES } from '../../shared/deepLinkSchemes';
import { beginAppSessionBoundary, commitVolatileAppSession } from '../appSessionState';
import { markAppContentWindow } from '../windowFocusClassifier';

// 解析和主窗口交接使用合成 Electron 对象，不初始化真实 app 或注册系统协议。
vi.mock('electron', () => ({
  app: { get isPackaged() { return false; }, focus: vi.fn(), setAsDefaultProtocolClient: vi.fn() },
  BrowserWindow: class {},
}));
vi.mock('../deepLinkWindowsRegistration', () => ({ registerWindowsDeepLinkName: vi.fn() }));
vi.mock('../maker-host/override-settings-file.js', () => ({
  createOverrideSettingsFile: () => ({ read: () => ({ activeMode: 'signed-out' }) }),
}));

// logger 依赖 electron-log + app path, 在测试里要么 mock 要么吞日志。给个 noop logger。
const logs = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('../logger', () => ({ createLogger: () => logs }));

import { vi } from 'vitest';
import {
  parseDeepLink,
  buildFocusDeepLink,
  buildProjectDeepLink,
  buildSessionDeepLink,
  buildHistorySessionDeepLink,
  buildSessionMessageDeepLink,
  findDeepLinkInArgv,
  redactConsumedDeepLinkInArgv,
  findOpenFolderInArgv,
  findOpenShareFileInArgv,
  DEEP_LINK_PROTOCOL,
  OPEN_FOLDER_FLAG,
  OPEN_SHARE_FILE_FLAG,
  focusMainWindow,
  handleIncomingDeepLink,
  openReadyMainWindowSession,
  openMainWindowVoiceSettings,
  openMainWindowChatMessage,
  setDeepLinkMainWindow,
  takePendingDeepLink,
  takePendingDeepLinkFromRenderer,
  registerDeepLinkProtocol,
} from '../deepLink';

describe('OS deep-link registration', () => {
  const defaultAppDescriptor = Object.getOwnPropertyDescriptor(process, 'defaultApp');
  beforeEach(() => {
    vi.mocked(app.setAsDefaultProtocolClient).mockReset();
    vi.mocked(registerWindowsDeepLinkName).mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    if (defaultAppDescriptor) Object.defineProperty(process, 'defaultApp', defaultAppDescriptor);
    else Reflect.deleteProperty(process, 'defaultApp');
  });

  // Regression: starting an unpackaged checkout replaced the installed client's OS
  // handler, even after dev exited. Existing parser/handoff tests never called this
  // startup entry. The fake models persistent OS ownership without touching the host.
  it.each([true, undefined])('preserves installed handlers in dev (defaultApp=%s)', defaultApp => {
    Object.defineProperty(process, 'defaultApp', { value: defaultApp, configurable: true });
    const handlers = new Map(DEEP_LINK_SCHEMES.map(scheme => [scheme, 'installed-client']));
    vi.mocked(app.setAsDefaultProtocolClient).mockImplementation(scheme => {
      handlers.set(scheme, 'stock-electron');
      return true;
    });

    registerDeepLinkProtocol();

    expect([...handlers.values()]).toEqual(DEEP_LINK_SCHEMES.map(() => 'installed-client'));
    expect(app.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    expect(registerWindowsDeepLinkName).not.toHaveBeenCalled();
  });

  it('registers every supported scheme for packaged clients without a dev launch command', () => {
    vi.spyOn(app, 'isPackaged', 'get').mockReturnValue(true);
    vi.mocked(app.setAsDefaultProtocolClient).mockReturnValue(true);

    registerDeepLinkProtocol();

    expect(vi.mocked(app.setAsDefaultProtocolClient).mock.calls).toEqual(DEEP_LINK_SCHEMES.map(scheme => [scheme]));
    expect(vi.mocked(registerWindowsDeepLinkName).mock.calls).toEqual(DEEP_LINK_SCHEMES.map(scheme => [scheme]));
  });

  it('does not write a Windows display name for a scheme whose registration failed', () => {
    vi.spyOn(app, 'isPackaged', 'get').mockReturnValue(true);
    vi.mocked(app.setAsDefaultProtocolClient).mockImplementation(scheme => scheme !== DEEP_LINK_SCHEMES[0]);

    registerDeepLinkProtocol();

    expect(vi.mocked(app.setAsDefaultProtocolClient).mock.calls).toEqual(DEEP_LINK_SCHEMES.map(scheme => [scheme]));
    expect(vi.mocked(registerWindowsDeepLinkName).mock.calls).toEqual(DEEP_LINK_SCHEMES.slice(1).map(scheme => [scheme]));
  });
});

function providerImportUrl(scheme: 'olume-next' | 'cindy' | 'xdt-maker'): string {
  const payload = {
    kind: 'custom',
    name: 'Deep Link Import',
    auth: { method: 'apiKey', apiKey: 'sk-must-stay-in-main' },
    endpoints: [
      {
        protocol: 'openai-chat',
        baseUrl: 'https://api.example.test/v1',
        models: ['demo-model'],
      },
    ],
  };
  return `${scheme}://provider/import?v=1&data=${Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')}`;
}

describe('chat invitation handoff', () => {
  const token = 'synthetic-invitation-'.padEnd(43, 'a');
  const link = `olume-next://chat-invite/${token}`;
  it('keeps the invitation for the main frame when secondary windows or subframes try to take it', () => {
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink(link, 'open-url');
    const sender = { mainFrame: {} } as BrowserWindow['webContents'];
    const secondary = { mainFrame: {} } as BrowserWindow['webContents'];
    const event = { sender, senderFrame: sender.mainFrame };
    expect(takePendingDeepLinkFromRenderer(event)).toBeNull();
    const isDestroyed = vi.fn(() => false);
    setDeepLinkMainWindow({ isDestroyed, webContents: sender } as unknown as BrowserWindow);
    expect(takePendingDeepLinkFromRenderer({ sender: secondary, senderFrame: secondary.mainFrame })).toBeNull();
    expect(takePendingDeepLinkFromRenderer({ sender, senderFrame: secondary.mainFrame })).toBeNull();
    expect(takePendingDeepLinkFromRenderer({ sender, senderFrame: null })).toBeNull();
    isDestroyed.mockReturnValue(true);
    expect(takePendingDeepLinkFromRenderer(event)).toBeNull();
    isDestroyed.mockReturnValue(false);
    expect(takePendingDeepLinkFromRenderer(event)).toEqual({ type: 'chat-invite', token });
    expect(takePendingDeepLinkFromRenderer(event)).toBeNull();
    setDeepLinkMainWindow(null);
  });
  it('recognizes the existing generated link and rejects ambiguous targets', () => {
    expect(parseDeepLink(link)).toEqual({ type: 'chat-invite', token });
    expect(parseDeepLink(link.replace('olume-next:', 'cindy:'))).toBeNull();
    expect(parseDeepLink(link.replace('olume-next:', 'xdt-maker:'))).toBeNull();
    // A damaged invitation never yields a token, but the click is reported instead of ignored.
    for (const value of [link + '/extra', link + '?token=other', link + '#secret', link + 'a', link.slice(0, -1), 'olume-next://chat-invite/']) {
      expect(parseDeepLink(value)).toEqual({ type: 'chat-invite-malformed' });
    }
    expect(parseDeepLink('olume-next://chat-invite')).toBeNull();
  });
  it('queues one malformed-link notice behind valid invitations without logging the link', () => {
    setDeepLinkMainWindow(null);
    const damaged = link.slice(0, -3);
    handleIncomingDeepLink(damaged, 'open-url');
    handleIncomingDeepLink(link, 'open-url');
    handleIncomingDeepLink(damaged + 'x', 'second-instance');
    handleIncomingDeepLink('olume-next://session/ordinary-task', 'open-url');
    expect(takePendingDeepLink()).toEqual({ type: 'chat-invite-malformed' });
    expect(takePendingDeepLink()).toEqual({ type: 'chat-invite', token });
    expect(takePendingDeepLink()).toEqual({ type: 'session', id: 'ordinary-task' });
    expect(takePendingDeepLink()).toBeNull();
    expect(JSON.stringify(Object.values(logs).map(log => log.mock.calls))).not.toContain(damaged.slice('olume-next://chat-invite/'.length));
  });
  it.each(['open-url', 'cold-start-argv', 'second-instance'])('retains %s through login focus and unrelated navigation', source => {
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink(link, source);
    handleIncomingDeepLink(link, source);
    handleIncomingDeepLink('olume-next://focus/desktop-login', 'open-url');
    handleIncomingDeepLink('olume-next://session/ordinary-task', source);
    expect(takePendingDeepLink()).toEqual({ type: 'chat-invite', token });
    expect(takePendingDeepLink()).toEqual({ type: 'session', id: 'ordinary-task' });
    expect(takePendingDeepLink()).toBeNull();
    expect(JSON.stringify(Object.values(logs).map(log => log.mock.calls))).not.toContain(token);
  });
  it('retains invitations while a loaded login page has no consumer, and redacts all argv copies', () => {
    const send = vi.fn();
    setDeepLinkMainWindow({ isDestroyed: () => false, isMinimized: () => false,
      isVisible: () => true, isAlwaysOnTop: () => true, setAlwaysOnTop: vi.fn(), moveTop: vi.fn(), focus: vi.fn(),
      webContents: { isLoading: () => false, send } } as unknown as BrowserWindow);
    handleIncomingDeepLink(link, 'open-url');
    expect(send).toHaveBeenCalledWith('deep-link:navigate', { type: 'chat-invite', token });
    expect(takePendingDeepLink()).toEqual({ type: 'chat-invite', token });
    expect(takePendingDeepLink()).toBeNull();
    const argv = ['cindy.exe', link, 'olume-next://chat-invite/invalid-secret'];
    expect(findDeepLinkInArgv(['cindy.exe', link])).toBe(link);
    redactConsumedDeepLinkInArgv(argv);
    expect(argv).toEqual(['cindy.exe', 'olume-next://consumed', 'olume-next://consumed']);
    setDeepLinkMainWindow(null);
  });
});

describe('shared task invitation handoff', () => {
  it('buffers until the authenticated renderer takes it, without logging the secret', () => {
    const invitation = 'A'.repeat(43);
    const url = 'olume-next://shared-task/join?invitation=' + invitation + '&server=https%3A%2F%2Frelay.example.test';
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink(url, 'test');
    expect(takePendingDeepLink()).toEqual({ type: 'shared-task-join', invitation, server: 'https://relay.example.test' });
    expect(takePendingDeepLink()).toBeNull();
    expect(JSON.stringify(Object.values(logs).map(log => log.mock.calls))).not.toContain(invitation);
    const argv = ['cindy.exe', url, 'olume-next://shared-task/join?invitation=invalid-secret'];
    redactConsumedDeepLinkInArgv(argv, url);
    expect(argv.join(' ')).not.toContain(invitation);
    expect(argv.join(' ')).not.toContain('invalid-secret');
  });
  it('rejects malformed and duplicate invitation fields', () => {
    const url = 'olume-next://shared-task/join?invitation=' + 'A'.repeat(43) + '&server=https%3A%2F%2Frelay.example.test';
    expect(parseDeepLink(url + '&invitation=' + 'B'.repeat(43))).toBeNull();
    expect(parseDeepLink(url.replace('https%3A%2F%2Frelay.example.test', 'javascript%3Aalert(1)'))).toBeNull();
  });
});

describe('user-initiated main-window focus', () => {
  it('activates and raises the target window before focusing on Windows', () => {
    const calls: string[] = [];
    const mainWindow = {
      isDestroyed: () => false,
      isVisible: () => false,
      isMinimized: () => true,
      show: vi.fn(() => calls.push('show')),
      restore: vi.fn(() => calls.push('restore')),
      moveTop: vi.fn(() => calls.push('moveTop')),
      focus: vi.fn(() => calls.push('window.focus')),
    };
    vi.mocked(app.focus).mockImplementation(() => calls.push('app.focus'));
    setDeepLinkMainWindow(mainWindow as unknown as BrowserWindow);

    expect(focusMainWindow('win32')).toBe(true);

    expect(calls).toEqual(['show', 'restore', 'app.focus', 'moveTop', 'window.focus']);
    setDeepLinkMainWindow(null);
  });
});

describe('MCP 任务打开', () => {
  const url = 'http://localhost:5173';
  beforeEach(() => {
    vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', url);
    vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main_window');
    commitVolatileAppSession('cloud', 'owner-a');
  });

  afterEach(() => {
    setDeepLinkMainWindow(null);
    commitVolatileAppSession('signed-out');
    vi.unstubAllGlobals();
  });

  function createWindow() {
    const webContents = {
      mainFrame: { url, parent: null },
      isDestroyed: vi.fn(() => false),
      isCrashed: vi.fn(() => false),
      isLoading: vi.fn(() => false),
      send: vi.fn(),
    };
    const focus = vi.fn();
    const win = {
      isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
      focus, moveTop: vi.fn(), setAlwaysOnTop: vi.fn(), webContents,
    } as unknown as BrowserWindow;
    markAppContentWindow(win);
    setDeepLinkMainWindow(win);
    const mount = () => takePendingDeepLinkFromRenderer({
      sender: win.webContents, senderFrame: win.webContents.mainFrame,
    });
    return { focus, webContents, mount };
  }

  it('只向已订阅导航的主窗口发一次，聚焦后再次核对任务授权', () => {
    const { focus, webContents, mount } = createWindow();
    const guard = vi.fn();
    expect(openReadyMainWindowSession('task', guard)).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(mount()).toBeNull();
    guard.mockClear();
    expect(openReadyMainWindowSession('task', guard)).toBe(true);
    expect(guard).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenCalledOnce();
    expect(webContents.send).toHaveBeenCalledExactlyOnceWith('deep-link:navigate', { type: 'session', id: 'task' });
    expect(takePendingDeepLink()).toBeNull();
  });

  it('远程任务保留已核验的来源，仅在当前页面授权有效时投递，不排队', () => {
    const { mount, webContents } = createWindow();
    const guard = vi.fn();
    expect(openReadyMainWindowSession('same', guard, 'studio')).toBe(false);
    expect(mount()).toBeNull();
    expect(openReadyMainWindowSession('same', guard, 'studio')).toBe(true);
    expect(guard).toHaveBeenCalledTimes(2);
    expect(webContents.send).toHaveBeenCalledExactlyOnceWith('deep-link:navigate', {
      type: 'session', id: 'same', deviceId: 'studio',
    });
    expect(takePendingDeepLink()).toBeNull();
  });

  it('保留会话窗口支持的 256 字符设备 ID', () => {
    const deviceId = 'x'.repeat(256);
    expect(parseDeepLink(buildSessionDeepLink('task', { deviceId }))).toEqual({ type: 'session', id: 'task', deviceId });
  });

  it.each(['', 'other::self', ' studio', 'local', 'all', 'x'.repeat(257)])('远程来源无效时不聚焦或打开同名本机任务 %#', deviceId => {
    const { mount, webContents, focus } = createWindow();
    mount();
    expect(openReadyMainWindowSession('same', vi.fn(), deviceId)).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(webContents.send).not.toHaveBeenCalled();
    expect(takePendingDeepLink()).toBeNull();
  });

  it.each(['.', '..', 'boot', 'new', 'NEW-dialogue', 'scheduled'])('远程任务不能打开保留路径 %s', sessionId => {
    const { mount, webContents } = createWindow();
    mount();
    expect(openReadyMainWindowSession(sessionId, vi.fn(), 'studio')).toBe(false);
    expect(webContents.send).not.toHaveBeenCalled();
  });

  it('窗口缺失或未就绪时不缓存 MCP 请求，也不覆盖外部深链', () => {
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink('olume-next://session/external-task', 'open-url');
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    const { mount, webContents, focus } = createWindow();
    expect(mount()).toEqual({ type: 'session', id: 'external-task' });
    for (const unavailable of [webContents.isLoading, webContents.isDestroyed, webContents.isCrashed]) {
      unavailable.mockReturnValueOnce(true);
      expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    }
    webContents.mainFrame.url = 'https://outside.invalid/';
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    Object.defineProperty(webContents.mainFrame, 'url', { get() { throw new Error('Render frame was disposed'); } });
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(webContents.send).not.toHaveBeenCalled();
    expect(takePendingDeepLink()).toBeNull();
  });

  it('切换中或已切换账号时拒绝旧页面，等新页面订阅后才能重试', () => {
    const { mount, webContents, focus } = createWindow();
    mount();
    const release = beginAppSessionBoundary();
    try {
      expect(openReadyMainWindowSession('old', vi.fn())).toBe(false);
    } finally {
      release();
    }
    commitVolatileAppSession('signed-out');
    expect(mount()).toBeNull();
    expect(openReadyMainWindowSession('old', vi.fn())).toBe(false);
    commitVolatileAppSession('cloud', 'owner-b');
    expect(openReadyMainWindowSession('new', vi.fn())).toBe(false);
    expect(focus).not.toHaveBeenCalled();
    expect(mount()).toBeNull();
    expect(openReadyMainWindowSession('new', vi.fn())).toBe(true);
    expect(webContents.send).toHaveBeenCalledExactlyOnceWith('deep-link:navigate', { type: 'session', id: 'new' });
  });

  it('聚焦时账号代次变化、主页面重载或授权失效都不发送', () => {
    const { mount, webContents, focus } = createWindow();
    mount();
    focus.mockImplementationOnce(() => commitVolatileAppSession('cloud', 'owner-a', true));
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    focus.mockImplementationOnce(() => { webContents.mainFrame = { url, parent: null }; });
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    expect(mount()).toBeNull();
    const guard = vi.fn<() => void>(() => { throw new Error('expired'); }).mockImplementationOnce(() => undefined);
    expect(() => openReadyMainWindowSession('task', guard)).toThrow('expired');
    expect(webContents.send).not.toHaveBeenCalled();
    expect(takePendingDeepLink()).toBeNull();
  });

  it('窗口关闭或发送失败时不交给后来的主窗口', () => {
    const { focus, webContents, mount } = createWindow();
    mount();
    webContents.send.mockImplementationOnce(() => { throw new Error('closed'); });
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    const next = createWindow();
    expect(next.mount()).toBeNull();
    next.focus.mockImplementationOnce(() => setDeepLinkMainWindow(null));
    expect(openReadyMainWindowSession('task', vi.fn())).toBe(false);
    expect(focus).toHaveBeenCalledOnce();
    expect(next.webContents.send).not.toHaveBeenCalled();
    expect(takePendingDeepLink()).toBeNull();
  });
});

describe('internal main-window navigation', () => {
  it('focuses the main window and routes voice settings to the requested tab', () => {
    const send = vi.fn();
    const mainWindow = {
      isDestroyed: () => false,
      isVisible: () => false,
      isMinimized: () => true,
      show: vi.fn(),
      restore: vi.fn(),
      moveTop: vi.fn(),
      focus: vi.fn(),
      setAlwaysOnTop: vi.fn(),
      webContents: {
        isLoading: () => false,
        send,
      },
    };
    setDeepLinkMainWindow(mainWindow as unknown as BrowserWindow);

    openMainWindowVoiceSettings('providers');

    expect(mainWindow.show).toHaveBeenCalledOnce();
    expect(mainWindow.restore).toHaveBeenCalledOnce();
    expect(mainWindow.focus).toHaveBeenCalledOnce();
    if (process.platform === 'win32') {
      expect(mainWindow.moveTop).toHaveBeenCalledOnce();
      expect(mainWindow.setAlwaysOnTop).not.toHaveBeenCalled();
    } else {
      expect(mainWindow.setAlwaysOnTop).toHaveBeenNthCalledWith(1, true);
      expect(mainWindow.setAlwaysOnTop).toHaveBeenNthCalledWith(2, false);
    }
    expect(send).toHaveBeenCalledWith('deep-link:navigate', {
      type: 'settings',
      tab: 'providers',
    });
    setDeepLinkMainWindow(null);
  });
});

describe('收件箱任务链接', () => {
  it.each([
    ['task/一', 'host', 'task/一', 'host'],
    ['local::task', 'host', 'task', 'host'],
    ['other::task', 'host', 'task', 'other'],
  ])('任务 %s 的链接固定到来源设备', (key, localDeviceId, sessionId, deviceId) => {
    const url = buildHistorySessionDeepLink(key, localDeviceId);
    expect(url.startsWith('olume-next://session/')).toBe(true);
    expect(parseDeepLink(url)).toEqual({ type: 'session', id: sessionId, deviceId });
    expect(new URL(url).searchParams.get('device')).toBe(deviceId);
    expect(url).not.toContain('::');
  });

  it('任务标识中的标点和查询字符不会改变链接中的设备或生成消息锚点', () => {
    const id = "一.(a)!*'?device=else#message=2";
    const url = buildHistorySessionDeepLink('other::' + id, 'host');
    expect(parseDeepLink(url)).toEqual({ type: 'session', id, deviceId: 'other' });
    expect([...new URL(url).searchParams]).toEqual([['device', 'other']]);
    expect(url).not.toMatch(/[.!'()*]/);
  });

  it.each(['', '::task', 'local::', 'host::  ', 'host::other::task'])('拒绝缺失或歧义的任务标识 %s', key => {
    expect(() => buildHistorySessionDeepLink(key, 'host')).toThrow('无效的收件箱任务标识');
  });

  it('本机标识缺失时不生成无归属链接', () => {
    expect(() => buildHistorySessionDeepLink('local::task', '')).toThrow('无效的收件箱任务标识');
  });
});

describe('parseDeepLink', () => {
  it('parses session payload', () => {
    expect(parseDeepLink('olume-next://session/abc-123')).toEqual({
      type: 'session',
      id: 'abc-123',
    });
  });

  // islandEntryId 只由主进程的灵动岛点击写入;外部链接不能冒充一次点击去处置提醒。
  it('never derives an Agent Island click id from an external link', () => {
    expect(parseDeepLink('olume-next://session/abc-123?islandEntryId=1')).toEqual({
      type: 'session',
      id: 'abc-123',
    });
  });

  it('parses project payload with URL-encoded workingDir', () => {
    const encoded = encodeURIComponent('C:\\Some Path\\proj');
    expect(parseDeepLink(`olume-next://project/${encoded}`)).toEqual({
      type: 'project',
      workingDir: 'C:\\Some Path\\proj',
    });
  });

  it('builds project links with RFC 3986 strict encoding and round-trips (review P2)', () => {
    // encodeURIComponent 放行 `!'()*`,含裸括号 / 引号的链接会被粘贴 /
    // linkify 的文本白名单拒绝或截断——builder 必须把这五个字符也转 %XX。
    const link = buildProjectDeepLink("/tmp/foo (copy)'s*!");
    expect(link).not.toMatch(/[!'()*]/);
    expect(parseDeepLink(link)).toEqual({
      type: 'project',
      workingDir: "/tmp/foo (copy)'s*!",
    });
  });

  it('returns null for non-OLUME schemes', () => {
    expect(parseDeepLink('https://example.com')).toBeNull();
    expect(parseDeepLink('')).toBeNull();
  });

  it('returns null for unknown type', () => {
    expect(parseDeepLink('olume-next://unknown/x')).toBeNull();
  });

  it('returns null when value is empty', () => {
    expect(parseDeepLink('olume-next://session/')).toBeNull();
  });

  it('parses session payload with message anchor', () => {
    expect(parseDeepLink('olume-next://session/abc-123?message=client-9')).toEqual({
      type: 'session',
      id: 'abc-123',
      messageClientId: 'client-9',
    });
    expect(parseDeepLink(buildSessionMessageDeepLink('abc-123', 'client/9'))).toEqual({
      type: 'session',
      id: 'abc-123',
      messageClientId: 'client/9',
    });
  });

  it('设备来源与消息锚点一起回传，冷启动 argv 也保留原始来源', () => {
    const deviceId = 'dev-1';
    expect(parseDeepLink(buildSessionDeepLink('abc-123', { deviceId }))).toEqual({
      type: 'session', id: 'abc-123', deviceId,
    });
    const target = { type: 'session', id: 'abc-123', deviceId, messageClientId: 'm & 2' };
    expect(parseDeepLink(buildSessionMessageDeepLink('abc-123', 'm & 2', { deviceId }))).toEqual(target);
    const link = findDeepLinkInArgv(['OLUME.exe', '--', 'olume-next://session/abc-123?device=dev-1&message=m%20%26%202']);
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink(link!, 'cold-start-argv');
    expect(takePendingDeepLink()).toEqual(target);
    expect(takePendingDeepLink()).toBeNull();
  });

  it.each(['device', 'device=', 'device=%ZZ', 'device=all', 'device=mac&device=pc', 'device=a%3A%3Ab',
    'device=' + 'a'.repeat(257)])('不能把非法设备链接当成同名本机任务 %s', query => {
    expect(parseDeepLink('olume-next://session/same?' + query)).toBeNull();
  });

  it('ignores empty or malformed message anchor but keeps session id', () => {
    expect(parseDeepLink('olume-next://session/abc-123?message=')).toEqual({
      type: 'session',
      id: 'abc-123',
    });
    // 非法 % 序列:锚点作废,sessionId 不受拖累
    expect(parseDeepLink('olume-next://session/abc-123?message=%E4%ZZ')).toEqual({
      type: 'session',
      id: 'abc-123',
    });
    // 其它 query 参数忽略(向前兼容)
    expect(parseDeepLink('olume-next://session/abc-123?foo=bar&message=m1')).toEqual({
      type: 'session',
      id: 'abc-123',
      messageClientId: 'm1',
    });
  });

  it('keeps project query-stripping behavior unchanged', () => {
    expect(parseDeepLink('olume-next://project/dir?message=x')).toEqual({
      type: 'project',
      workingDir: 'dir',
    });
  });

  it('parses focus payload regardless of source value', () => {
    expect(parseDeepLink('olume-next://focus/google-auth')).toEqual({ type: 'focus' });
    expect(parseDeepLink(buildFocusDeepLink('google-auth'))).toEqual({ type: 'focus' });
  });

  it('returns null for focus without a source value', () => {
    expect(parseDeepLink('olume-next://focus/')).toBeNull();
  });

  it('parses settings/providers payload with and without a connect target', () => {
    expect(parseDeepLink('olume-next://settings/providers')).toEqual({
      type: 'settings',
      tab: 'providers',
    });
    expect(parseDeepLink('olume-next://settings/providers/')).toEqual({
      type: 'settings',
      tab: 'providers',
    });
    expect(parseDeepLink('olume-next://settings/providers?connect=openrouter')).toEqual({
      type: 'settings',
      tab: 'providers',
      connect: 'openrouter',
    });
    // connect 同时覆盖 provider id 与 preset id 的字符契约;其它 query 参数忽略。
    expect(parseDeepLink('olume-next://settings/providers?foo=bar&connect=Vendor_2')).toEqual({
      type: 'settings',
      tab: 'providers',
      connect: 'Vendor_2',
    });
    // 供应商预设沿用原有解析合同
    expect(parseDeepLink('olume-next://settings/providers?connect=deepseek')).toEqual({
      type: 'settings',
      tab: 'providers',
      connect: 'deepseek',
    });
  });

  it('rejects settings deep links outside the providers tab', () => {
    // voice-input 仍是主进程内部专用 payload,不开放给外部 URL 注入
    expect(parseDeepLink('olume-next://settings/voice-input')).toBeNull();
    expect(parseDeepLink('olume-next://settings/anything-else')).toBeNull();
    expect(parseDeepLink('olume-next://settings/providers/anything-else')).toBeNull();
    expect(parseDeepLink('olume-next://settings/')).toBeNull();
  });

  it('rejects settings deep links whose connect value fails the shared id whitelist', () => {
    // 深链是不可信输入:非法 connect 整条拒绝,不做"半执行"。
    expect(parseDeepLink('olume-next://settings/providers?connect=')).toBeNull();
    expect(parseDeepLink('olume-next://settings/providers?connect=a.b')).toBeNull();
    expect(parseDeepLink('olume-next://settings/providers?connect=a%20b')).toBeNull();
    expect(parseDeepLink('olume-next://settings/providers?connect=%3Cscript%3E')).toBeNull();
    expect(parseDeepLink('olume-next://settings/providers?connect=%E4%ZZ')).toBeNull();
    expect(
      parseDeepLink(`olume-next://settings/providers?connect=${'a'.repeat(129)}`),
    ).toBeNull();
  });
});

// 独立产品只认领 olume-next；旧协议保留给原应用。
describe('OLUME 独立协议', () => {
  it('parses primary-scheme olume-next:// links for every payload type', () => {
    expect(parseDeepLink('olume-next://session/abc-123')).toEqual({
      type: 'session',
      id: 'abc-123',
    });
    expect(parseDeepLink('olume-next://session/abc-123?message=client-9')).toEqual({
      type: 'session',
      id: 'abc-123',
      messageClientId: 'client-9',
    });
    expect(parseDeepLink(`olume-next://project/${encodeURIComponent('C:\\Some Path\\proj')}`)).toEqual({
      type: 'project',
      workingDir: 'C:\\Some Path\\proj',
    });
    expect(parseDeepLink('olume-next://focus/google-auth')).toEqual({ type: 'focus' });
    expect(parseDeepLink('olume-next://unknown/x')).toBeNull();
    expect(parseDeepLink('olume-next://session/')).toBeNull();
  });

  it('parses olume-next provider imports into an opaque Main-only draft id', () => {
    const result = parseDeepLink(providerImportUrl('olume-next'));
    expect(result).toEqual({
      type: 'provider-import',
      importId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(JSON.stringify(result)).not.toContain('sk-must-stay-in-main');
  });

  it('buffers only the opaque provider import id during cold start', () => {
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink(providerImportUrl('olume-next'), 'test');

    const pending = takePendingDeepLink();
    expect(pending).toEqual({
      type: 'provider-import',
      importId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });
    expect(JSON.stringify(pending)).not.toContain('sk-must-stay-in-main');
    expect(takePendingDeepLink()).toBeNull();
  });

  it('retains an import on a loaded login page until MainLayout takes it, only once', () => {
    const send = vi.fn();
    const win = {
      isDestroyed: () => false, isVisible: () => true, isMinimized: () => false,
      focus: vi.fn(), moveTop: vi.fn(), setAlwaysOnTop: vi.fn(),
      webContents: { isLoading: () => false, send },
    };
    setDeepLinkMainWindow(win as unknown as BrowserWindow);
    try {
      handleIncomingDeepLink(providerImportUrl('olume-next'), 'test');
      const first = send.mock.calls[0]![1];
      handleIncomingDeepLink(providerImportUrl('olume-next'), 'test');
      const last = send.mock.calls[1]![1];
      expect(() => previewProviderImport(first.importId, { dataOwnerId: null, generation: 0 }, [])).toThrow();
      expect(takePendingDeepLink()).toEqual(last);
      // Whichever wins (mount pull or push wake-up), the other sees no import.
      expect(takePendingDeepLink()).toBeNull();
      expect(JSON.stringify(send.mock.calls)).not.toContain('sk-must-stay-in-main');
    } finally {
      setDeepLinkMainWindow(null);
    }
  });

  it('rejects malformed provider import paths and repeated parameters', () => {
    const valid = providerImportUrl('olume-next');
    expect(parseDeepLink(valid.replace('provider/import', 'providers/import'))).toBeNull();
    expect(parseDeepLink(`${valid}&data=duplicate`)).toBeNull();
  });

  it('generates all builders with the primary olume-next:// scheme', () => {
    expect(DEEP_LINK_PROTOCOL).toBe('olume-next');
    expect(buildSessionDeepLink('abc-123')).toBe('olume-next://session/abc-123');
    expect(buildSessionMessageDeepLink('abc-123', 'm1')).toBe(
      'olume-next://session/abc-123?message=m1',
    );
    expect(buildProjectDeepLink('/tmp/x')).toBe('olume-next://project/%2Ftmp%2Fx');
    expect(buildFocusDeepLink('google-auth')).toBe('olume-next://focus/google-auth');
  });
});

describe('findDeepLinkInArgv', () => {
  it('returns the last OLUME URL in argv', () => {
    expect(
      findDeepLinkInArgv(['electron.exe', '--flag', 'olume-next://session/a']),
    ).toBe('olume-next://session/a');
  });

  it('returns null when no OLUME URL present', () => {
    expect(findDeepLinkInArgv(['electron.exe', '--flag'])).toBeNull();
  });

  it.each(['cindy', 'xdt-maker', 'olume'] as const)('不认领其他产品的 %s 深链', (scheme) => {
    const url = `${scheme}://session/a`;
    expect(findDeepLinkInArgv(['electron.exe', url])).toBeNull();
    expect(parseDeepLink(url)).toBeNull();
    if (scheme !== 'olume') expect(parseDeepLink(providerImportUrl(scheme))).toBeNull();
  });
});

describe('redactConsumedDeepLinkInArgv', () => {
  it('drops repeated imports before restart without selecting or retaining an import', () => {
    const argv = ['electron', '--flag', 'olume-next://session/keep', providerImportUrl('olume-next'), providerImportUrl('olume-next')];
    redactConsumedDeepLinkInArgv(argv);
    expect(argv).toEqual(['electron', '--flag', 'olume-next://session/keep', 'olume-next://consumed', 'olume-next://consumed']);
  });
  it('removes every import, including invalid and duplicate arguments, while retaining the selected URL for parsing', () => {
    const selected = providerImportUrl('olume-next');
    const argv = ['electron.exe', '--flag', 'olume-next://session/keep', 'olume-next://provider/import?invalid=FAKE', selected, selected];
    const url = findDeepLinkInArgv(argv)!;
    redactConsumedDeepLinkInArgv(argv, url);
    expect(argv).toEqual(['electron.exe', '--flag', 'olume-next://session/keep', 'olume-next://consumed', 'olume-next://consumed', 'olume-next://consumed']);
    expect(parseDeepLink(url)?.type).toBe('provider-import');
  });
  it('parses provider share links and never keeps their invitation in argv', () => {
    const link = `olume-next://provider-share/join?invitation=${'a'.repeat(43)}&server=${encodeURIComponent('https://relay.example.test')}`;
    expect(parseDeepLink(link)).toEqual({ type: 'provider-share-join', link });
    const argv = ['electron', link];
    redactConsumedDeepLinkInArgv(argv);
    expect(argv).toEqual(['electron', 'olume-next://consumed']);
  });

  it('releases an overwritten cold-start draft before a renderer ever mounts', () => {
    setDeepLinkMainWindow(null);
    for (let i = 0; i < 130; i++) {
      const data = Buffer.from(JSON.stringify({
        kind: 'custom', name: `Draft ${i}`, auth: { method: 'apiKey', apiKey: 'FAKE-KEY' },
        endpoints: [{ protocol: 'openai-chat', baseUrl: 'https://example.invalid/v1' }],
      })).toString('base64url');
      handleIncomingDeepLink(`olume-next://provider/import?v=1&data=${data}`, 'cold-start-argv');
    }
    const draft = takePendingDeepLink();
    if (draft?.type !== 'provider-import') throw new Error('missing draft');
    expect(previewProviderImport(draft.importId, { dataOwnerId: null, generation: 0 }, []).name).toBe('Draft 129');
  });
  it('replaces a consumed URL without changing unrelated argv entries', () => {
    const argv = ['electron.exe', '--flag', 'olume-next://provider/import?v=1&data=secret'];
    redactConsumedDeepLinkInArgv(argv, argv[2]!);
    expect(argv).toEqual(['electron.exe', '--flag', 'olume-next://consumed']);
  });

  it('does nothing when the URL is no longer present', () => {
    const argv = ['electron.exe', 'olume-next://other'];
    redactConsumedDeepLinkInArgv(argv, 'olume-next://provider/import?v=1&data=secret');
    expect(argv).toEqual(['electron.exe', 'olume-next://other']);
  });
});

describe('findOpenFolderInArgv', () => {
  it('parses --open-folder followed by a separate path arg', () => {
    expect(
      findOpenFolderInArgv([
        'electron.exe',
        OPEN_FOLDER_FLAG,
        'C:\\Users\\me\\projects\\foo',
      ]),
    ).toBe('C:\\Users\\me\\projects\\foo');
  });

  it('parses --open-folder=<path> compact form', () => {
    expect(
      findOpenFolderInArgv(['electron.exe', `${OPEN_FOLDER_FLAG}=C:\\Users\\me\\dir`]),
    ).toBe('C:\\Users\\me\\dir');
  });

  it('returns null when flag missing entirely', () => {
    expect(findOpenFolderInArgv(['electron.exe', '--other', 'value'])).toBeNull();
  });

  it('returns null when --open-folder is the very last arg (no value)', () => {
    expect(findOpenFolderInArgv(['electron.exe', OPEN_FOLDER_FLAG])).toBeNull();
  });

  it('returns null when --open-folder= has empty value', () => {
    expect(findOpenFolderInArgv(['electron.exe', `${OPEN_FOLDER_FLAG}=`])).toBeNull();
  });

  it('recovers when Electron second-instance argv interleaves Chromium flags before the folder path', () => {
    expect(
      findOpenFolderInArgv([
        'xdt-maker.exe',
        OPEN_FOLDER_FLAG,
        '--allow-file-access-from-files',
        '--enable-features=SharedArrayBuffer',
        'C:\\Users\\me\\Downloads\\temp',
      ]),
    ).toBe('C:\\Users\\me\\Downloads\\temp');
  });

  it('ignores Windows Chromium slash switches when recovering folder path', () => {
    expect(
      findOpenFolderInArgv([
        'xdt-maker.exe',
        OPEN_FOLDER_FLAG,
        '/prefetch:1',
        'C:\\Users\\me\\Downloads\\temp',
      ]),
    ).toBe('C:\\Users\\me\\Downloads\\temp');
  });

  it('returns null when only a Windows Chromium slash switch follows --open-folder', () => {
    expect(findOpenFolderInArgv(['xdt-maker.exe', OPEN_FOLDER_FLAG, '/prefetch:1'])).toBeNull();
  });

  it.runIf(process.platform !== 'win32')('keeps POSIX absolute paths while skipping slash switches', () => {
    expect(
      findOpenFolderInArgv([
        'xdt-maker',
        OPEN_FOLDER_FLAG,
        '/prefetch:1',
        '/tmp/xdt-maker-project',
      ]),
    ).toBe('/tmp/xdt-maker-project');
  });

  it('returns the first occurrence (deterministic when caller emits multiple)', () => {
    expect(
      findOpenFolderInArgv([
        OPEN_FOLDER_FLAG,
        'C:\\first\\path',
        OPEN_FOLDER_FLAG,
        'C:\\second\\path',
      ]),
    ).toBe('C:\\first\\path');
  });

  it('handles CJK / spaces in path verbatim (no URL decoding)', () => {
    const path = 'C:\\Users\\张三\\我的 项目';
    expect(findOpenFolderInArgv(['electron.exe', OPEN_FOLDER_FLAG, path])).toBe(
      path,
    );
  });
});

describe('findOpenShareFileInArgv', () => {
  it('parses --open-share-file followed by a .cshare path', () => {
    expect(
      findOpenShareFileInArgv([
        'xdt-maker.exe',
        OPEN_SHARE_FILE_FLAG,
        'C:\\Users\\me\\Downloads\\session.cshare',
      ]),
    ).toBe('C:\\Users\\me\\Downloads\\session.cshare');
  });

  it('parses --open-share-file=<path> compact form for legacy .xdtshare', () => {
    expect(
      findOpenShareFileInArgv([
        'xdt-maker.exe',
        `${OPEN_SHARE_FILE_FLAG}=D:\\shares\\old.xdtshare`,
      ]),
    ).toBe('D:\\shares\\old.xdtshare');
  });

  it('recovers when Electron second-instance argv interleaves Chromium flags before the share file path', () => {
    expect(
      findOpenShareFileInArgv([
        'xdt-maker.exe',
        OPEN_SHARE_FILE_FLAG,
        '--allow-file-access-from-files',
        'D:\\shares\\team.cshare',
      ]),
    ).toBe('D:\\shares\\team.cshare');
  });

  it('returns null when --open-share-file is the very last arg (no value)', () => {
    expect(findOpenShareFileInArgv(['xdt-maker.exe', OPEN_SHARE_FILE_FLAG])).toBeNull();
  });

  it('returns null when --open-share-file= has empty value', () => {
    expect(findOpenShareFileInArgv(['xdt-maker.exe', `${OPEN_SHARE_FILE_FLAG}=`])).toBeNull();
  });

  it('ignores Windows Chromium slash switches when recovering share file path', () => {
    expect(
      findOpenShareFileInArgv([
        'xdt-maker.exe',
        OPEN_SHARE_FILE_FLAG,
        '/prefetch:1',
        'D:\\shares\\team.cshare',
      ]),
    ).toBe('D:\\shares\\team.cshare');
  });

  it('returns null when only a Windows Chromium slash switch follows --open-share-file', () => {
    expect(findOpenShareFileInArgv(['xdt-maker.exe', OPEN_SHARE_FILE_FLAG, '/prefetch:1'])).toBeNull();
  });

  it.runIf(process.platform !== 'win32')('keeps POSIX share file paths while skipping slash switches', () => {
    expect(
      findOpenShareFileInArgv([
        'xdt-maker',
        OPEN_SHARE_FILE_FLAG,
        '/prefetch:1',
        '/tmp/team.cshare',
      ]),
    ).toBe('/tmp/team.cshare');
  });
});

describe.each(['shared-task', 'provider-share'])('OLUME %s 分享入口', kind => {
  const token = 'a'.repeat(43);
  const link = `olume-next://${kind}/join?invitation=${token}&server=https%3A%2F%2Frelay.example.test`;

  it('拒绝旧产品协议，不能绕过通用深链白名单', () => {
    for (const scheme of ['cindy', 'cindycn', 'cindydev', 'xdt-maker', 'olume']) {
      expect(parseDeepLink(link.replace('olume-next:', `${scheme}:`))).toBeNull();
    }
  });

  it.each(['open-url', 'cold-start-argv', 'second-instance'])('经 %s 保留到登录后，只交付一次且不记录秘密', source => {
    setDeepLinkMainWindow(null);
    handleIncomingDeepLink(link, source);
    handleIncomingDeepLink('olume-next://focus/login', 'open-url');
    expect(takePendingDeepLink()).toEqual(kind === 'shared-task'
      ? { type: 'shared-task-join', invitation: token, server: 'https://relay.example.test' }
      : { type: 'provider-share-join', link });
    expect(takePendingDeepLink()).toBeNull();
    expect(JSON.stringify(Object.values(logs).map(log => log.mock.calls))).not.toContain(token);
  });
});

describe('topic reply links', () => {
  const [groupId, threadRootId, messageId] = [1, 2, 3].map(n => `12345678-1234-4234-8234-12345678900${n}`);
  const url = `olume-next://group-thread/${groupId}/${threadRootId}/${messageId}`;
  it('dispatches the exact group reply from a local notification and drops stale navigation', () => {
    commitVolatileAppSession('cloud', 'owner-one');
    const target = { type: 'chat-message', groupId, threadRootId, messageId };
    expect(parseDeepLink(url)).toEqual(target);
    setDeepLinkMainWindow(null);
    openMainWindowChatMessage(groupId!, messageId!, threadRootId!);
    expect(takePendingDeepLink()).toEqual(target);
    handleIncomingDeepLink(url, 'test');
    commitVolatileAppSession('cloud', 'owner-two', true);
    commitVolatileAppSession('signed-out');
    expect(takePendingDeepLink()).toBeNull();
  });
  it.each([url + '?device=x', url + '#fragment', url + '/', url.replace(groupId!, 'bad'),
    url.replace(threadRootId!, 'bad'), url.replace(messageId!, threadRootId!), url.slice(0, -1)])('rejects %s', value => {
    expect(parseDeepLink(value)).toBeNull();
  });
});
