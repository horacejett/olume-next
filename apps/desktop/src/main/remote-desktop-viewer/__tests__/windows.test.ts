import { EventEmitter } from 'node:events';
import { shell } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({
  windows: [] as any[],
  handlers: new Map<string, Function>(),
  calls: [] as any[],
  spawns: [] as {
    args: string[];
    options: Record<string, unknown>;
    child: { stdout: EventEmitter; kill(): boolean };
  }[],
  spawnStderrResumes: 0,
  owner: 'a:1',
  lockOnExit: false,
  direct: vi.fn((_device: string) => false),
  loadIce: vi.fn(async (_peerDeviceId?: string) => ({ kind: 'stun' as const })),
  debug: vi.fn(),
}));
vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  screen: { getDisplayMatching: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }) },
  clipboard: { readText: () => '', writeText: vi.fn() },
  shell: { openExternal: vi.fn(async () => {}) },
  ipcMain: { handle: (name: string, fn: Function) => fixture.handlers.set(name, fn) },
}));
vi.mock('../../logger', () => ({
  createLogger: () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: fixture.debug }),
}));
vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => fixture.owner,
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../appCapabilities', () => ({
  getAppCapabilities: () => ({ canUseDeviceLink: true }),
}));
vi.mock('../preferences', () => ({
  readViewerPreferences: () => ({
    audio: true,
    privacyScreen: false,
    hostMute: false,
    clipboardSync: false,
    lockOnExit: fixture.lockOnExit,
    localIme: false,
    smartKeyMapping: true,
    captureSystemShortcuts: false,
    connectionRoute: 'auto',
  }),
  writeViewerPreferences: async (_target: string, patch: object) => ({
    audio: true,
    privacyScreen: false,
    hostMute: false,
    clipboardSync: false,
    lockOnExit: fixture.lockOnExit,
    localIme: false,
    smartKeyMapping: true,
    captureSystemShortcuts: false,
    connectionRoute: 'auto',
    ...patch,
  }),
}));
vi.mock('../../i18n', () => ({ t: (s: string) => s }));
vi.mock('../../device-link/index', () => ({
  hasDirectDesktopFilePath: fixture.direct,
  getSelfDeviceId: () => 'local',
  getDeviceLinkStatus: () => 'online',
  getUnresponsiveDeviceIds: () => ['a'],
  remoteInvoke: vi.fn(async (...args: any[]) => {
    args[3]?.preSend?.();
    fixture.calls.push(args);
    return { ok: true, result: { lease: 'lease-' + args[0] } };
  }),
}));
vi.mock('../../remote-desktop/iceConfig', () => ({
  loadDesktopVideoIceConfig: (peerDeviceId?: string) => fixture.loadIce(peerDeviceId),
}));
vi.mock('../../security/trustedAppRenderer', () => ({
  assertTrustedAppRendererEvent: () => {},
  isTrustedTopLevelCindyRendererEvent: (event: any) => event.senderFrame === event.sender.mainFrame,
  isTrustedCindyRendererWindow: () => true,
}));
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (_binary: string, args: string[], options: Record<string, unknown>) => {
      const child = Object.assign(new EventEmitter(), {
        stdin: Object.assign(new EventEmitter(), { destroyed: false, write: vi.fn(), end: vi.fn() }),
        stdout: new EventEmitter(),
        stderr: Object.assign(new EventEmitter(), {
          resume: vi.fn(() => {
            fixture.spawnStderrResumes += 1;
          }),
        }),
        kill: vi.fn(() => true),
      });
      fixture.spawns.push({ args, options, child });
      return child;
    },
  };
});
vi.mock('../../remote-desktop/inputHost', () => ({
  resolveDesktopInputBinary: vi.fn(async () => '/mock/olume-desktop-input'),
  requestDesktopInputPermission: vi.fn(async () => false),
}));
vi.mock('../../utils/ipcValidate', () => ({
  throwIpcError: (_code: string, message: string) => {
    throw new Error(message);
  },
}));
vi.mock('../../resource-usage-window/window', () => ({
  createResourceUsageWindow: () => {
    const window: any = new EventEmitter();
    const contents: any = new EventEmitter();
    let visible = false,
      destroyed = false;
    Object.assign(contents, {
      id: fixture.windows.length + 1,
      mainFrame: {},
      isDestroyed: () => destroyed,
      send: vi.fn(),
      setIgnoreMenuShortcuts: vi.fn(),
    });
    Object.assign(window, {
      webContents: contents,
      isDestroyed: () => destroyed,
      isVisible: () => visible,
      isMinimized: () => false,
      isFullScreen: () => false,
      setTitle: vi.fn(),
      setFullScreen: vi.fn(),
      isMaximized: () => false,
      unmaximize: vi.fn(),
      getBounds: () => ({ x: 100, y: 100, width: 1000, height: 700 }),
      getContentBounds: () => ({ x: 100, y: 100, width: 1000, height: 680 }),
      getMinimumSize: () => [720, 420],
      setBounds: vi.fn(),
      restore: vi.fn(),
      focus: vi.fn(),
      isFocused: () => visible,
      show: () => {
        visible = true;
        window.emit('show');
      },
      hide: () => {
        visible = false;
        window.emit('hide');
      },
      destroy: () => {
        destroyed = true;
        window.emit('closed');
      },
    });
    fixture.windows.push(window);
    return window;
  },
}));
import { RemoteDesktopViewerWindows } from '../windows';
import { REMOTE_VIEWER } from '../../../shared/remoteDesktopViewer';
import { remoteInvoke } from '../../device-link/index';
import { requestDesktopInputPermission } from '../../remote-desktop/inputHost';
let manager: RemoteDesktopViewerWindows;
afterEach(() => {
  manager?.reset();
  fixture.windows = [];
  fixture.calls = [];
  fixture.spawns = [];
  vi.mocked(requestDesktopInputPermission).mockClear();
  vi.mocked(shell.openExternal).mockClear();
  fixture.handlers.clear();
  fixture.owner = 'a:1';
  fixture.lockOnExit = false;
  fixture.debug.mockClear();
  fixture.loadIce.mockClear();
  vi.restoreAllMocks();
});
const event = (win: any) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame });
const call = (channel: string, win: any, ...args: unknown[]) =>
  fixture.handlers.get(channel)!(event(win), ...args);
it.each([
  ['DESKTOP_LEASE_EXPIRED', 'DESKTOP_LEASE_EXPIRED', 'DESKTOP_LEASE_EXPIRED'],
  ['DESKTOP_VIDEO_TIMEOUT', 'DESKTOP_VIDEO_TIMEOUT', 'DESKTOP_VIDEO_TIMEOUT'],
  ['DESKTOP_DISPLAY_MISSING', 'DESKTOP_DISPLAY_MISSING', 'DESKTOP_DISPLAY_MISSING'],
  ['DESKTOP_VIDEO_TIMEOUT private-text', 'UNKNOWN_ERROR', 'DESKTOP_UNAVAILABLE'],
])('records failed request %s without leaking its payload', async (error, code, exposedError) => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'private computer' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'start', displayId: 'screen' });
  vi.mocked(remoteInvoke).mockRejectedValueOnce(new Error(error));
  await expect(
    call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'heartbeat', lease: 'lease-a' }),
  ).rejects.toThrow(exposedError);
  expect(fixture.debug).toHaveBeenCalledWith(
    'desktop request failed',
    expect.objectContaining({
      operation: 'heartbeat',
      code,
      signaling: 'online',
      peerUnresponsive: true,
    }),
  );
  expect(JSON.stringify(fixture.debug.mock.calls)).not.toContain('lease-a');
  expect(JSON.stringify(fixture.debug.mock.calls)).not.toContain('private computer');
  expect(JSON.stringify(fixture.debug.mock.calls)).not.toContain('private-text');
});

