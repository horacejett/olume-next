import { EventEmitter } from 'node:events';
import { session } from 'electron';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DesktopCaptureWindow } from '../captureWindow';
import { denyAppDesktopCapture } from '../capturePermissions';
import { isCaptureWindowWebContents } from '../captureWindowRegistry';
import { buildContentSecurityPolicy } from '../../security/csp';

const fake = vi.hoisted(() => ({
  windows: [] as any[],
  sessions: [] as any[],
  loadFailure: false,
}));
vi.mock('electron', () => ({
  session: {
    fromPartition: vi.fn(() => {
      const ses = Object.assign(new EventEmitter(), {
        webRequest: { onHeadersReceived: vi.fn() },
        protocol: { handle: vi.fn() },
        setDisplayMediaRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
      });
      fake.sessions.push(ses);
      return ses;
    }),
  },
  BrowserWindow: class extends EventEmitter {
    static fromWebContents(owner: any) { return owner; }
    destroyed = false;
    webContents = Object.assign(new EventEmitter(), {
      mainFrame: { url: '', parent: null },
      isDestroyed: () => this.destroyed,
      setWindowOpenHandler: vi.fn(),
      setWebRTCIPHandlingPolicy: vi.fn(),
    });
    constructor(public options: any) {
      super();
      fake.windows.push(this);
    }
    loadURL = vi.fn(async (url: string) => {
      this.webContents.mainFrame.url = url;
      if (fake.loadFailure) throw new Error('load failed');
    });
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
      this.webContents.emit('destroyed');
    }
  },
}));
vi.mock('../../security/trustedAppRenderer', () => ({
  isTrustedAppRendererWindow: (owner: any) => owner?.kind === 'app' && owner.mainFrame.url === 'file:///app/index.html',
  isTrustedCindyRendererWindow: (owner: any) => owner?.mainFrame.url === 'file:///app/index.html',
}));
vi.mock('../../utils/ipcValidate', () => ({
  throwIpcError: () => {
    throw new Error('PERMISSION_DENIED');
  },
}));
const event = (window: any) =>
  ({ sender: window.webContents, senderFrame: window.webContents.mainFrame }) as any;