it.each([-3600000, 3600000])(
  'measures request duration independently of a %s ms clock correction',
  async (jump) => {
    const sender: any = { id: 100 };
    manager = new RemoteDesktopViewerWindows((value) => value === sender);
    manager.register();
    manager.open(sender, { deviceId: 'a', name: 'A' });
    const win = fixture.windows[0];
    call(REMOTE_VIEWER.READY, win);
    call(REMOTE_VIEWER.PRESENTED, win);
    const { generation } = call(REMOTE_VIEWER.STATE, win);
    await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'start', displayId: 'screen' });
    const wall = vi.spyOn(Date, 'now').mockReturnValue(10000000);
    const monotonic = vi.spyOn(performance, 'now').mockReturnValue(100);
    vi.mocked(remoteInvoke).mockImplementationOnce(async () => {
      wall.mockReturnValue(10000000 + jump);
      monotonic.mockReturnValue(350);
      throw new Error('INVOKE_TIMEOUT');
    });
    await expect(
      call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'heartbeat', lease: 'lease-a' }),
    ).rejects.toThrow('INVOKE_TIMEOUT');
    expect(fixture.debug).toHaveBeenCalledWith(
      'desktop request failed',
      expect.objectContaining({
        startedAt: 10000000,
        at: 10000000 + jump,
        elapsedMs: 250,
      }),
    );
  },
);

it.each(['resolve', 'reject'])(
  'closes immediately while stop is pending and ignores its late %s',
  async (outcome) => {
    const sender: any = { id: 100 };
    manager = new RemoteDesktopViewerWindows((value) => value === sender);
    manager.register();
    manager.open(sender, { deviceId: 'a', name: 'A' });
    const win = fixture.windows[0];
    call(REMOTE_VIEWER.READY, win);
    call(REMOTE_VIEWER.PRESENTED, win);
    const { generation } = call(REMOTE_VIEWER.STATE, win);
    await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'start', displayId: 'screen' });
    let settle!: () => void;
    vi.mocked(remoteInvoke).mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          settle = () =>
            outcome === 'resolve'
              ? resolve({ ok: true, result: {} })
              : reject(new Error('INVOKE_TIMEOUT'));
        }),
    );
    call(REMOTE_VIEWER.CLOSE, win, generation);
    expect(win.isVisible()).toBe(false);
    expect(call(REMOTE_VIEWER.STATE, win).active).toBe(false);
    manager.open(sender, { deviceId: 'a', name: 'A' });
    expect(win.isVisible()).toBe(true);
    settle();
    await Promise.resolve();
    await Promise.resolve();
    expect(win.isVisible()).toBe(true);
    expect(call(REMOTE_VIEWER.STATE, win).active).toBe(true);
  },
);
it('routes native close and the close shortcut to confirmation without ending the lease', async () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const state = call(REMOTE_VIEWER.STATE, win);
  const preventDefault = vi.fn();
  win.emit('close', { preventDefault });
  win.webContents.emit(
    'before-input-event',
    { preventDefault },
    {
      type: 'keyDown',
      code: 'KeyW',
      control: true,
    },
  );
  expect(preventDefault).toHaveBeenCalledTimes(2);
  expect(win.webContents.send).toHaveBeenCalledWith(
    REMOTE_VIEWER.CLOSE_REQUESTED,
    state.generation,
  );
  expect(win.isVisible()).toBe(true);
  expect(call(REMOTE_VIEWER.STATE, win).active).toBe(true);
  await call(REMOTE_VIEWER.CLOSE, win, state.generation - 1);
  expect(win.isVisible()).toBe(true);
  await call(REMOTE_VIEWER.CLOSE, win, state.generation);
  expect(win.isVisible()).toBe(false);
  manager.open(sender, { deviceId: 'a', name: 'A' });
  await call(REMOTE_VIEWER.CLOSE, win, state.generation);
  expect(call(REMOTE_VIEWER.STATE, win).active).toBe(true);
  expect(win.isVisible()).toBe(true);
});
it('lets the focused remote keyboard own Cmd/Ctrl+W until focus is released', () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  const press = () => {
    const preventDefault = vi.fn();
    win.webContents.emit(
      'before-input-event',
      { preventDefault },
      { type: 'keyDown', code: 'KeyW', meta: true },
    );
    return preventDefault;
  };
  call(REMOTE_VIEWER.INPUT_FOCUS, win, generation, true);
  expect(win.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(true);
  expect(press()).not.toHaveBeenCalled();
  expect(win.webContents.send).not.toHaveBeenCalledWith(REMOTE_VIEWER.CLOSE_REQUESTED, generation);
  call(REMOTE_VIEWER.INPUT_FOCUS, win, generation, false);
  expect(win.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
  expect(press()).toHaveBeenCalledOnce();
  expect(win.webContents.send).toHaveBeenCalledWith(REMOTE_VIEWER.CLOSE_REQUESTED, generation);
  call(REMOTE_VIEWER.INPUT_FOCUS, win, generation, true);
  win.emit('blur');
  expect(win.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
  expect(press()).toHaveBeenCalledOnce();
});
it.each([
  [
    'a renderer crash',
    (win: any) => win.webContents.emit('render-process-gone', {}, { reason: 'crashed' }),
  ],
  [
    'a main-frame navigation',
    (win: any) => win.webContents.emit('did-start-navigation', {}, 'about:blank', false, true),
  ],
])('restores the local close shortcut after %s retires a captured viewer', (_name, retire) => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  call(REMOTE_VIEWER.INPUT_FOCUS, win, call(REMOTE_VIEWER.STATE, win).generation, true);
  retire(win);
  expect(win.webContents.setIgnoreMenuShortcuts).toHaveBeenLastCalledWith(false);
  const preventDefault = vi.fn();
  win.webContents.emit(
    'before-input-event',
    { preventDefault },
    { type: 'keyDown', code: 'KeyW', meta: true },
  );
  expect(preventDefault).toHaveBeenCalledOnce();
});
// #15605（unit）：默认预热路径未覆盖关闭自动补窗的桌面入口。首次打开一台设备
// 只建一个窗口，内容就绪后再显示，再次打开同一设备无需额外的隐藏窗口。
it('opens and reuses just the requested viewer with spare replenishment off', () => {
  const sender = { id: 100 } as Electron.WebContents;
  manager = new RemoteDesktopViewerWindows((value) => value === sender, false);
  manager.register();
  expect(fixture.windows).toHaveLength(0);
  const target = { deviceId: 'a', name: 'A' };
  manager.open(sender, target);
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  expect(win.isVisible()).toBe(false);
  call(REMOTE_VIEWER.PRESENTED, win);
  expect(win.isVisible()).toBe(true);
  manager.open(sender, target);
  expect(fixture.windows).toHaveLength(1);
  expect(fixture.calls).toHaveLength(0);
});

it('prewarms without network or focus, reuses the target window and cleans only its lease', async () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.prewarm();
  const a = fixture.windows[0];
  call(REMOTE_VIEWER.READY, a);
  call(REMOTE_VIEWER.PRESENTED, a);
  expect(fixture.calls).toHaveLength(0);
  expect(a.focus).not.toHaveBeenCalled();
  expect(a.isVisible()).toBe(false);
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const size = fixture.windows.length;
  manager.open(sender, { deviceId: 'a', name: 'A' });
  expect(fixture.windows).toHaveLength(size);
  const aState = call(REMOTE_VIEWER.STATE, a);
  await call(REMOTE_VIEWER.REQUEST, a, aState.generation, { op: 'start', displayId: 'screen' });
  manager.open(sender, { deviceId: 'b', name: 'B' });
  const b = fixture.windows[1];
  call(REMOTE_VIEWER.READY, b);
  call(REMOTE_VIEWER.PRESENTED, b);
  const bState = call(REMOTE_VIEWER.STATE, b);
  await call(REMOTE_VIEWER.REQUEST, b, bState.generation, { op: 'start', displayId: 'screen' });
  call(REMOTE_VIEWER.CLOSE, a, aState.generation);
  await Promise.resolve();
  expect(call(REMOTE_VIEWER.STATE, b).active).toBe(true);
  expect(fixture.calls.filter((c) => c[2][0].op === 'stop').map((c) => c[0])).toEqual(['a']);
  expect(a.isDestroyed()).toBe(false);
});
it('rejects subframes and stale window/account generations even with a valid channel', async () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const a = fixture.windows[0];
  call(REMOTE_VIEWER.READY, a);
  call(REMOTE_VIEWER.PRESENTED, a);
  await expect(
    fixture.handlers.get(REMOTE_VIEWER.REQUEST)!({ sender: a.webContents, senderFrame: {} }, 1, {
      op: 'capabilities',
    }),
  ).rejects.toThrow('Invalid viewer');
  const state = call(REMOTE_VIEWER.STATE, a);
  expect(() => fixture.handlers.get(REMOTE_VIEWER.LINK)!({
    sender: a.webContents, senderFrame: {},
  }, state.generation)).toThrow('Invalid viewer');
  fixture.direct.mockClear().mockReturnValueOnce(true);
  expect(call(REMOTE_VIEWER.LINK, a, state.generation, 'other')).toBe(true);
  expect(fixture.direct).toHaveBeenCalledExactlyOnceWith('a');
  expect(call(REMOTE_VIEWER.LINK, a, state.generation + 1)).toBe(false);
  expect(fixture.direct).toHaveBeenCalledTimes(1);
  expect(call(REMOTE_VIEWER.LINK, a, state.generation)).toBe(false);
  fixture.owner = 'b:2';
  expect(call(REMOTE_VIEWER.LINK, a, state.generation)).toBe(false);
  expect(fixture.direct).toHaveBeenCalledTimes(2);
  await expect(
    call(REMOTE_VIEWER.REQUEST, a, state.generation, { op: 'capabilities' }),
  ).rejects.toThrow('DESKTOP_STOPPED');
  expect(fixture.calls).toHaveLength(0);
});

it('resizes only the bound active viewer and clamps actual size to the display work area', () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  call(REMOTE_VIEWER.RESIZE, win, generation, 1280, 780);
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 50, width: 1280, height: 800 });
  call(REMOTE_VIEWER.RESIZE, win, generation, 3840, 2220);
  expect(win.setBounds).toHaveBeenLastCalledWith({ x: 0, y: 0, width: 1920, height: 1080 });
  expect(() => call(REMOTE_VIEWER.RESIZE, win, generation, NaN, 600)).toThrow(
    'Invalid viewer size',
  );
  expect(() => call(REMOTE_VIEWER.RESIZE, win, generation - 1, 800, 600)).toThrow(
    'DESKTOP_STOPPED',
  );
  expect(() =>
    fixture.handlers.get(REMOTE_VIEWER.RESIZE)!(
      { sender: win.webContents, senderFrame: {} },
      generation,
      800,
      600,
    ),
  ).toThrow('Invalid viewer');
});

it('waits for fullscreen exit and rejects delayed resize after a session replacement', () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  win.isFullScreen = () => true;
  call(REMOTE_VIEWER.RESIZE, win, generation, 1280, 780);
  expect(win.setFullScreen).toHaveBeenCalledWith(false);
  expect(win.setBounds).not.toHaveBeenCalled();
  win.emit('leave-full-screen');
  expect(win.setBounds).toHaveBeenCalledOnce();
  call(REMOTE_VIEWER.RESIZE, win, generation, 1280, 780);
  manager.reset();
  win.setBounds.mockClear();
  win.emit('leave-full-screen');
  expect(win.setBounds).not.toHaveBeenCalled();
});

it('keeps the session through native hide/minimize, forwards visibility, and ends only on close', async () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const state = call(REMOTE_VIEWER.STATE, win);
  await call(REMOTE_VIEWER.REQUEST, win, state.generation, { op: 'start', displayId: 'screen' });
  // macOS reports Space switches and native fullscreen transitions as hide/show.
  win.webContents.send.mockClear();
  for (const name of ['hide', 'show', 'minimize', 'restore']) win.emit(name);
  await Promise.resolve();
  // The page pauses the host's video instead; the lease is untouched.
  expect(
    win.webContents.send.mock.calls.filter(
      ([channel]: [string]) => channel === REMOTE_VIEWER.HIDDEN,
    ),
  ).toEqual([
    [REMOTE_VIEWER.HIDDEN, true],
    [REMOTE_VIEWER.HIDDEN, false],
    [REMOTE_VIEWER.HIDDEN, true],
    [REMOTE_VIEWER.HIDDEN, false],
  ]);
  expect(call(REMOTE_VIEWER.STATE, win)).toMatchObject({
    active: true,
    generation: state.generation,
  });
  expect(fixture.calls.filter((c) => c[2][0].op === 'stop')).toHaveLength(0);
  await call(REMOTE_VIEWER.CLOSE, win, state.generation);
  await Promise.resolve();
  expect(call(REMOTE_VIEWER.STATE, win).active).toBe(false);
  expect(fixture.calls.filter((c) => c[2][0].op === 'stop')).toHaveLength(1);
});