beforeEach(() => {
  fake.windows.length = fake.sessions.length = 0;
  fake.loadFailure = false;
  vi.stubGlobal('DESKTOP_CAPTURE_VITE_DEV_SERVER_URL', 'http://localhost:9988/');
  vi.stubGlobal('DESKTOP_CAPTURE_VITE_NAME', 'desktop_capture');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('retries a failed direct session setup before creating a window', async () => {
  vi.stubGlobal('DESKTOP_CAPTURE_VITE_DEV_SERVER_URL', undefined);
  const owner = new DesktopCaptureWindow(vi.fn(), 'direct');
  const ses = session.fromPartition('cindy-direct-peer');
  vi.mocked(session.fromPartition).mockReturnValueOnce(ses).mockReturnValueOnce(ses);
  vi.mocked(ses.setPermissionCheckHandler).mockImplementationOnce(() => { throw new Error('setup failed'); });
  await expect(owner.start()).rejects.toThrow('setup failed');
  expect(fake.windows).toHaveLength(0);
  const ready = owner.start();
  owner.registered(event(fake.windows[0]));
  await ready;
  expect(ses.setPermissionCheckHandler).toHaveBeenCalledTimes(2);
  expect(ses.setPermissionRequestHandler).toHaveBeenCalledOnce();
  expect(ses.protocol.handle).toHaveBeenCalledOnce();
  owner.dispose();
});

it('only admits the registered top frame and kills the whole process on stop', async () => {
  const failed = vi.fn(),
    owner = new DesktopCaptureWindow(failed);
  const ready = owner.start();
  const win = fake.windows[0];
  const valid = event(win);
  expect(() => owner.registered({ ...valid, sender: {} })).toThrow('PERMISSION_DENIED');
  expect(() =>
    owner.registered({
      ...valid,
      senderFrame: { ...valid.senderFrame, parent: valid.senderFrame },
    }),
  ).toThrow('PERMISSION_DENIED');
  win.webContents.mainFrame.url = 'https://attacker.invalid/';
  expect(() => owner.registered(valid)).toThrow('PERMISSION_DENIED');
  win.webContents.mainFrame.url = 'http://localhost:9988/index.html';
  owner.registered(valid);
  await ready;
  expect(win.options).toMatchObject({
    show: false,
    focusable: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      webviewTag: false,
      backgroundThrottling: false,
    },
  });
  expect(win.webContents.setWindowOpenHandler.mock.calls[0][0]()).toEqual({ action: 'deny' });
  expect(win.webContents.setWebRTCIPHandlingPolicy).not.toHaveBeenCalled();
  expect(isCaptureWindowWebContents(win.webContents)).toBe(true);
  owner.dispose();
  // 已清理的传输窗口仍须被识别，迟到的崩溃事件不能关闭共享链路。
  expect(isCaptureWindowWebContents(win.webContents)).toBe(true);
  expect(win.destroyed).toBe(true);
  expect(owner.contents).toBeNull();
  expect(() => owner.assertSender(valid)).toThrow('PERMISSION_DENIED');
  expect(failed).not.toHaveBeenCalled();
});

it('cancels pending readiness and rejects late old events without touching the replacement', async () => {
  const failed = vi.fn(),
    owner = new DesktopCaptureWindow(failed);
  const first = owner.start();
  const rejection = expect(first).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  const old = fake.windows[0];
  const second = owner.start();
  await rejection;
  const next = fake.windows[1];
  expect(() => owner.registered(event(old))).toThrow('PERMISSION_DENIED');
  old.webContents.emit('render-process-gone');
  old.webContents.emit('destroyed');
  expect(next.destroyed).toBe(false);
  expect(failed).not.toHaveBeenCalled();
  owner.registered(event(next));
  await second;
  expect(fake.sessions).toHaveLength(1); // bounded in-memory session, never persistent profiles
  owner.dispose();
});

it.each(['render-process-gone', 'will-navigate', 'will-redirect', 'destroyed'])(
  'closes the lease on unexpected %s, once',
  async (name) => {
    const failed = vi.fn(),
      owner = new DesktopCaptureWindow(failed);
    const ready = owner.start();
    const win = fake.windows[0];
    owner.registered(event(win));
    await ready;
    const preventDefault = vi.fn();
    win.webContents.emit(name, { preventDefault });
    expect(win.destroyed).toBe(true);
    expect(failed).toHaveBeenCalledTimes(1);
    if (name.startsWith('will-')) expect(preventDefault).toHaveBeenCalled();
  },
);

it.each(['timeout', 'load'])('bounds %s failure without recreating a process', async (kind) => {
  vi.useFakeTimers();
  fake.loadFailure = kind === 'load';
  const failed = vi.fn(),
    owner = new DesktopCaptureWindow(failed);
  const ready = owner.start();
  const rejected = expect(ready).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  await vi.advanceTimersByTimeAsync(10_000);
  await rejected;
  expect(fake.windows).toHaveLength(1);
  expect(fake.windows[0].destroyed).toBe(true);
  expect(failed).toHaveBeenCalledTimes(1);
  expect(vi.getTimerCount()).toBe(0);
});

it('denies app display/legacy capture while preserving physical microphone and camera', () => {
  const ses = {
    setDisplayMediaRequestHandler: vi.fn(),
    setPermissionCheckHandler: vi.fn(),
    setPermissionRequestHandler: vi.fn(),
  };
  const owner = { kind: 'app', mainFrame: { url: 'file:///app/index.html' }, isDestroyed: () => false };
  const voice = { ...owner, kind: 'voice' };
  const details = { isMainFrame: true, requestingUrl: owner.mainFrame.url };
  denyAppDesktopCapture(ses as any, (candidate) => candidate === voice as any);
  const check = ses.setPermissionCheckHandler.mock.calls[0][0];
  const request = ses.setPermissionRequestHandler.mock.calls[0][0];
  for (const mediaType of ['unknown', undefined])
    expect(check(owner, 'media', '', { ...details, mediaType })).toBe(false);
  for (const mediaType of ['audio', 'video'])
    expect(check(owner, 'media', '', { ...details, mediaType })).toBe(true);
  for (const types of [[], undefined, ['unknown']]) {
    const reply = vi.fn();
    request(owner, 'media', reply, { ...details, mediaTypes: types });
    expect(reply).toHaveBeenCalledWith(false);
  }
  const reply = vi.fn();
  request(owner, 'media', reply, { ...details, mediaTypes: ['audio'] });
  expect(reply).toHaveBeenLastCalledWith(true);
  request(voice, 'media', reply, { ...details, mediaTypes: ['audio'] });
  expect(reply).toHaveBeenLastCalledWith(true);
  for (const permission of ['notifications', 'geolocation', 'midi', 'hid', 'display-capture', 'unknown']) {
    expect(check(owner, permission, '', details)).toBe(false);
    request(owner, permission, reply, details);
    expect(reply).toHaveBeenLastCalledWith(false);
  }
  for (const [candidate, requestDetails] of [
    [null, details],
    [{ ...owner, kind: 'foreign' }, details],
    [owner, { ...details, isMainFrame: false }],
    [owner, { ...details, requestingUrl: 'https://evil.example/' }],
    [{ ...voice, mainFrame: { url: 'https://evil.example/' } }, details],
  ]) {
    expect(check(candidate, 'media', '', { ...requestDetails, mediaType: 'audio' })).toBe(false);
    request(candidate, 'media', reply, { ...requestDetails, mediaTypes: ['audio'] });
    expect(reply).toHaveBeenLastCalledWith(false);
  }
  expect(check(owner, 'clipboard-sanitized-write', '', details)).toBe(true);
  request(owner, 'clipboard-sanitized-write', reply, details);
  expect(reply).toHaveBeenLastCalledWith(true);
  request(null, 'display-capture', reply, {});
  expect(reply).toHaveBeenLastCalledWith(false);
  ses.setDisplayMediaRequestHandler.mock.calls[0][0]({}, reply);
  expect(reply).toHaveBeenLastCalledWith({});
});

it('capture CSP forbids arbitrary network, application frames and inline/eval scripts', () => {
  const csp = buildContentSecurityPolicy({
    isDev: false,
    devServerOrigin: null,
    desktopCapture: true,
  });
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("frame-src 'none'");
  expect(csp).not.toMatch(/https:|wss:|unsafe-inline|unsafe-eval/);
});

it.each(['files', 'direct'] as const)('keeps %s transport separate and denies capture permissions', async (mode) => {
  const owner = new DesktopCaptureWindow(vi.fn(), mode);
  const ready = owner.start();
  const win = fake.windows[0], ses = fake.sessions[0];
  expect(isCaptureWindowWebContents(win.webContents)).toBe(true);
  // Unit regression: routed private networks cannot resolve Chromium's default
  // mDNS candidates. Exercise the real window factory: opt in only the direct
  // data window, before navigation, without granting media or changing files/video.
  // Actual ICE and byte transfer are covered by provider-share-direct-smoke.mjs.
  if (mode === 'direct') {
    expect(win.webContents.setWebRTCIPHandlingPolicy).toHaveBeenCalledExactlyOnceWith('default_public_and_private_interfaces');
    expect(win.webContents.setWebRTCIPHandlingPolicy.mock.invocationCallOrder[0])
      .toBeLessThan(win.loadURL.mock.invocationCallOrder[0]);
  } else expect(win.webContents.setWebRTCIPHandlingPolicy).not.toHaveBeenCalled();
  expect(win.webContents.mainFrame.url).toBe(`http://localhost:9988/index.html?mode=${mode}`);
  owner.registered(event(win));
  await ready;
  const check = ses.setPermissionCheckHandler.mock.calls[0][0];
  expect(check(win.webContents, 'media', '', {})).toBe(false);
  expect(check(win.webContents, 'display-capture', '', {})).toBe(false);
  const result = vi.fn();
  ses.setPermissionRequestHandler.mock.calls[0][0](win.webContents, 'media', result, {});
  expect(result).toHaveBeenCalledWith(false);
  owner.dispose();
});

it('returns null from contents and disposes safely when BrowserWindow is already destroyed externally', async () => {
  const failed = vi.fn();
  const owner = new DesktopCaptureWindow(failed, 'files');
  const ready = owner.start();
  const win = fake.windows[0];
  const valid = event(win);
  owner.registered(valid);
  await ready;

  win.destroyed = true;
  Object.defineProperty(win, 'webContents', {
    configurable: true,
    get() {
      throw new TypeError('Object has been destroyed');
    },
  });

  expect(() => owner.contents).not.toThrow();
  expect(owner.contents).toBeNull();
  expect(() => owner.assertSender(valid)).toThrow('PERMISSION_DENIED');

  const finishDataTraffic = vi.fn();
  expect(() => owner.dispose(finishDataTraffic)).not.toThrow();
  expect(finishDataTraffic).not.toHaveBeenCalled();
});

it('handles a half-destroyed webContents getter during contents read and dispose, and detaches on closed', async () => {
  const failed = vi.fn();
  const owner = new DesktopCaptureWindow(failed, 'files');
  const ready = owner.start();
  const win = fake.windows[0];
  owner.registered(event(win));
  await ready;

  Object.defineProperty(win, 'webContents', {
    configurable: true,
    get() {
      throw new TypeError('Object has been destroyed');
    },
  });
  expect(owner.contents).toBeNull();

  const finishDataTraffic = vi.fn();
  const destroySpy = vi.spyOn(win, 'destroy').mockImplementation(() => {
    win.destroyed = true;
  });
  expect(() => owner.dispose(finishDataTraffic)).not.toThrow();
  expect(finishDataTraffic).not.toHaveBeenCalled();
  expect(destroySpy).toHaveBeenCalledOnce();

  const failedOnClose = vi.fn();
  const next = new DesktopCaptureWindow(failedOnClose, 'files');
  const nextReady = next.start();
  const nextWin = fake.windows[1];
  next.registered(event(nextWin));
  await nextReady;

  nextWin.destroyed = true;
  nextWin.emit('closed');
  nextWin.webContents.emit('destroyed');
  expect(next.contents).toBeNull();
  expect(failedOnClose).toHaveBeenCalledTimes(1);
});

it('runs beforeDestroy on registered desktop capture windows without blocking a replacement owner', async () => {
  const failed = vi.fn();
  const owner = new DesktopCaptureWindow(failed, 'desktop');

  const earlyReady = owner.start();
  const earlyWin = fake.windows[0];
  const earlyHook = vi.fn();
  owner.dispose(earlyHook);
  await expect(earlyReady).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  expect(earlyHook).not.toHaveBeenCalled();
  expect(earlyWin.destroyed).toBe(true);

  const ready = owner.start();
  const firstWin = fake.windows[1];
  const firstEvent = event(firstWin);
  owner.registered(firstEvent);
  await ready;

  let destroyFirst: (() => void) | undefined;
  const beforeDestroy = vi.fn((contents, destroy) => {
    expect(contents).toBe(firstWin.webContents);
    destroyFirst = destroy;
  });
  owner.dispose(beforeDestroy);
  expect(beforeDestroy).toHaveBeenCalledOnce();
  expect(firstWin.destroyed).toBe(false);
  expect(owner.contents).toBeNull();
  expect(() => owner.assertSender(firstEvent)).toThrow('PERMISSION_DENIED');

  const replacementReady = owner.start();
  const secondWin = fake.windows[2];
  owner.registered(event(secondWin));
  await replacementReady;
  destroyFirst?.();
  expect(firstWin.destroyed).toBe(true);
  expect(secondWin.destroyed).toBe(false);
  expect(owner.contents).toBe(secondWin.webContents);
  expect(failed).not.toHaveBeenCalled();
  owner.dispose();

});

it('recognizes only the exact top frame of a gracefully closing window, until that window is destroyed', async () => {
  const failed = vi.fn();
  const owner = new DesktopCaptureWindow(failed, 'desktop');
  const ready = owner.start();
  const first = fake.windows[0];
  const retiring = event(first);
  owner.registered(retiring);
  await ready;
  expect(owner.retiringSender(retiring)).toBe(false);

  let finishClose!: () => void;
  owner.dispose((_contents, destroy) => {
    finishClose = destroy;
  });
  expect(first.destroyed).toBe(false);
  expect(() => owner.assertSender(retiring)).toThrow('PERMISSION_DENIED');
  expect(owner.retiringSender(retiring)).toBe(true);
  expect(owner.retiringSender({ ...retiring, sender: {} })).toBe(false);
  expect(owner.retiringSender({ ...retiring, senderFrame: { ...retiring.senderFrame } })).toBe(false);
  expect(
    owner.retiringSender({
      ...retiring,
      senderFrame: { ...retiring.senderFrame, parent: retiring.senderFrame },
    }),
  ).toBe(false);
  first.webContents.mainFrame.url = 'https://attacker.invalid/';
  expect(owner.retiringSender(retiring)).toBe(false);
  first.webContents.mainFrame.url = 'http://localhost:9988/index.html';
  expect(owner.retiringSender(retiring)).toBe(true);

  const replacementReady = owner.start();
  const second = fake.windows[1];
  const current = event(second);
  owner.registered(current);
  await replacementReady;
  expect(owner.retiringSender(current)).toBe(false);
  expect(owner.retiringSender(retiring)).toBe(true);

  finishClose();
  expect(first.destroyed).toBe(true);
  expect(owner.retiringSender(retiring)).toBe(false);
  expect(() => owner.assertSender(retiring)).toThrow('PERMISSION_DENIED');
  owner.assertSender(current);

  let crashedClose!: () => void;
  owner.dispose((_contents, destroy) => {
    crashedClose = destroy;
  });
  expect(owner.retiringSender(current)).toBe(true);
  second.webContents.emit('destroyed');
  expect(owner.retiringSender(current)).toBe(false);
  crashedClose();
  expect(second.destroyed).toBe(true);
  expect(failed).not.toHaveBeenCalled();

  const unregistered = owner.start();
  const third = fake.windows[2];
  const neverReady = expect(unregistered).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  const hook = vi.fn();
  owner.dispose(hook);
  await neverReady;
  expect(hook).not.toHaveBeenCalled();
  expect(owner.retiringSender(event(third))).toBe(false);

  const plainReady = owner.start();
  const fourth = fake.windows[3];
  owner.registered(event(fourth));
  await plainReady;
  owner.dispose();
  expect(owner.retiringSender(event(fourth))).toBe(false);
});

it('forgets and destroys a closing window whose close hook throws, and surfaces that error', async () => {
  const owner = new DesktopCaptureWindow(vi.fn(), 'desktop');
  const ready = owner.start();
  const win = fake.windows[0];
  const sender = event(win);
  owner.registered(sender);
  await ready;
  const broken = new Error('transport channel unavailable');
  expect(() =>
    owner.dispose(() => {
      throw broken;
    }),
  ).toThrow(broken);
  expect(win.destroyed).toBe(true);
  expect(owner.retiringSender(sender)).toBe(false);
  expect(() => owner.assertSender(sender)).toThrow('PERMISSION_DENIED');
});