it('opens sibling display windows, manages single audio owner, syncs preferences, and suppresses lockOnExit until the last window closes', async () => {
  const sender: any = { id: 100 };
  fixture.lockOnExit = true;
  let leaseCount = 0;
  vi.mocked(remoteInvoke).mockImplementation(async (device, _channel, [req]: any[]) => {
    fixture.calls.push([device, _channel, [req]]);
    if (req.op === 'capabilities') {
      return {
        ok: true,
        result: {
          version: 1,
          enabled: true,
          canControl: true,
          platform: 'win32',
          multiDisplay: true,
          lockOnExit: true,
          displays: [
            { id: 'd1', name: 'Left', width: 1920, height: 1080 },
            { id: 'd2', name: 'Right', width: 1920, height: 1080 },
          ],
        },
      };
    }
    if (req.op === 'start') {
      leaseCount += 1;
      return {
        ok: true,
        result: {
          lease: `lease-${leaseCount}`,
          display: { id: req.displayId, name: req.displayId === 'd1' ? 'Left' : 'Right', width: 1920, height: 1080 },
          controlling: true,
        },
      };
    }
    return { ok: true, result: { ok: true } };
  });

  manager = new RemoteDesktopViewerWindows((value) => value === sender, false);
  manager.register();
  manager.open(sender, { deviceId: 'host-1', name: 'XD-PC' });
  const win1 = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win1);
  call(REMOTE_VIEWER.PRESENTED, win1);
  const state1 = call(REMOTE_VIEWER.STATE, win1);
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'start', displayId: 'd1', multiDisplay: true });

  await expect(
    call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'missing' }),
  ).rejects.toThrow('Invalid display target');

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  expect(fixture.windows).toHaveLength(2);
  const win2 = fixture.windows[1];
  call(REMOTE_VIEWER.READY, win2);
  call(REMOTE_VIEWER.PRESENTED, win2);
  const state2 = call(REMOTE_VIEWER.STATE, win2);
  expect(state2.target).toEqual({ deviceId: 'host-1', name: 'XD-PC', displayId: 'd2' });
  expect(state2.audioOwner).toBe(false);
  expect(state2.siblingDisplays).toEqual(['d1']);
  expect(state2.ownedDisplays).toEqual(['d2']);
  expect(state2.hasSiblingWindows).toBe(true);
  expect(state2.windowRole).toBe('child');

  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'start', displayId: 'd2', multiDisplay: true });

  await call(REMOTE_VIEWER.PREFERENCES, win1, state1.generation, { hostMute: true });
  const win2Prefs = await call(REMOTE_VIEWER.PREFERENCES, win2, state2.generation);
  expect(win2Prefs.hostMute).toBe(true);

  await expect(
    call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, action: 'unknown', displayId: 'd2' }),
  ).rejects.toThrow('Invalid display action');

  const state1Updated = call(REMOTE_VIEWER.STATE, win1);
  expect(state1Updated.audioOwner).toBe(true);
  expect(state1Updated.siblingDisplays).toEqual(['d2']);
  expect(state1Updated.ownedDisplays).toBeUndefined();
  expect(state1Updated.hasSiblingWindows).toBe(true);
  expect(state1Updated.windowRole).toBe('primary');

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  expect(fixture.windows).toHaveLength(2);

  win2.emit('close', { preventDefault: vi.fn() });
  await vi.waitFor(() => {
    expect(win2.isVisible()).toBe(false);
    expect(call(REMOTE_VIEWER.STATE, win1).siblingDisplays).toBeUndefined();
  });
  expect(win2.webContents.send).not.toHaveBeenCalledWith(
    REMOTE_VIEWER.CLOSE_REQUESTED,
    state2.generation,
  );
  const stopAfterChildClose = fixture.calls
    .filter(([, , [req]]) => req.op === 'stop')
    .map(([, , [req]]) => req);
  expect(stopAfterChildClose).toEqual([{ op: 'stop', lease: 'lease-2' }]);
  expect(call(REMOTE_VIEWER.STATE, win1).hasSiblingWindows).toBeUndefined();

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  call(REMOTE_VIEWER.READY, win2);
  call(REMOTE_VIEWER.PRESENTED, win2);
  const state2Again = call(REMOTE_VIEWER.STATE, win2);
  await call(REMOTE_VIEWER.REQUEST, win2, state2Again.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2, state2Again.generation, { op: 'start', displayId: 'd2', multiDisplay: true });

  win1.emit('close', { preventDefault: vi.fn() });
  expect(win1.webContents.send).toHaveBeenCalledWith(
    REMOTE_VIEWER.CLOSE_REQUESTED,
    state1.generation,
  );

  await call(REMOTE_VIEWER.CLOSE, win1, state1.generation);
  const stopAfterPrimaryClose = fixture.calls
    .filter(([, , [req]]) => req.op === 'stop')
    .map(([, , [req]]) => req);
  expect(stopAfterPrimaryClose).toEqual([
    { op: 'stop', lease: 'lease-2' },
    { op: 'stop', lease: 'lease-3' },
    { op: 'stop', lease: 'lease-1', lockScreen: true },
  ]);
  expect(call(REMOTE_VIEWER.STATE, win1).active).toBe(false);
  expect(call(REMOTE_VIEWER.STATE, win2).active).toBe(false);
});

it('docks detached windows back via cross-window drop or merge without lockScreen', async () => {
  const sender: any = { id: 101 };
  fixture.lockOnExit = true;
  let leaseCount = 0;
  vi.mocked(remoteInvoke).mockImplementation(async (device, _channel, [req]: any[]) => {
    fixture.calls.push([device, _channel, [req]]);
    if (req.op === 'capabilities') {
      return {
        ok: true,
        result: {
          version: 1,
          enabled: true,
          canControl: true,
          platform: 'win32',
          multiDisplay: true,
          lockOnExit: true,
          displays: [
            { id: 'd1', name: 'Left', width: 1920, height: 1080 },
            { id: 'd2', name: 'Right', width: 1920, height: 1080 },
          ],
        },
      };
    }
    if (req.op === 'start') {
      leaseCount += 1;
      return {
        ok: true,
        result: {
          lease: `lease-${leaseCount}`,
          display: { id: req.displayId, name: req.displayId === 'd1' ? 'Left' : 'Right', width: 1920, height: 1080 },
          controlling: true,
        },
      };
    }
    return { ok: true, result: { ok: true } };
  });

  manager = new RemoteDesktopViewerWindows((value) => value === sender, false);
  manager.register();
  manager.open(sender, { deviceId: 'host-1', name: 'XD-PC' });
  const win1 = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win1);
  call(REMOTE_VIEWER.PRESENTED, win1);
  const state1 = call(REMOTE_VIEWER.STATE, win1);
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'start', displayId: 'd1', multiDisplay: true });

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2', screenX: 1600, screenY: 200 });
  expect(fixture.windows).toHaveLength(2);
  const win2 = fixture.windows[1];
  call(REMOTE_VIEWER.READY, win2);
  call(REMOTE_VIEWER.PRESENTED, win2);
  const state2 = call(REMOTE_VIEWER.STATE, win2);
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'start', displayId: 'd2', multiDisplay: true });

  const win1Bounds = win1.getBounds();
  const canvasHoverHit = await call(REMOTE_VIEWER.OPEN, win2, {
    generation: state2.generation,
    action: 'dragHover',
    screenX: win1Bounds.x + 120,
    screenY: win1Bounds.y + 300,
  });
  expect(canvasHoverHit).toBe(false);
  expect(call(REMOTE_VIEWER.STATE, win1).dropTarget).toBeUndefined();

  const hoverHit = await call(REMOTE_VIEWER.OPEN, win2, {
    generation: state2.generation,
    action: 'dragHover',
    screenX: win1Bounds.x + 120,
    screenY: win1Bounds.y + 24,
  });
  expect(hoverHit).toBe(true);
  expect(call(REMOTE_VIEWER.STATE, win1).dropTarget).toBe(true);
  await call(REMOTE_VIEWER.OPEN, win2, {
    generation: state2.generation,
    action: 'dragClear',
  });
  expect(call(REMOTE_VIEWER.STATE, win1).dropTarget).toBeUndefined();

  await call(REMOTE_VIEWER.OPEN, win2, {
    generation: state2.generation,
    displayId: 'd2',
    screenX: win1Bounds.x + 120,
    screenY: win1Bounds.y + 24,
  });
  const stopsAfterDock = fixture.calls
    .filter(([, , [req]]) => req.op === 'stop')
    .map(([, , [req]]) => req);
  expect(stopsAfterDock).toEqual([{ op: 'stop', lease: 'lease-2' }]);
  const dockedState1 = call(REMOTE_VIEWER.STATE, win1);
  expect(dockedState1.siblingDisplays).toBeUndefined();
  expect(dockedState1.ownedDisplays).toBeUndefined();
  expect(dockedState1.activateDisplayId).toBe('d2');
  expect(dockedState1.activateDisplaySeq).toBeGreaterThan(0);

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2', screenX: 1600, screenY: 200 });
  const win2Reopened = fixture.windows[1];
  call(REMOTE_VIEWER.READY, win2Reopened);
  call(REMOTE_VIEWER.PRESENTED, win2Reopened);
  const state2Reopened = call(REMOTE_VIEWER.STATE, win2Reopened);
  await call(REMOTE_VIEWER.REQUEST, win2Reopened, state2Reopened.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2Reopened, state2Reopened.generation, { op: 'start', displayId: 'd2', multiDisplay: true });

  await call(REMOTE_VIEWER.OPEN, win2Reopened, {
    generation: state2Reopened.generation,
    action: 'merge',
    displayId: 'd2',
  });
  const stopsAfterSelfMerge = fixture.calls
    .filter(([, , [req]]) => req.op === 'stop')
    .map(([, , [req]]) => req);
  expect(stopsAfterSelfMerge).toEqual([
    { op: 'stop', lease: 'lease-2' },
    { op: 'stop', lease: 'lease-3' },
  ]);
  expect(call(REMOTE_VIEWER.STATE, win1).siblingDisplays).toBeUndefined();

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  call(REMOTE_VIEWER.READY, win2Reopened);
  call(REMOTE_VIEWER.PRESENTED, win2Reopened);
  const state2ForMergeAll = call(REMOTE_VIEWER.STATE, win2Reopened);
  await call(REMOTE_VIEWER.REQUEST, win2Reopened, state2ForMergeAll.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2Reopened, state2ForMergeAll.generation, { op: 'start', displayId: 'd2', multiDisplay: true });
  await call(REMOTE_VIEWER.OPEN, win2Reopened, {
    generation: state2ForMergeAll.generation,
    action: 'mergeAll',
  });
  expect(call(REMOTE_VIEWER.STATE, win1).active).toBe(true);
  expect(call(REMOTE_VIEWER.STATE, win1).siblingDisplays).toBeUndefined();
  expect(call(REMOTE_VIEWER.STATE, win2Reopened).active).toBe(false);

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  call(REMOTE_VIEWER.READY, win2Reopened);
  call(REMOTE_VIEWER.PRESENTED, win2Reopened);
  const state2ForClose = call(REMOTE_VIEWER.STATE, win2Reopened);
  await call(REMOTE_VIEWER.REQUEST, win2Reopened, state2ForClose.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2Reopened, state2ForClose.generation, { op: 'start', displayId: 'd2', multiDisplay: true });
  await call(REMOTE_VIEWER.CLOSE, win2Reopened, state2ForClose.generation);
  expect(call(REMOTE_VIEWER.STATE, win1).active).toBe(true);
  expect(call(REMOTE_VIEWER.STATE, win1).siblingDisplays).toBeUndefined();
  expect(call(REMOTE_VIEWER.STATE, win2Reopened).active).toBe(false);
});

it('pushes synchronized preferences to sibling renderers bidirectionally and syncs sibling heartbeats', async () => {
  const sender: any = { id: 103 };
  let leaseCount = 0;
  vi.mocked(remoteInvoke).mockImplementation(async (...args: any[]) => {
    args[3]?.preSend?.();
    fixture.calls.push(args);
    const req = args[2][0];
    if (req.op === 'capabilities') {
      return {
        ok: true,
        result: {
          enabled: true,
          platform: 'darwin',
          multiDisplay: true,
          hostMute: true,
          lockOnExit: true,
          displays: [
            { id: 'd1', name: 'Left', width: 1920, height: 1080 },
            { id: 'd2', name: 'Right', width: 1920, height: 1080 },
          ],
        },
      };
    }
    if (req.op === 'start') {
      leaseCount += 1;
      return {
        ok: true,
        result: {
          lease: `lease-${leaseCount}`,
          display: {
            id: req.displayId,
            name: req.displayId === 'd1' ? 'Left' : 'Right',
            width: 1920,
            height: 1080,
          },
          controlling: true,
        },
      };
    }
    return { ok: true, result: { controlling: true } };
  });

  manager = new RemoteDesktopViewerWindows((value) => value === sender, false);
  manager.register();
  manager.open(sender, { deviceId: 'host-mac', name: 'Mac Mini' });
  const win1 = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win1);
  call(REMOTE_VIEWER.PRESENTED, win1);
  const state1 = call(REMOTE_VIEWER.STATE, win1);
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, {
    op: 'start',
    displayId: 'd1',
    multiDisplay: true,
  });

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  const win2 = fixture.windows[1];
  call(REMOTE_VIEWER.READY, win2);
  call(REMOTE_VIEWER.PRESENTED, win2);
  const state2 = call(REMOTE_VIEWER.STATE, win2);
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, {
    op: 'start',
    displayId: 'd2',
    multiDisplay: true,
  });

  win1.webContents.send.mockClear();
  win2.webContents.send.mockClear();

  await call(REMOTE_VIEWER.PREFERENCES, win1, state1.generation, { hostMute: true });
  const win2ActiveCalls = win2.webContents.send.mock.calls.filter(
    ([channel]: [string]) => channel === REMOTE_VIEWER.ACTIVE,
  );
  expect(win2ActiveCalls).toHaveLength(1);
  expect(win2ActiveCalls[0][1].preferences.hostMute).toBe(true);
  expect(call(REMOTE_VIEWER.STATE, win2).preferences.hostMute).toBe(true);
  expect(
    win1.webContents.send.mock.calls.filter(
      ([channel]: [string]) => channel === REMOTE_VIEWER.ACTIVE,
    ),
  ).toHaveLength(0);

  win1.webContents.send.mockClear();
  win2.webContents.send.mockClear();

  await call(REMOTE_VIEWER.PREFERENCES, win2, state2.generation, { hostMute: false });
  const win1ActiveCalls = win1.webContents.send.mock.calls.filter(
    ([channel]: [string]) => channel === REMOTE_VIEWER.ACTIVE,
  );
  expect(win1ActiveCalls).toHaveLength(1);
  expect(win1ActiveCalls[0][1].preferences.hostMute).toBe(false);
  expect(call(REMOTE_VIEWER.STATE, win1).preferences.hostMute).toBe(false);

  fixture.calls.length = 0;
  win2.webContents.send.mockClear();
  await call(REMOTE_VIEWER.PREFERENCES, win1, state1.generation, { lockOnExit: true });
  await vi.waitFor(() => {
    expect(
      fixture.calls.some(
        ([, , [req]]) =>
          req.op === 'heartbeat' && req.lease === 'lease-2' && req.lockOnExit === true,
      ),
    ).toBe(true);
  });
  expect(call(REMOTE_VIEWER.STATE, win2).preferences.lockOnExit).toBe(true);

  win1.webContents.send.mockClear();
  win2.webContents.send.mockClear();
  await call(REMOTE_VIEWER.PREFERENCES, win1, state1.generation, { clipboardSync: true });
  const win2ClipboardCalls = win2.webContents.send.mock.calls.filter(
    ([channel]: [string]) => channel === REMOTE_VIEWER.ACTIVE,
  );
  expect(win2ClipboardCalls).toHaveLength(1);
  expect(win2ClipboardCalls[0][1].preferences.clipboardSync).toBe(true);
  expect(call(REMOTE_VIEWER.STATE, win2).preferences.clipboardSync).toBe(true);

  win1.webContents.send.mockClear();
  win2.webContents.send.mockClear();
  await call(REMOTE_VIEWER.PREFERENCES, win2, state2.generation, { clipboardSync: false });
  const win1ClipboardCalls = win1.webContents.send.mock.calls.filter(
    ([channel]: [string]) => channel === REMOTE_VIEWER.ACTIVE,
  );
  expect(win1ClipboardCalls).toHaveLength(1);
  expect(win1ClipboardCalls[0][1].preferences.clipboardSync).toBe(false);
  expect(call(REMOTE_VIEWER.STATE, win1).preferences.clipboardSync).toBe(false);
});

it('activates the requested inactive display when reusing a multi-tab sibling window via openDisplay or open', async () => {
  const sender: any = { id: 104 };
  let leaseCount = 0;
  const displays = [
    { id: 'd1', name: 'Left', width: 1920, height: 1080 },
    { id: 'd2', name: 'Center', width: 1920, height: 1080 },
    { id: 'd3', name: 'Right', width: 1920, height: 1080 },
  ];
  vi.mocked(remoteInvoke).mockImplementation(async (device, _channel, [req]: any[]) => {
    fixture.calls.push([device, _channel, [req]]);
    if (req.op === 'capabilities') {
      return {
        ok: true,
        result: {
          version: 1,
          enabled: true,
          canControl: true,
          platform: 'win32',
          multiDisplay: true,
          displays,
        },
      };
    }
    if (req.op === 'start') {
      leaseCount += 1;
      const display = displays.find((item) => item.id === req.displayId) ?? displays[0];
      return {
        ok: true,
        result: {
          lease: `lease-${leaseCount}`,
          display,
          controlling: true,
        },
      };
    }
    if (req.op === 'switchDisplay') {
      const display = displays.find((item) => item.id === req.displayId) ?? displays[0];
      return {
        ok: true,
        result: {
          lease: req.lease,
          display,
          controlling: true,
          videoKept: true,
        },
      };
    }
    return { ok: true, result: { ok: true } };
  });

  manager = new RemoteDesktopViewerWindows((value) => value === sender, false);
  manager.register();
  manager.open(sender, { deviceId: 'host-3', name: 'Triple-PC' });
  const win1 = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win1);
  call(REMOTE_VIEWER.PRESENTED, win1);
  const state1 = call(REMOTE_VIEWER.STATE, win1);
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'start', displayId: 'd1', multiDisplay: true });

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2', screenX: 1600, screenY: 200 });
  const win2 = fixture.windows[1];
  call(REMOTE_VIEWER.READY, win2);
  call(REMOTE_VIEWER.PRESENTED, win2);
  const state2 = call(REMOTE_VIEWER.STATE, win2);
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'start', displayId: 'd2', multiDisplay: true });

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd3', screenX: 2200, screenY: 200 });
  const win3 = fixture.windows[2];
  call(REMOTE_VIEWER.READY, win3);
  call(REMOTE_VIEWER.PRESENTED, win3);
  const state3 = call(REMOTE_VIEWER.STATE, win3);
  await call(REMOTE_VIEWER.REQUEST, win3, state3.generation, { op: 'capabilities' });
  await call(REMOTE_VIEWER.REQUEST, win3, state3.generation, { op: 'start', displayId: 'd3', multiDisplay: true });

  win2.getBounds = () => ({ x: 1400, y: 100, width: 1000, height: 700 });
  const win2Bounds = win2.getBounds();
  await call(REMOTE_VIEWER.OPEN, win3, {
    generation: state3.generation,
    displayId: 'd3',
    screenX: win2Bounds.x + 120,
    screenY: win2Bounds.y + 24,
  });
  expect(call(REMOTE_VIEWER.STATE, win2).ownedDisplays).toEqual(['d2', 'd3']);

  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, {
    op: 'switchDisplay',
    lease: 'lease-2',
    displayId: 'd3',
  });
  await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, {
    op: 'switchDisplay',
    lease: 'lease-2',
    displayId: 'd2',
  });

  const beforeSeq = call(REMOTE_VIEWER.STATE, win2).activateDisplaySeq ?? 0;
  win2.webContents.send.mockClear();
  win2.focus.mockClear();

  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd3' });
  expect(fixture.windows).toHaveLength(3);
  expect(call(REMOTE_VIEWER.STATE, win3).active).toBe(false);
  const afterOpenDisplay = call(REMOTE_VIEWER.STATE, win2);
  expect(afterOpenDisplay.activateDisplayId).toBe('d3');
  expect(afterOpenDisplay.activateDisplaySeq).toBeGreaterThan(beforeSeq);
  expect(
    win2.webContents.send.mock.calls.some(
      ([channel, payload]: [string, any]) =>
        channel === REMOTE_VIEWER.ACTIVE &&
        payload.activateDisplayId === 'd3' &&
        payload.activateDisplaySeq === afterOpenDisplay.activateDisplaySeq,
    ),
  ).toBe(true);
  expect(win2.focus).toHaveBeenCalled();

  win2.webContents.send.mockClear();
  await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2' });
  const afterOverride = call(REMOTE_VIEWER.STATE, win2);
  expect(afterOverride.activateDisplayId).toBe('d2');
  expect(afterOverride.activateDisplaySeq).toBeGreaterThan(afterOpenDisplay.activateDisplaySeq);

  win2.webContents.send.mockClear();
  win2.focus.mockClear();
  manager.open(sender, { deviceId: 'host-3', name: 'Triple-PC', displayId: 'd3' });
  expect(fixture.windows).toHaveLength(3);
  expect(call(REMOTE_VIEWER.STATE, win3).active).toBe(false);
  const afterDirectOpen = call(REMOTE_VIEWER.STATE, win2);
  expect(afterDirectOpen.activateDisplayId).toBe('d3');
  expect(afterDirectOpen.activateDisplaySeq).toBeGreaterThan(afterOverride.activateDisplaySeq);
  expect(
    win2.webContents.send.mock.calls.some(
      ([channel, payload]: [string, any]) =>
        channel === REMOTE_VIEWER.ACTIVE &&
        payload.activateDisplayId === 'd3' &&
        payload.activateDisplaySeq === afterDirectOpen.activateDisplaySeq,
    ),
  ).toBe(true);
  expect(win2.focus).toHaveBeenCalled();
});

it('aborts display transfer and rolls back ownership when source switch or close does not release the display', async () => {
  vi.useFakeTimers();
  try {
    const sender: any = { id: 105 };
    let leaseCount = 0;
    const displays = [
      { id: 'd1', name: 'Left', width: 1920, height: 1080 },
      { id: 'd2', name: 'Center', width: 1920, height: 1080 },
      { id: 'd3', name: 'Right', width: 1920, height: 1080 },
    ];
    vi.mocked(remoteInvoke).mockImplementation(async (device, _channel, [req]: any[]) => {
      fixture.calls.push([device, _channel, [req]]);
      if (req.op === 'capabilities') {
        return {
          ok: true,
          result: {
            version: 1,
            enabled: true,
            canControl: true,
            platform: 'win32',
            multiDisplay: true,
            displays,
          },
        };
      }
      if (req.op === 'start') {
        leaseCount += 1;
        const display = displays.find((item) => item.id === req.displayId) ?? displays[0];
        return {
          ok: true,
          result: {
            lease: `lease-${leaseCount}`,
            display,
            controlling: true,
          },
        };
      }
      return { ok: true, result: { ok: true } };
    });

    manager = new RemoteDesktopViewerWindows((value) => value === sender, false);
    manager.register();
    manager.open(sender, { deviceId: 'host-timeout', name: 'Timeout-PC' });
    const win1 = fixture.windows[0];
    call(REMOTE_VIEWER.READY, win1);
    call(REMOTE_VIEWER.PRESENTED, win1);
    const state1 = call(REMOTE_VIEWER.STATE, win1);
    await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'capabilities' });
    await call(REMOTE_VIEWER.REQUEST, win1, state1.generation, { op: 'start', displayId: 'd1', multiDisplay: true });

    await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd2', screenX: 1600, screenY: 200 });
    const win2 = fixture.windows[1];
    win2.getBounds = () => ({ x: 1400, y: 100, width: 1000, height: 700 });
    call(REMOTE_VIEWER.READY, win2);
    call(REMOTE_VIEWER.PRESENTED, win2);
    const state2 = call(REMOTE_VIEWER.STATE, win2);
    await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'capabilities' });
    await call(REMOTE_VIEWER.REQUEST, win2, state2.generation, { op: 'start', displayId: 'd2', multiDisplay: true });

    await call(REMOTE_VIEWER.OPEN, win1, { generation: state1.generation, displayId: 'd3', screenX: 2200, screenY: 200 });
    const win3 = fixture.windows[2];
    call(REMOTE_VIEWER.READY, win3);
    call(REMOTE_VIEWER.PRESENTED, win3);
    const state3 = call(REMOTE_VIEWER.STATE, win3);
    await call(REMOTE_VIEWER.REQUEST, win3, state3.generation, { op: 'capabilities' });
    await call(REMOTE_VIEWER.REQUEST, win3, state3.generation, { op: 'start', displayId: 'd3', multiDisplay: true });

    const win2Bounds = win2.getBounds();
    await call(REMOTE_VIEWER.OPEN, win3, {
      generation: state3.generation,
      displayId: 'd3',
      screenX: win2Bounds.x + 120,
      screenY: win2Bounds.y + 24,
    });
    expect(call(REMOTE_VIEWER.STATE, win2).ownedDisplays).toEqual(['d2', 'd3']);

    win1.focus.mockClear();
    const beforeWin1ActivateSeq = call(REMOTE_VIEWER.STATE, win1).activateDisplaySeq ?? 0;
    const transferTimeout = call(REMOTE_VIEWER.OPEN, win1, {
      generation: state1.generation,
      action: 'merge',
      displayId: 'd2',
    });
    await vi.advanceTimersByTimeAsync(2500);
    await transferTimeout;

    const afterTimeoutWin1 = call(REMOTE_VIEWER.STATE, win1);
    const afterTimeoutWin2 = call(REMOTE_VIEWER.STATE, win2);
    expect(afterTimeoutWin1.activateDisplaySeq ?? 0).toBe(beforeWin1ActivateSeq);
    expect(afterTimeoutWin1.activateDisplayId).toBeUndefined();
    expect(win1.focus).not.toHaveBeenCalled();
    expect(afterTimeoutWin2.ownedDisplays).toEqual(['d2', 'd3']);
    expect(afterTimeoutWin1.siblingDisplays).toEqual(['d2', 'd3']);

    await call(REMOTE_VIEWER.OPEN, win1, {
      generation: state1.generation,
      action: 'merge',
      displayId: 'd3',
    });
    expect(call(REMOTE_VIEWER.STATE, win2).ownedDisplays).toEqual(['d2']);

    const entries = [...(manager as any).entries] as Array<any>;
    const win2Entry = entries.find((entry) => entry.window === win2);
    vi.spyOn(win2Entry.connection, 'closeAndWait').mockResolvedValueOnce(undefined);

    win1.focus.mockClear();
    const beforeCloseFailSeq = call(REMOTE_VIEWER.STATE, win1).activateDisplaySeq ?? 0;
    await call(REMOTE_VIEWER.OPEN, win1, {
      generation: state1.generation,
      action: 'merge',
      displayId: 'd2',
    });

    const afterCloseFailWin1 = call(REMOTE_VIEWER.STATE, win1);
    const afterCloseFailWin2 = call(REMOTE_VIEWER.STATE, win2);
    expect(afterCloseFailWin1.activateDisplaySeq ?? 0).toBe(beforeCloseFailSeq);
    expect(win1.focus).not.toHaveBeenCalled();
    expect(afterCloseFailWin2.active).toBe(true);
    expect(afterCloseFailWin2.ownedDisplays).toEqual(['d2']);
    expect(afterCloseFailWin1.siblingDisplays).toEqual(['d2']);
  } finally {
    vi.useRealTimers();
  }
});

it('registers direct media attempts via REMOTE_VIEWER.ICE without loading TURN config', async () => {
  const sender: any = { id: 100 };
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'Studio' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'start', displayId: 'screen' });

  await expect(call(REMOTE_VIEWER.ICE, win, generation, '1', 'yes')).rejects.toThrow(
    'Invalid direct flag',
  );
  await expect(call(REMOTE_VIEWER.ICE, win, generation, '1')).resolves.toEqual({ kind: 'stun' });
  expect(fixture.loadIce).toHaveBeenCalledExactlyOnceWith('a');

  fixture.loadIce.mockClear();
  await expect(call(REMOTE_VIEWER.ICE, win, generation, '2', true)).resolves.toEqual({
    kind: 'stun',
  });
  expect(fixture.loadIce).not.toHaveBeenCalled();

  await expect(
    call(
      REMOTE_VIEWER.REQUEST,
      win,
      generation,
      { op: 'offer', lease: 'lease-a', sdp: 'old' },
      '1',
    ),
  ).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  await expect(
    call(
      REMOTE_VIEWER.REQUEST,
      win,
      generation,
      { op: 'offer', lease: 'lease-a', sdp: 'direct-offer', iceRoute: 'direct' },
      '2',
    ),
  ).resolves.toBeDefined();
});

it('rejects untrusted shortcut requests and does not prompt when disabled', async () => {
  const sender = { id: 100 } as Electron.WebContents;
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0];
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  const untrusted = fixture.handlers.get(REMOTE_VIEWER.SHORTCUT_PERMISSION)!;
  await expect(untrusted({ sender: win.webContents, senderFrame: {} })).rejects.toThrow();

  const updated = await call(REMOTE_VIEWER.PREFERENCES, win, generation, {
    smartKeyMapping: false,
    captureSystemShortcuts: false,
  });
  expect(updated).toMatchObject({ smartKeyMapping: false, captureSystemShortcuts: false });
  expect(call(REMOTE_VIEWER.STATE, win).preferences.captureSystemShortcuts).toBe(false);

  await expect(call(REMOTE_VIEWER.SHORTCUT_PERMISSION, win)).resolves.toBe(false);
  expect(requestDesktopInputPermission).not.toHaveBeenCalled();
  expect(fixture.spawns).toHaveLength(0);
});

it('spawns viewer-shortcuts helper with piped stdio so macOS caller auth checks all three descriptors', async () => {
  fixture.spawnStderrResumes = 0;
  const sender = { id: 101 } as Electron.WebContents;
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0]!;
  win.isFullScreen = () => true;
  win.getNativeWindowHandle = () => {
    const handle = Buffer.alloc(8);
    handle.writeBigInt64LE(12345n);
    return handle;
  };
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  vi.mocked(remoteInvoke).mockResolvedValueOnce({
    ok: true,
    result: { lease: 'lease-a', controlling: true },
  });
  await call(REMOTE_VIEWER.REQUEST, win, generation, {
    op: 'start',
    displayId: 'screen',
    control: true,
  });
  await call(REMOTE_VIEWER.INPUT_FOCUS, win, generation, true);
  await Promise.resolve();
  await Promise.resolve();
  expect(fixture.spawns).toHaveLength(0);
  await call(REMOTE_VIEWER.PREFERENCES, win, generation, { captureSystemShortcuts: true });
  await Promise.resolve();
  await Promise.resolve();

  const shortcutSpawn = fixture.spawns.find((item) => item.args[0] === '--viewer-shortcuts');
  if (process.platform === 'darwin' || process.platform === 'win32') {
    if (!shortcutSpawn) throw new Error('Expected viewer shortcut helper');
    expect(shortcutSpawn.options).toMatchObject({ stdio: 'pipe', windowsHide: true });
    expect(fixture.spawnStderrResumes).toBeGreaterThanOrEqual(1);
    shortcutSpawn.child.stdout.emit('data', Buffer.from('ready\n'));
    expect(win.webContents.send).toHaveBeenCalledWith(REMOTE_VIEWER.SYSTEM_KEY, {
      kind: 'status',
      status: 'active',
    });
    expect(requestDesktopInputPermission).not.toHaveBeenCalled();
    await call(REMOTE_VIEWER.PREFERENCES, win, generation, { captureSystemShortcuts: false });
    expect(shortcutSpawn.child.kill).toHaveBeenCalledOnce();
  }
});

it('requires an active control lease before capturing fullscreen system shortcuts and resyncs on control transitions', async () => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  const sender = { id: 102 } as Electron.WebContents;
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0]!;
  win.isFullScreen = () => true;
  win.getNativeWindowHandle = () => {
    const handle = Buffer.alloc(8);
    handle.writeBigInt64LE(54321n);
    return handle;
  };
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  await call(REMOTE_VIEWER.PREFERENCES, win, generation, { captureSystemShortcuts: true });

  vi.mocked(remoteInvoke).mockResolvedValueOnce({
    ok: true,
    result: { lease: 'lease-view', controlling: false },
  });
  await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'start', displayId: 'screen' });
  await call(REMOTE_VIEWER.INPUT_FOCUS, win, generation, true);
  await Promise.resolve();
  await Promise.resolve();
  expect(fixture.spawns.filter((item) => item.args[0] === '--viewer-shortcuts')).toHaveLength(0);

  vi.mocked(remoteInvoke).mockResolvedValueOnce({
    ok: true,
    result: { lease: 'lease-view', controlling: true },
  });
  await call(REMOTE_VIEWER.REQUEST, win, generation, {
    op: 'control',
    lease: 'lease-view',
    enabled: true,
  });
  await Promise.resolve();
  await Promise.resolve();
  const activeSpawns = fixture.spawns.filter((item) => item.args[0] === '--viewer-shortcuts');
  expect(activeSpawns).toHaveLength(1);

  vi.mocked(remoteInvoke).mockResolvedValueOnce({
    ok: true,
    result: { lease: 'lease-view', controlling: false },
  });
  await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'heartbeat', lease: 'lease-view' });
  expect(activeSpawns[0].child.kill).toHaveBeenCalledOnce();
});

it('preserves fullscreen shortcut capture after a cached viewer window is destroyed and replaced', async () => {
  if (process.platform !== 'darwin' && process.platform !== 'win32') return;
  const sender = { id: 103 } as Electron.WebContents;
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const firstWin = fixture.windows[0]!;
  call(REMOTE_VIEWER.READY, firstWin);
  call(REMOTE_VIEWER.PRESENTED, firstWin);

  firstWin.webContents.emit('render-process-gone', {}, { reason: 'crashed' });
  firstWin.destroy();

  manager.open(sender, { deviceId: 'a', name: 'A' });
  expect(fixture.windows.length).toBeGreaterThanOrEqual(2);
  const replacementWin = fixture.windows[fixture.windows.length - 1]!;
  expect(replacementWin).not.toBe(firstWin);
  replacementWin.isFullScreen = () => true;
  replacementWin.getNativeWindowHandle = () => {
    const handle = Buffer.alloc(8);
    handle.writeBigInt64LE(98765n);
    return handle;
  };
  call(REMOTE_VIEWER.READY, replacementWin);
  call(REMOTE_VIEWER.PRESENTED, replacementWin);
  const { generation } = call(REMOTE_VIEWER.STATE, replacementWin);
  await call(REMOTE_VIEWER.PREFERENCES, replacementWin, generation, { captureSystemShortcuts: true });

  vi.mocked(remoteInvoke).mockResolvedValueOnce({
    ok: true,
    result: { lease: 'lease-recovered', controlling: true },
  });
  await call(REMOTE_VIEWER.REQUEST, replacementWin, generation, {
    op: 'start',
    displayId: 'screen',
    control: true,
  });
  await call(REMOTE_VIEWER.INPUT_FOCUS, replacementWin, generation, true);
  await Promise.resolve();
  await Promise.resolve();

  const spawns = fixture.spawns.filter((item) => item.args[0] === '--viewer-shortcuts');
  expect(spawns).toHaveLength(1);
  spawns[0].child.stdout.emit('data', Buffer.from('ready\n'));
  expect(replacementWin.webContents.send).toHaveBeenCalledWith(REMOTE_VIEWER.SYSTEM_KEY, {
    kind: 'status',
    status: 'active',
  });
});

it('prompts only after explicit action, ignores late permission results after revocation and releases blurred shortcuts', async () => {
  if (process.platform !== 'darwin') return;
  const sender = { id: 104 } as Electron.WebContents;
  manager = new RemoteDesktopViewerWindows((value) => value === sender);
  manager.register();
  manager.open(sender, { deviceId: 'a', name: 'A' });
  const win = fixture.windows[0]!;
  win.isFullScreen = () => true;
  call(REMOTE_VIEWER.READY, win);
  call(REMOTE_VIEWER.PRESENTED, win);
  const { generation } = call(REMOTE_VIEWER.STATE, win);
  vi.mocked(remoteInvoke).mockResolvedValueOnce({ ok: true, result: { lease: 'lease-a', controlling: true } });
  await call(REMOTE_VIEWER.REQUEST, win, generation, { op: 'start', displayId: 'screen', control: true });
  await call(REMOTE_VIEWER.PREFERENCES, win, generation, { captureSystemShortcuts: true });
  await call(REMOTE_VIEWER.INPUT_FOCUS, win, generation, true);
  await Promise.resolve();
  const child = fixture.spawns[0].child;
  child.stdout.emit('data', Buffer.from('ready\n'));
  expect(await call(REMOTE_VIEWER.SHORTCUT_PERMISSION, win)).toBe(false);
  win.isFocused = () => false;
  child.stdout.emit('data', Buffer.from('{"type":"key","code":"Tab","down":true,"meta":true,"alt":false,"ctrl":false,"shift":false}\n'));
  expect(child.kill).toHaveBeenCalledOnce();
  expect(win.webContents.send).not.toHaveBeenCalledWith(REMOTE_VIEWER.SYSTEM_KEY, expect.objectContaining({ kind: 'key' }));
  win.isFocused = () => true;
  win.emit('focus');
  await Promise.resolve();
  fixture.spawns[1].child.stdout.emit('data', Buffer.from('permission\n'));
  expect(requestDesktopInputPermission).not.toHaveBeenCalled();
  expect(shell.openExternal).not.toHaveBeenCalled();
  let done!: (granted: boolean) => void;
  vi.mocked(requestDesktopInputPermission).mockReturnValueOnce(new Promise(resolve => { done = resolve; }));
  const request = call(REMOTE_VIEWER.SHORTCUT_PERMISSION, win);
  expect(requestDesktopInputPermission).toHaveBeenCalledOnce();
  await call(REMOTE_VIEWER.PREFERENCES, win, generation, { captureSystemShortcuts: false });
  done(false);
  await expect(request).resolves.toBe(false);
  expect(shell.openExternal).not.toHaveBeenCalled();
});
