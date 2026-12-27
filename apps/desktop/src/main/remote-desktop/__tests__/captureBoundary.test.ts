import { deviceLinkApiFetch } from '../../device-link/deviceLinkApi.js';
import type { RemoteDesktopDisplay } from '@cindy/device-link';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  DESKTOP_AUDIO_RETRY_MS,
  DESKTOP_LOCAL,
  type DesktopHostCommand,
} from '../../../shared/remoteDesktop';

vi.hoisted(() => {
  vi.stubGlobal('process', { ...process, platform: 'darwin', getSystemVersion: () => '26.0' });
});

const h = vi.hoisted(() => ({
  wayland: false,
  hyprland: false,
  linuxInput: false,
  x11: false,
  x11Clipboard: false,
  gnomeClipboard: false,
  stopGnomeClipboard: vi.fn(),
  x11Capture: false,
  gnome: false,
  gnomeCapture: false,
  gnomeMonitors: vi.fn(async () => [
    { id: 'eDP-1', name: 'Laptop', width: 1440, height: 900, scale: 2, x: 0, y: 0, primary: true },
  ]),
  x11Display: vi.fn(async (): Promise<{ output: string; scale: number } | null> => ({ output: 'x11:0,0,1920,1080', scale: 1 })),
  linuxAudio: false,
  supportsLinuxAudio: vi.fn(),
  probeRawOutputArgs: vi.fn(async () => [] as string[]),
  unlocked: vi.fn(async () => true),
  logindUnlocked: vi.fn(async () => true),
  graphicalSession: false as boolean | 'unavailable' | 'throw',
  powerHandlers: new Map<string, () => void>(),
  audioRead: vi.fn(() => new Uint8Array(8)),
  audioStart: vi.fn(),
  audioStop: vi.fn(),
  hyprlandFrame: vi.fn(async () => 'anBlZw=='),
  hyprlandStop: vi.fn(),
  handlers: new Map<string, any>(),
  screenHandlers: new Map<string, any>(),
  geometryMatches: vi.fn(() => true),
  windows: [] as any[],
  activeLeases: new Set<string>(),
  stopLeaseById: vi.fn(),
  deps: null as any,
  permissionDeps: null as any,
  lease: 'lease',
  background: false,
  ready: false,
  source: null as null | Promise<any[]>,
  idleState: 'active',
  getSources: vi.fn((): Promise<any[]> => h.source ?? Promise.resolve([{ id: 'screen:1', display_id: '1' }])),
  owner: null as any,
  gracefulClose: false,
  retiring: new Set<any>(),
  leaseCheck: null as null | (() => void),
  dispose: vi.fn(),
  stop: vi.fn(),
  stopAndRestore: vi.fn(async () => {}),
  waitForGeometry: vi.fn(async (..._args: any[]) => {}),
  quit: new Map<string, { fn: () => unknown; phase: string }>(),
  releaseControl: vi.fn(),
  inputFailure: null as null | (() => void),
  nativeStop: vi.fn(),
  nativeFrame: vi.fn(async (..._args: unknown[]): Promise<string | null> => 'frame'),
  nativeUserStopped: null as null | (() => void),
  noteInput: vi.fn(),
  preparePrivacy: vi.fn(async () => {}),
  setWindow: vi.fn(),
  handoff: null as null | { windowId: number; pid: number },
  input: vi.fn(),
  viewHeartbeat: vi.fn(),
  controllerState: null as null | { peer: string; controlling: boolean },
  controllerRequest: vi.fn(async (..._args: any[]): Promise<unknown> => ({})),
  hostInput: vi.fn(),
  startInput: vi.fn(async () => {}),
  iceConfig: vi.fn(async (): Promise<any[]> => [
    { urls: ['turn:relay.example.test:3478'], username: 'temporary', credential: 'test-only' },
  ]),
}));
vi.mock('../waylandCapture', async (original) => ({
  ...(await original<typeof import('../waylandCapture')>()),
  isWaylandDesktop: () => h.wayland,
}));
vi.mock('../linuxInput', () => ({
  readLinuxDesktopInputSupport: async () => h.linuxInput,
  isX11Desktop: () => h.x11,
  x11PhysicalBounds: vi.fn(),
}));
vi.mock('../linuxX11Modes', () => ({
  linuxX11Modes: { available: vi.fn(async () => false) },
}));
vi.mock('../linuxX11Clipboard', () => ({
  supportsX11Clipboard: async () => h.x11Clipboard,
}));
vi.mock('../linuxGnomeClipboard', () => ({
  readGnomeClipboardSupport: async () => h.gnomeClipboard,
  stopGnomeClipboard: h.stopGnomeClipboard,
}));
vi.mock('../gnomeDesktop', () => ({
  gnomeDesktopReady: () => h.gnome && h.gnomeCapture,
  isGnomeWaylandSession: () => h.gnome,
  readGnomeDesktopSupport: async () => h.gnomeCapture,
  gnomeMonitors: h.gnomeMonitors,
  gnomeMonitor: async (id: string) => {
    const monitor = (await h.gnomeMonitors()).find((i) => 'gnome:' + i.id === id);
    if (!monitor) throw new Error('DESKTOP_DISPLAY_MISSING');
    return monitor;
  },
  gnomeDisplay: (m: { id: string }) => ({ ...m, id: 'gnome:' + m.id }),
  waitForGnomeDisplay: vi.fn(),
}));
vi.mock('../linuxDesktop', () => ({
  supportsLinuxDisplay: () => h.hyprland,
  supportsLinuxLock: () => false,
  waitForLinuxDisplay: vi.fn(),
  linuxMonitors: async () => [
    { name: 'eDP-2', width: 2560, height: 1600, scale: 1.6, transform: 0 },
  ],
  linuxMonitor: vi.fn(),
  linuxDisplay: () => ({ id: 'hyprland:eDP-2', name: 'eDP-2', width: 1600, height: 1000 }),
}));
vi.mock('../linuxCapture', () => ({
  readLinuxCursorSupport: async () => false,
  readLinuxX11CaptureSupport: async () => h.x11Capture,
  readLinuxX11LocalOnlySupport: async () => false,
}));
vi.mock('../linuxSessionLock', () => ({
  isLinuxDesktopUnlocked: h.unlocked,
  isLogindSessionUnlocked: h.logindUnlocked,
  resolveLinuxGraphicalSession: async () => {
    if (h.graphicalSession === 'throw') throw new Error('logind failed');
    return h.graphicalSession === 'unavailable'
      ? { kind: 'unavailable' }
      : h.graphicalSession
        ? { kind: 'session', id: '2' }
        : { kind: 'none' };
  },
}));
vi.mock('../linuxAudio', () => ({
  probeRawOutputArgs: h.probeRawOutputArgs,
  supportsLinuxAudio: () => h.supportsLinuxAudio(),
  LinuxDesktopAudio: class {
    start = h.audioStart;
    stop = h.audioStop;
    read = h.audioRead;
  },
}));
vi.mock('../linuxMute', () => ({
  supportsLinuxMute: () => false,
  LinuxDesktopMute: class {
    async set() {}
  },
}));
vi.mock('../hyprlandCapture', () => ({
  supportsHyprlandCapture: () => h.hyprland,
  HyprlandCapture: class {
    frame = h.hyprlandFrame;
    stop = h.hyprlandStop;
  },
}));
vi.mock('../../lifecycle', () => ({
  onQuit: (name: string, fn: () => unknown, phase = 'sync') => h.quit.set(name, { fn, phase }),
}));
vi.mock('../../device-link/deviceLinkApi.js', () => ({
  deviceLinkApiFetch: vi.fn(async (_path: string) => ({
    iceServers: await h.iceConfig(),
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  })),
}));
vi.mock('../viewerDisplay', () => ({
  viewerDisplaySupported: vi.fn(async () => false),
  viewerDisplayDeps: { createViewerDisplay: vi.fn() },
  waitForDisplayRestore: h.waitForGeometry,
}));
vi.mock('electron', () => ({
  app: { on: vi.fn() },
  powerMonitor: {
    on: (name: string, fn: () => void) => h.powerHandlers.set(name, fn),
    getSystemIdleState: () => h.idleState,
  },
  shell: {},
  nativeImage: {},
  screen: {
    on: (name: string, handler: any) => h.screenHandlers.set(name, handler),
    getAllDisplays: () => [{ id: 1, size: { width: 1920, height: 1080 }, scaleFactor: 1 }],
  },
  systemPreferences: { getMediaAccessStatus: () => 'granted' },
  desktopCapturer: {
    getSources: h.getSources,
  },
  ipcMain: { handle: (key: string, value: any) => h.handlers.set(key, value) },
  powerSaveBlocker: { start: () => 1, stop: vi.fn() },
  session: { defaultSession: {} },
}));
vi.mock('../capturePermissions', () => ({ denyAppDesktopCapture: vi.fn() }));
vi.mock('../captureWindow', () => ({
  DesktopCaptureWindow: class {
    private ownWin: any = null;
    constructor(private readonly failedCallback: () => void = () => {}) {}
    get contents() {
      return this.ownWin;
    }
    assertSender(e: any) {
      if (!this.ownWin || e.sender !== this.ownWin || e.senderFrame !== this.ownWin.mainFrame)
        throw new Error('PERMISSION_DENIED');
    }
    retiringSender(e: any) {
      return h.retiring.has(e.sender) && e.senderFrame === e.sender.mainFrame && !e.sender.dead;
    }
    registered(e: any) {
      this.assertSender(e);
      this.ownWin.ready();
    }
    start() {
      const win = {
        mainFrame: {},
        isDestroyed: () => win.dead,
        dead: false,
        send: vi.fn(),
        once: vi.fn(),
        removeListener: vi.fn(),
        session: { setDisplayMediaRequestHandler: vi.fn() },
        ready: () => {},
        cancel: () => {},
        fail: () => {
          if (this.ownWin !== win) return;
          this.dispose();
          this.failedCallback();
        },
      };
      h.windows.push(win);
      this.ownWin = win;
      h.owner = win;
      return new Promise<void>((resolve, reject) => {
        win.ready = resolve;
        win.cancel = () => reject(new Error('DESKTOP_VIDEO_STOPPED'));
      });
    }
    dispose(beforeDestroy?: (contents: any, destroy: () => void) => void) {
      h.dispose(beforeDestroy);
      const owner = this.ownWin;
      this.ownWin = null;
      if (h.owner === owner) h.owner = null;
      if (owner && beforeDestroy && h.gracefulClose) {
        h.retiring.add(owner);
        owner.cancel();
        beforeDestroy(owner, () => {
          h.retiring.delete(owner);
          owner.dead = true;
        });
        return;
      }
      if (owner) {
        owner.dead = true;
        owner.cancel();
      }
    }
  },
}));
vi.mock('../controller', () => ({
  RemoteDesktopController: class {
    constructor(deps: any) {
      h.deps = deps;
    }
    get state() {
      return h.controllerState;
    }
    request = h.controllerRequest;
    displayId = '1';
    get displayIds() { return [this.displayId]; }
    changingDisplay = false;
    displayGeometryMatches = h.geometryMatches;
    hasLease(value: string) {
      h.leaseCheck?.();
      return h.activeLeases.size > 0 ? h.activeLeases.has(value) : value === h.lease;
    }
    handoffWindow(value: string) {
      return value === h.lease ? h.handoff : null;
    }
    isBackgroundViewing(value: string) {
      return value === h.lease && h.background;
    }
    stop() {
      h.stop();
      h.activeLeases.clear();
      h.deps.stopVideo();
    }
    stopLeaseById(lease: string, reason?: string) {
      h.stopLeaseById(lease, reason);
      if (h.activeLeases.size === 0) {
        if (lease === h.lease) this.stop();
        return;
      }
      if (!h.activeLeases.has(lease)) return;
      if (h.activeLeases.size <= 1) {
        this.stop();
        return;
      }
      h.activeLeases.delete(lease);
      h.deps.stopVideo(lease);
    }
    stopDisplay(displayId: string) {
      if (this.displayId === displayId) this.stop();
    }
    stopByUser() {
      this.stop();
    }
    stopAndRestore = h.stopAndRestore;
    releaseControl(recoverInput = false) {
      h.releaseControl(recoverInput);
    }
    tick() {}
    input = h.input;
    viewHeartbeat = h.viewHeartbeat;
  },
}));
vi.mock('../nativeCapture', () => ({
  macCaptureServicesReady: vi.fn(async () => true),
  clearX11CaptureDisplayCache: vi.fn(),
  resolveX11CaptureDisplay: h.x11Display,
  NativeDesktopCapture: class {
    constructor(options?: { onUserStopped?: () => void }) {
      h.nativeUserStopped = options?.onUserStopped ?? null;
    }
    preparePrivacy = h.preparePrivacy;
    setExcludedWindows = vi.fn();
    noteInput = h.noteInput;
    stop = h.nativeStop;
    frame = h.nativeFrame;
    setWindow = h.setWindow;
  },
}));
vi.mock('../inputHost', () => ({
  resolveDesktopInputBinary: vi.fn(async () => '/fake/desktop-input'),
  DesktopInputHost: class {
    constructor(onFailure: () => void) {
      h.inputFailure = onFailure;
    }
    stop = vi.fn();
    input = h.hostInput;
    start = h.startInput;
  },
  clearSavedWindowsDisplayMode: vi.fn(),
  clearSavedX11DisplayMode: vi.fn(),
  readDesktopDisplayModes: vi.fn(),
  setDesktopDisplayMode: vi.fn(),
  waitForWindowsDisplay: vi.fn(async () => {}),
  windowsDisplayModesAvailable: vi.fn(async () => false),
  windowsPhysicalRectForDisplay: vi.fn((display: {
    bounds: { x: number; y: number; width: number; height: number };
    scaleFactor?: number;
  }) => {
    const scale = display.scaleFactor && display.scaleFactor > 0 ? display.scaleFactor : 1;
    return {
      x: Math.round(display.bounds.x * scale),
      y: Math.round(display.bounds.y * scale),
      width: Math.round(display.bounds.width * scale),
      height: Math.round(display.bounds.height * scale),
    };
  }),
  readDesktopInputPermission: vi.fn(),
  requestDesktopInputPermission: vi.fn(),
}));
vi.mock('../permissions', () => ({
  RemoteDesktopPermissionsService: class {
    constructor(deps: any) {
      h.permissionDeps = deps;
    }
    dismiss() {}
    async read() {
      return {};
    }
  },
}));
vi.mock('../windowsHost', () => ({
  readWindowsDesktopSupport: vi.fn(async () => 'ready'),
  openWindowsGpuCapture: vi.fn(),
  prepareWindowsGpuCapture: vi.fn(),
  configureWindowsDesktopSupport: vi.fn(),
}));
vi.mock('../clipboard', () => ({
  transferDesktopClipboard: vi.fn(),
  transferDesktopClipboardContent: vi.fn(),
}));
vi.mock('../../device-link/settings-store', () => ({
  readDeviceLinkSettings: () => ({}),
  writeDeviceLinkSetting: vi.fn(),
}));
vi.mock('../../security/trustedAppRenderer', () => ({ assertTrustedAppRendererEvent: vi.fn() }));
vi.mock('../../deepLink', () => ({ getDeepLinkMainWindow: vi.fn() }));
vi.mock('../../computer-permission-guide/request', () => ({
  MAC_ACCESSIBILITY_SETTINGS_URL: '',
  MAC_SCREEN_RECORDING_SETTINGS_URL: '',
}));
vi.mock('../../utils/ipcValidate', () => ({
  throwIpcError: () => {
    throw new Error('PERMISSION_DENIED');
  },
}));
import { requestRemoteDesktop, registerRemoteDesktopIpc, setAwayCaptureExcludedWindows } from '../index';
import { PrivacyScreen } from '../privacyScreen';
const event = (owner = h.owner) => ({ sender: owner, senderFrame: owner.mainFrame });
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve();
};
const waitForHostOffer = () => vi.waitFor(() => {
  expect(h.owner.send).toHaveBeenCalledWith(DESKTOP_LOCAL.COMMAND, expect.objectContaining({ op: 'offer' }));
});
const notifyRemoteDesktopEnabled = vi.fn();
const offer = () =>
  h.deps.offer({ lease: h.lease, display: { id: '1' } }, 'sdp', undefined, false, 'attempt');
beforeEach(() => {
  vi.stubGlobal('process', { ...process, platform: 'darwin', getSystemVersion: () => '26.0' });
  vi.useFakeTimers();
  h.wayland = false;
  h.background = false;
  h.hyprland = false;
  h.linuxInput = false;
  h.linuxAudio = false;
  h.gracefulClose = false;
  h.retiring.clear();
  h.leaseCheck = null;
  h.x11 = h.x11Capture = h.gnome = h.gnomeCapture = false;
  h.x11Clipboard = h.gnomeClipboard = false;
  h.stopGnomeClipboard.mockReset();
  h.gnomeMonitors.mockClear();
  h.x11Display.mockClear();
  h.supportsLinuxAudio.mockReset().mockImplementation(() => h.linuxAudio);
  h.probeRawOutputArgs.mockReset().mockResolvedValue([]);
  h.unlocked.mockReset().mockResolvedValue(true);
  h.logindUnlocked.mockReset().mockResolvedValue(true);
  h.graphicalSession = false;
  h.audioRead.mockClear();
  h.audioStart.mockClear();
  h.audioStop.mockClear();
  h.hyprlandFrame.mockClear();
  h.hyprlandStop.mockClear();
  h.handlers.clear();
  h.screenHandlers.clear();
  h.idleState = 'active';
  h.getSources.mockClear();
  h.geometryMatches.mockReset().mockReturnValue(true);
  h.windows.length = 0;
  h.activeLeases.clear();
  h.stopLeaseById.mockClear();
  h.source = null;
  h.lease = 'lease';
  h.dispose.mockClear();
  h.stop.mockClear();
  h.releaseControl.mockClear();
  h.nativeStop.mockClear();
  h.nativeFrame.mockClear();
  h.setWindow.mockClear();
  h.noteInput.mockClear();
  h.preparePrivacy.mockClear();
  h.handoff = null;
  h.input.mockReset();
  h.viewHeartbeat.mockClear();
  // The host is constructed once at module load; keep its captured callback.
  h.releaseControl.mockClear();
  h.hostInput.mockReset();
  h.iceConfig.mockClear();
  notifyRemoteDesktopEnabled.mockReset();
  registerRemoteDesktopIpc(undefined, {
    name: () => undefined,
    revoke: async () => {},
    notifyRemoteDesktopEnabled,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  h.deps.stopVideo();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('stops the host before publishing a persisted disable and never publishes a failed write', async () => {
  const settings = await import('../../device-link/settings-store');
  const write = vi.spyOn(settings, 'writeDeviceLinkSetting')
    .mockRejectedValueOnce(new Error('save failed'))
    .mockResolvedValue(undefined);
  const disable = () => h.handlers.get(DESKTOP_LOCAL.ENABLE)(event({ mainFrame: {} }), false);
  await expect(disable()).rejects.toThrow('save failed');
  expect(notifyRemoteDesktopEnabled).not.toHaveBeenCalled();
  expect(h.stop).not.toHaveBeenCalled();
  await disable();
  expect(write).toHaveBeenCalledWith('remoteDesktopEnabled', false);
  expect(h.stop).toHaveBeenCalledBefore(notifyRemoteDesktopEnabled);
  expect(notifyRemoteDesktopEnabled).toHaveBeenCalledExactlyOnceWith(false);
});

it.each([false, true])('only stops on added displays with privacy masks active=%s', (active) => {
  vi.spyOn(PrivacyScreen.prototype, 'active', 'get').mockReturnValue(active);
  h.screenHandlers.get('display-added')({}, { id: 2 });
  expect(h.stop).toHaveBeenCalledTimes(active ? 1 : 0);
});

it.each(['resolution', 'restoreResolution'])(
  'waits for native completion and projection on %s',
  async (method) => {
    const { setDesktopDisplayMode } = await import('../inputHost');
    let nativeDone!: () => void;
    let projected!: () => void;
    vi.mocked(setDesktopDisplayMode).mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        nativeDone = resolve;
      });
    });
    h.waitForGeometry.mockImplementationOnce(async () => {
      await new Promise<void>((resolve) => {
        projected = resolve;
      });
    });
    const beforeChange = vi.fn();
    const settled = vi.fn();
    const expected = { width: 1920, height: 1080 };
    const pending = h.deps[method]('1', '1', beforeChange, expected).then(settled);
    expect(projected).toBeUndefined();
    nativeDone();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    if (method === 'resolution') {
      expect(h.waitForGeometry).toHaveBeenLastCalledWith(
        '1',
        expected,
        beforeChange,
        expect.any(Function),
      );
      const present = h.waitForGeometry.mock.lastCall![3];
      expect(present([])).toBe(false);
      expect(present([{ id: 1 }])).toBe(true);
    } else expect(h.waitForGeometry).toHaveBeenLastCalledWith('1', expected, beforeChange);
    expect(settled).not.toHaveBeenCalled();
    projected();
    await pending;
    expect(settled).toHaveBeenCalledOnce();
  },
);

it.each([['scaleFactor'], ['bounds', 'scaleFactor'], ['bounds', 'workArea', 'scaleFactor']])(
  'keeps managed geometry after late display metrics %j',
  (...metrics) => {
    h.screenHandlers.get('display-metrics-changed')(
      {},
      { id: 1, size: { width: 1920, height: 1080 } },
      metrics,
    );
    expect(h.geometryMatches).toHaveBeenCalledWith('1', 1920, 1080);
    expect(h.stop).not.toHaveBeenCalled();
  },
);

it.each([
  [true, ['rotation']],
  [true, ['scaleFactor', 'rotation']],
  [false, ['scaleFactor']],
  [false, ['bounds', 'scaleFactor']],
])('stops on rotation or unmatched geometry (%s, %j)', (matches, metrics) => {
  h.geometryMatches.mockReturnValue(matches);
  h.screenHandlers.get('display-metrics-changed')(
    {},
    { id: 1, size: { width: 1920, height: 1080 } },
    metrics,
  );
  expect(h.stop).toHaveBeenCalledOnce();
});

it('joins resolution restoration through the shared asynchronous quit phase', async () => {
  const cleanup = h.quit.get('remote-desktop-restore')!;
  expect(cleanup.phase).toBe('async');
  let finish!: () => void;
  h.stopAndRestore.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const settled = vi.fn();
  const pending = Promise.resolve(cleanup.fn()).then(settled);
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  finish();
  await pending;
  expect(settled).toHaveBeenCalledOnce();
});

it('bounds a stalled screen permission probe so the guide can finish its request', async () => {
  h.source = new Promise(() => {});
  const pending = h.permissionDeps.request(
    'screenRecording',
    () => true,
    new AbortController().signal,
  );
  const rejected = expect(pending).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
  await vi.advanceTimersByTimeAsync(5000);
  await rejected;
  h.source = Promise.resolve([]);
  await expect(
    h.permissionDeps.request('screenRecording', () => true, new AbortController().signal),
  ).resolves.toBeUndefined();
  expect(h.stop).not.toHaveBeenCalled();
});

it('drops enumeration timeouts for one relay frame and resumes without stopping the host', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  h.source = new Promise(() => {});
  const pending = h.deps.frame('1', false);
  await vi.advanceTimersByTimeAsync(5000);
  await expect(pending).resolves.toBeNull();
  expect(h.stop).not.toHaveBeenCalled();
  h.source = Promise.resolve([]);
  await expect(h.deps.frame('1', false)).resolves.toBeNull();
  h.source = Promise.reject(new Error('DESKTOP_DISABLED'));
  await expect(h.deps.frame('1', false)).rejects.toThrow('DESKTOP_DISABLED');
});

it.each(['success', 'timeout'])(
  'keeps relay polls out of native preparation and resumes after %s',
  async (outcome) => {
    vi.stubGlobal('process', { ...process, platform: 'darwin' });
    let sourcesReady!: (sources: any[]) => void;
    h.source = new Promise((resolve) => {
      sourcesReady = resolve;
    });
    const pending = offer();
    const settled =
      outcome === 'success'
        ? expect(pending).resolves.toBe('answer')
        : expect(pending).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
    expect(h.nativeStop).toHaveBeenCalled();
    await expect(h.deps.frame('1', true)).resolves.toBeNull();
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await flush();
    await expect(h.deps.frame('1', true)).resolves.toBeNull();
    sourcesReady([{ id: 'screen:1', display_id: '1' }]);
    await flush();
    await expect(h.deps.frame('1', true)).resolves.toBeNull();
    expect(h.nativeFrame).not.toHaveBeenCalled();
    await expect(h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME)(event(), 'lease')).resolves.toBe(
      'frame',
    );
    if (outcome === 'success') {
      const id = h.owner.send.mock.calls[0][1].id;
      h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), id, 'answer');
    } else await vi.advanceTimersByTimeAsync(18_000);
    await settled;
    await h.deps.frame('1', true);
    expect(h.nativeFrame).toHaveBeenCalledTimes(2);
  },
);

it.each(['ready', 'sources'])(
  'revocation during %s prevents late capture from reviving the old offer',
  async (phase) => {
    let finish!: (sources: any[]) => void;
    if (phase === 'sources')
      h.source = new Promise((resolve) => {
        finish = resolve;
      });
    const pending = offer();
    const rejected = expect(pending).rejects.toThrow(/DESKTOP_(VIDEO_STOPPED|LEASE_EXPIRED)/);
    const old = h.owner;
    if (phase === 'sources') {
      h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
      await flush();
    }
    h.lease = 'replacement';
    h.deps.stopVideo();
    if (finish) finish([{ id: 'screen:1', display_id: '1' }]);
    old.ready();
    await rejected;
    expect(old.dead).toBe(true);
    expect(old.send).not.toHaveBeenCalled();
    expect(h.owner).toBeNull();
  },
);

it('denies main/child-frame capture IPC and forces disposal on offer timeout', async () => {
  const pending = offer();
  const rejected = expect(pending).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
  const owner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  for (const key of [
    DESKTOP_LOCAL.REGISTER,
    DESKTOP_LOCAL.REPLY,
    DESKTOP_LOCAL.INPUT,
    DESKTOP_LOCAL.VIEW_HEARTBEAT,
    DESKTOP_LOCAL.CAPTURE_STOP,
  ]) {
    for (const caller of [event({ mainFrame: {} }), { sender: owner, senderFrame: {} }])
      expect(() => h.handlers.get(key)(caller, 'lease')).toThrow('PERMISSION_DENIED');
  }
  await expect(
    h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME)(event({ mainFrame: {} }), 'lease'),
  ).rejects.toThrow('PERMISSION_DENIED');
  expect(owner.send).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(18_000);
  await rejected;
  expect(owner.dead).toBe(true);
  expect(h.nativeStop).toHaveBeenCalled();
});

it('passes the move flag only for the active capture renderer and an explicit boolean', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  const input = h.handlers.get(DESKTOP_LOCAL.INPUT);
  const moves = [{ kind: 'move', x: 0.2, y: 0.5 }];
  input(event(), h.lease, 4, moves, true);
  input(event(), h.lease, 1, moves, 'true');
  expect(h.input).toHaveBeenNthCalledWith(1, h.lease, 4, moves, true);
  expect(h.input).toHaveBeenNthCalledWith(2, h.lease, 1, moves, false);
  expect(() => input(event(), 'old-lease', 5, moves, true)).toThrow('PERMISSION_DENIED');
  expect(() => input(event({ mainFrame: {} }), h.lease, 6, moves, true)).toThrow('PERMISSION_DENIED');
  expect(h.input).toHaveBeenCalledTimes(2);
});

it('drops view-only input without breaking heartbeats, but still rejects invalid or revoked input', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  const input = h.handlers.get(DESKTOP_LOCAL.INPUT);
  h.input.mockImplementation(() => {
    throw new Error('DESKTOP_VIEW_ONLY');
  });
  expect(() => input(event(), 'lease', 1, [{ type: 'release' }])).not.toThrow();
  expect(h.noteInput).not.toHaveBeenCalled();
  h.handlers.get(DESKTOP_LOCAL.VIEW_HEARTBEAT)(event(), 'lease');
  expect(h.viewHeartbeat).toHaveBeenCalledWith('lease');
  expect(h.owner.dead).toBe(false);
  expect(() => input(event(), 'old-lease', 2, [])).toThrow('PERMISSION_DENIED');
  for (const reason of [
    'DESKTOP_STOPPED',
    'DESKTOP_LEASE_EXPIRED',
    'INVALID_REQUEST',
    'DESKTOP_INPUT_UNAVAILABLE',
  ]) {
    h.input.mockImplementation(() => {
      throw new Error(reason);
    });
    expect(() => input(event(), 'lease', 2, [])).toThrow('PERMISSION_DENIED');
  }
});

it('turns an input-helper failure into a control release instead of a session stop', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  expect(h.inputFailure).toBeTypeOf('function');
  h.inputFailure?.();
  // Input is a lease-scoped capability: the desktop session keeps its lease,
  // its capture owner and its media when the helper dies.
  expect(h.releaseControl).toHaveBeenCalledTimes(1);
  expect(h.releaseControl).toHaveBeenLastCalledWith(true);
  expect(h.stop).not.toHaveBeenCalled();
  expect(h.owner.dead).toBe(false);
});

it('releases control when the input host refuses a batch before injecting it', () => {
  h.hostInput.mockImplementationOnce(() => {
    throw new Error('DESKTOP_INPUT_UNAVAILABLE');
  });
  // The refusal still reaches its caller, but control no longer stays set: a
  // later take-control must actually restart the helper.
  expect(() => h.deps.input([{ kind: 'release' }])).toThrow('DESKTOP_INPUT_UNAVAILABLE');
  expect(h.releaseControl).toHaveBeenCalledTimes(1);
  expect(h.releaseControl).toHaveBeenLastCalledWith(true);
  expect(h.stop).not.toHaveBeenCalled();
});

it('retains the capture owner on ICE timeout and rejects old-owner replies after replacement', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const old = h.owner;
  const id = old.send.mock.calls[0][1].id;
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), id, 'answer');
  await expect(pending).resolves.toBe('answer');
  const ice = h.deps.ice({
    op: 'ice',
    lease: 'lease',
    attemptId: 'attempt',
    after: 0,
    candidates: [],
  });
  const rejected = expect(ice).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
  await vi.advanceTimersByTimeAsync(4000);
  await rejected;
  expect(old.dead).toBe(false);
  const next = offer();
  const nextRejected = expect(next).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  expect(old.dead).toBe(true);
  expect(() => h.handlers.get(DESKTOP_LOCAL.REPLY)(event(old), id, 'late answer')).toThrow(
    'PERMISSION_DENIED',
  );
  expect(h.owner.dead).toBe(false);
  h.deps.stopVideo();
  await nextRejected;
});

it('passes freshly fetched ICE credentials only to the active capture owner', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls[0][1];
  expect(command.iceServers).toEqual(await h.iceConfig());
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
});

it('revocation while fetching ICE config prevents a late credential from starting capture', async () => {
  let finish!: (servers: any[]) => void;
  h.iceConfig.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = offer();
  const rejected = expect(pending).rejects.toThrow('DESKTOP_LEASE_EXPIRED');
  const old = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.deps.stopVideo();
  finish([]);
  await rejected;
  expect(old.send).not.toHaveBeenCalled();
});

it('keeps replacement capture and its in-flight ICE exchange when revoked config arrives late', async () => {
  let finish!: (servers: any[]) => void;
  h.iceConfig.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const pending = offer();
  const rejected = expect(pending).rejects.toThrow('DESKTOP_LEASE_EXPIRED');
  const old = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.deps.stopVideo();
  h.lease = 'replacement';
  const next = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  const command = owner.send.mock.calls[0][1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'new-answer');
  await expect(next).resolves.toBe('new-answer');
  const ice = h.deps.ice({
    op: 'ice',
    lease: 'replacement',
    attemptId: 'attempt',
    after: 0,
    candidates: [],
  });
  const exchange = owner.send.mock.calls.at(-1)[1];
  finish([]);
  await rejected;
  expect(old.send).not.toHaveBeenCalled();
  expect(h.owner).toBe(owner);
  expect(owner.dead).toBe(false);
  const reply = { attemptId: 'attempt', candidates: [], next: 0, complete: true };
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), exchange.id, reply);
  await expect(ice).resolves.toEqual(reply);
});
it('routes native input failure to control release rather than capture teardown', () => {
  h.inputFailure?.();
  expect(h.releaseControl).toHaveBeenCalledOnce();
  expect(h.stop).not.toHaveBeenCalled();
  expect(h.dispose).not.toHaveBeenCalled();
});

it.each(['darwin', 'win32'])(
  'negotiates cursor-free capture on %s only when requested',
  async (platform) => {
    vi.stubGlobal('process', { ...process, platform });
    expect((await h.deps.capabilities()).cursorOverlay).toBe(true);
    for (const overlay of [false, true]) {
      const pending = h.deps.offer(
        { lease: h.lease, display: { id: '1' } },
        'sdp',
        undefined,
        overlay,
        'attempt',
      );
      h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
      await waitForHostOffer();
      const command = h.owner.send.mock.calls[0][1];
      expect(command.cursorOverlay).toBe(overlay);
      expect(command.nativeCapture).toBe(true);
      h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
      await pending;
      await h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME)(event(), h.lease);
      expect(h.nativeFrame).toHaveBeenLastCalledWith('1', overlay, undefined);
      await h.deps.frame('1', overlay);
      expect(h.nativeFrame).toHaveBeenLastCalledWith('1', overlay, undefined);
    }
  },
);

it('prefers Chromium GPU capture on unlocked Windows and restores it after lock-screen fallback', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  const unlocked = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    { fps: 60, quality: 'auto', audio: true },
    false,
    'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls[0][1];
  expect(command).toMatchObject({
    op: 'offer',
    sourceId: 'screen:1',
    nativeCapture: true,
    cursorOverlay: false,
  });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await unlocked;

  h.powerHandlers.get('lock-screen')!();
  expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
    op: 'capture-reset',
    lease: h.lease,
  });
  expect(h.owner.send.mock.calls.at(-1)[1].restoreDisplayCapture).toBeUndefined();

  h.powerHandlers.get('unlock-screen')!();
  await flush();
  expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
    op: 'capture-reset',
    lease: h.lease,
    restoreDisplayCapture: true,
    sourceId: 'screen:1',
  });
  const displayMediaHandler =
    h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const granted = vi.fn();
  displayMediaHandler(
    { frame: h.owner.mainFrame, videoRequested: true, audioRequested: true },
    granted,
  );
  expect(granted).toHaveBeenCalledWith({
    video: expect.objectContaining({ id: 'screen:1' }),
    audio: 'loopback',
  });
  const second = vi.fn();
  displayMediaHandler(
    { frame: h.owner.mainFrame, videoRequested: true, audioRequested: false },
    second,
  );
  expect(second).toHaveBeenCalledWith({});
  h.powerHandlers.get('unlock-screen')!();
  await flush();
  h.powerHandlers.get('lock-screen')!();
  const afterRelock = vi.fn();
  displayMediaHandler(
    { frame: h.owner.mainFrame, videoRequested: true, audioRequested: true },
    afterRelock,
  );
  expect(afterRelock).toHaveBeenCalledWith({});
  h.deps.stopVideo();
  h.idleState = 'locked';
  h.getSources.mockClear();
  const locked = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    undefined,
    true,
    'attempt-locked',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const lockedCommand = h.owner.send.mock.calls[0][1];
  expect(h.getSources).not.toHaveBeenCalled();
  expect(lockedCommand).toMatchObject({
    op: 'offer',
    nativeCapture: true,
    cursorOverlay: false,
  });
  expect(lockedCommand.sourceId).toBeUndefined();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), lockedCommand.id, 'answer');
  await locked;
});

it('never reopens the previous display after a late unlock with a revoked lease', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  const started = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await started;
  const late = Promise.withResolvers<any[]>();
  h.source = late.promise;
  h.powerHandlers.get('unlock-screen')!();
  await flush();
  h.lease = 'replacement';
  late.resolve([{ id: 'screen:1', display_id: '1' }]);
  await flush();
  expect(h.owner.send.mock.calls.at(-1)[1].restoreDisplayCapture).toBeUndefined();
});

it('accepts GPU teardown only for the current host, lease and offer', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: {} });
  const { readWindowsDesktopSupport } = await import('../windowsHost');
  vi.mocked(readWindowsDesktopSupport).mockResolvedValueOnce('missing');
  h.idleState = 'active';
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } }, 'sdp',
    { fps: 30, quality: 'auto', audio: false }, false, 'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const cmd = h.owner.send.mock.lastCall[1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), cmd.id, 'answer');
  await expect(pending).resolves.toBe('answer');
  const gpu = h.handlers.get(DESKTOP_LOCAL.GPU_CAPTURE);
  const { WindowsGpuCapture } = await import('../gpuCapture');
  const stop = vi.spyOn(WindowsGpuCapture.prototype, 'stop');
  try {
    await expect(gpu(event(), 'wrong', 'stop', cmd.id)).rejects.toThrow();
    await expect(gpu(event(), h.lease, 'stop', 'earlier')).resolves.toBe(false);
    expect(stop).not.toHaveBeenCalled();
    await expect(gpu(event(), h.lease, 'stop', cmd.id)).resolves.toBe(true);
    expect(stop).toHaveBeenCalledOnce();
    await expect(gpu(event(), h.lease, true)).rejects.toThrow();
  } finally {
    stop.mockRestore();
  }
});

it('defaults to GPU and refreshes only the leased display for fallback', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: {} });
  const { readWindowsDesktopSupport } = await import('../windowsHost');
  vi.mocked(readWindowsDesktopSupport).mockResolvedValueOnce('missing');
  h.idleState = 'active';
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } }, 'sdp',
    { fps: 30, quality: 'auto', audio: true }, false, 'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const cmd = h.owner.send.mock.lastCall[1];
  expect(cmd.gpuCapture).toBe(true);
  const fallback = h.handlers.get(DESKTOP_LOCAL.GPU_CAPTURE);
  await expect(fallback(event(), 'wrong-lease', true)).rejects.toThrow();
  h.source = Promise.resolve([
    { id: 'screen:other', display_id: '2' },
    { id: 'screen:replacement', display_id: '1' },
  ]);
  await expect(fallback(event(), h.lease, true)).resolves.toBe('screen:replacement');
  const grant = h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const respond = vi.fn();
  grant({ frame: h.owner.mainFrame, videoRequested: true, audioRequested: true }, respond);
  expect(respond).toHaveBeenCalledWith({
    video: { id: 'screen:replacement', display_id: '1' }, audio: 'loopback',
  });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), cmd.id, 'answer');
  await expect(pending).resolves.toBe('answer');
});

it('binds GPU video by display and grants only host-frame loopback for a missing Windows ID', async () => {
  vi.stubGlobal('process', {
    ...process, platform: 'win32', env: { ...process.env, XDT_REMOTE_DESKTOP_GPU_CAPTURE: '1' },
  });
  const { readWindowsDesktopSupport } = await import('../windowsHost');
  vi.mocked(readWindowsDesktopSupport).mockResolvedValueOnce('missing');
  h.idleState = 'active';
  h.source = Promise.resolve([{ id: 'screen:0:0', display_id: '' }]);
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } }, 'sdp',
    { fps: 30, quality: 'auto', audio: true }, false, 'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const cmd = h.owner.send.mock.lastCall[1];
  expect(cmd).toMatchObject({ gpuCapture: true, sourceId: undefined, nativeCapture: false });
  const grant = h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const respond = vi.fn();
  grant({ frame: h.owner.mainFrame, videoRequested: true, audioRequested: false }, respond);
  expect(respond).toHaveBeenLastCalledWith({});
  grant({ frame: h.owner.mainFrame, videoRequested: true, audioRequested: true }, respond);
  expect(respond).toHaveBeenLastCalledWith({ video: h.owner.mainFrame, audio: 'loopback' });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), cmd.id, 'answer');
  await expect(pending).resolves.toBe('answer');
});

it('starts Windows source selection while the GPU capture page loads, then waits for registration', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: {} });
  const { readWindowsDesktopSupport } = await import('../windowsHost');
  vi.mocked(readWindowsDesktopSupport).mockResolvedValueOnce('missing');
  h.idleState = 'active';
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } }, 'sdp',
    { fps: 30, quality: 'auto', audio: true }, false, 'attempt',
  );
  await vi.waitFor(() => expect(h.getSources).toHaveBeenCalledOnce());
  expect(h.owner.send).not.toHaveBeenCalled();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const cmd = h.owner.send.mock.lastCall[1];
  expect(cmd).toMatchObject({ gpuCapture: true, sourceId: 'screen:1' });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), cmd.id, 'answer');
  await expect(pending).resolves.toBe('answer');
});

it('grants display swaps once for video only, even for an audio-enabled offer', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32', env: { XDT_REMOTE_DESKTOP_GPU_CAPTURE: '0' } });
  const initial = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    { fps: 30, quality: 'auto', audio: true },
    false,
    'switch-display',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await initial;
  const nextSource = { id: 'screen:1:2', display_id: '1' };
  h.source = Promise.resolve([nextSource]);
  expect(h.deps.pauseVideo()).toBe(true);
  const result = h.deps.resumeVideo({ id: '1', name: 'Main', width: 1920, height: 1080 });
  await flush();
  const command = h.owner.send.mock.calls.at(-1)[1];
  expect(command).toMatchObject({ op: 'display-swap', sourceId: nextSource.id });
  const grant = h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const callback = vi.fn();
  const request = { frame: h.owner.mainFrame, videoRequested: true, audioRequested: true };
  grant({ ...request, frame: {} }, callback);
  expect(callback).toHaveBeenLastCalledWith({});
  grant(request, callback);
  expect(callback).toHaveBeenLastCalledWith({ video: nextSource });
  grant(request, callback);
  expect(callback).toHaveBeenLastCalledWith({});
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, true);
  await expect(result).resolves.toBe(true);
});

it('uses native capture on macOS when exclusions exist before offer or appear mid-session without cursorOverlay', async () => {
  const maskExcludedSpy = vi
    .spyOn(PrivacyScreen.prototype, 'set')
    .mockImplementation(async function (this: PrivacyScreen, enabled: boolean) {
      const excluded = (this as unknown as { excluded: (ids: number[]) => void }).excluded;
      excluded(enabled ? [4242] : []);
    });
  const maskStopSpy = vi.spyOn(PrivacyScreen.prototype, 'stop').mockImplementation(function (
    this: PrivacyScreen,
  ) {
    const excluded = (this as unknown as { excluded: (ids: number[]) => void }).excluded;
    excluded([]);
  });
  try {
    h.source = Promise.resolve([{ id: 'screen:1', display_id: '1' }]);
    setAwayCaptureExcludedWindows([9001]);
    const preExcludedOffer = h.deps.offer(
      { lease: h.lease, display: { id: '1' } },
      'sdp',
      undefined,
      false,
      'pre-excluded',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await flush();
    const firstOffer = h.owner.send.mock.calls.at(-1)[1];
    expect(firstOffer).toMatchObject({
      op: 'offer',
      nativeCapture: true,
      preferNativeVideo: true,
      cursorOverlay: false,
    });
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), firstOffer.id, 'answer');
    await preExcludedOffer;
    h.deps.stopVideo();

    setAwayCaptureExcludedWindows([]);
    const unexcludedOffer = h.deps.offer(
      { lease: h.lease, display: { id: '1' } },
      'sdp',
      undefined,
      false,
      'mid-session-away',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await flush();
    const secondOffer = h.owner.send.mock.calls.at(-1)[1];
    expect(secondOffer).toMatchObject({
      op: 'offer',
      nativeCapture: true,
      cursorOverlay: false,
    });
    expect(secondOffer.preferNativeVideo).toBeUndefined();
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), secondOffer.id, 'answer');
    await unexcludedOffer;

    setAwayCaptureExcludedWindows([9002]);
    expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
      op: 'capture-reset',
      lease: h.lease,
    });
    h.deps.stopVideo();

    setAwayCaptureExcludedWindows([]);
    h.preparePrivacy.mockClear();
    const hd60 = { fps: 60 as const, quality: 'hd' as const, audio: false };
    const privacyOffer = h.deps.offer(
      { lease: h.lease, display: { id: '1' } },
      'sdp',
      hd60,
      false,
      'mid-session-privacy',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await flush();
    const thirdOffer = h.owner.send.mock.calls.at(-1)[1];
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), thirdOffer.id, 'answer');
    await privacyOffer;

    const resetCallsBefore = h.owner.send.mock.calls.filter(
      ([, cmd]: [unknown, { op?: string } | undefined]) => cmd?.op === 'capture-reset',
    ).length;
    await h.deps.privacyScreen(true, () => true);
    expect(h.preparePrivacy).toHaveBeenCalledWith('1', hd60, false);
    const resetCallsAfter = h.owner.send.mock.calls.filter(
      ([, cmd]: [unknown, { op?: string } | undefined]) => cmd?.op === 'capture-reset',
    );
    expect(resetCallsAfter).toHaveLength(resetCallsBefore + 1);
    expect(resetCallsAfter.at(-1)?.[1]).toMatchObject({
      op: 'capture-reset',
      lease: h.lease,
    });
  } finally {
    h.deps.stopPrivacyScreen();
    setAwayCaptureExcludedWindows([]);
    h.deps.stopVideo();
    maskExcludedSpy.mockRestore();
    maskStopSpy.mockRestore();
  }
});

it('drops native textures when the lease expires and stops only an active session', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  const frame = h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME);
  h.handlers.get(DESKTOP_LOCAL.INPUT)(event(), h.lease, 1, [{ type: 'release' }]);
  expect(h.noteInput).toHaveBeenCalledOnce();
  const result = frame(event(), h.lease, true, true);
  const args = h.nativeFrame.mock.calls.at(-1)!;
  expect(args[3]).toMatchObject({ unchanged: true, keyframe: true, texture: { target: h.owner } });
  const { current } = (args[3] as { texture: { current: () => boolean } }).texture;
  expect(current()).toBe(true);
  h.lease = 'other';
  expect(current()).toBe(false);
  await expect(result).resolves.toBeNull();
  h.nativeUserStopped?.();
  expect(h.stop).not.toHaveBeenCalled();
  h.lease = 'lease';
  h.nativeUserStopped?.();
  expect(h.stop).toHaveBeenCalledOnce();
  expect(current()).toBe(false);
});

it('holds capture until privacy masks are confirmed and discards late frames', async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  vi.spyOn(PrivacyScreen.prototype, 'set').mockResolvedValue(undefined);
  const frame = h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME);
  const earlier = frame(event(), h.lease, true, true);
  let ready!: () => void;
  h.preparePrivacy.mockImplementationOnce(() => new Promise<void>((resolve) => { ready = resolve; }));
  const pendingPrivacy = h.deps.privacyScreen(true, () => true);
  await flush();
  await expect(earlier).resolves.toBeNull();
  await expect(frame(event(), h.lease, false, true)).resolves.toBeNull();
  await expect(h.deps.frame('1', true)).resolves.toBeNull();
  expect(h.nativeFrame).toHaveBeenCalledOnce();
  ready();
  await pendingPrivacy;
  await expect(frame(event(), h.lease, true, true)).resolves.toBe('frame');
  await h.deps.privacyScreen(false, () => true);
});

it('holds native video across a display change and resumes it on the new display', async () => {
  vi.stubGlobal('process', { ...process, platform: 'darwin' });
  expect((await h.deps.capabilities()).liveDisplaySwitch).toBe(true);
  // No video yet: nothing to hold.
  expect(h.deps.pauseVideo!()).toBe(false);
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    undefined,
    false,
    'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  const owner = h.owner;
  const frame = h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME);
  const reply = h.handlers.get(DESKTOP_LOCAL.REPLY);
  const swap = async (display: RemoteDesktopDisplay, kept: unknown) => {
    const result = h.deps.resumeVideo!(display);
    await flush();
    const command = owner.send.mock.calls.at(-1)[1];
    expect(command).toMatchObject({ op: 'display-swap', lease: h.lease });
    reply(event(), command.id, kept);
    return result;
  };
  expect(h.deps.pauseVideo!()).toBe(true);
  // The capture page pauses its no-frame timeout for a slow display change.
  expect(owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'display-hold', lease: h.lease });
  h.nativeFrame.mockClear();
  // Frames of the old geometry never reach the held stream.
  await expect(frame(event(), h.lease)).resolves.toBeNull();
  expect(h.nativeFrame).not.toHaveBeenCalled();
  h.nativeStop.mockClear();
  await expect(swap({ id: '5', name: 'Viewer', width: 900, height: 1600 }, true)).resolves.toBe(
    true,
  );
  // Same capture process and peer; only the source follows the new display.
  expect(h.owner).toBe(owner);
  expect(owner.dead).toBe(false);
  expect(h.nativeStop).toHaveBeenCalled();
  await frame(event(), h.lease);
  expect(h.nativeFrame).toHaveBeenLastCalledWith('5', false, undefined);
  // Browser capture (or an ended stream) cannot follow: not reported as kept.
  expect(h.deps.pauseVideo!()).toBe(true);
  await expect(swap({ id: '1', name: 'Main', width: 1920, height: 1080 }, false)).resolves.toBe(
    false,
  );
  // A stopped stream cannot be resumed and is not reported as kept.
  h.deps.stopVideo();
  await expect(
    h.deps.resumeVideo!({ id: '1', name: 'Main', width: 1920, height: 1080 }),
  ).resolves.toBe(false);
});

it('does not advertise or select Windows overlays without a ready native service', async () => {
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  const { readWindowsDesktopSupport } = await import('../windowsHost');
  vi.mocked(readWindowsDesktopSupport)
    .mockResolvedValueOnce('missing')
    .mockResolvedValueOnce('missing');
  expect((await h.deps.capabilities()).cursorOverlay).toBe(false);
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    undefined,
    true,
    'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const command = h.owner.send.mock.calls[0][1];
  expect(command.cursorOverlay).toBe(false);
  expect(command.nativeCapture).toBe(false);
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
});

it('keeps Wayland authorization and relay frames alive across bounded offer retries', async () => {
  h.wayland = true;
  const frame = h.deps.frame('wayland-portal', false, 'lease');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  expect(owner.send.mock.calls[0][1]).toMatchObject({ op: 'prepare', lease: 'lease' });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, null);
  await expect(frame).resolves.toBeNull();
  const offer = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp');
  const rejected = expect(offer).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, 'anBlZw==');
  await flush();
  await vi.advanceTimersByTimeAsync(18_000);
  await rejected;
  expect(owner.dead).toBe(false);
  expect(owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'stop' });
  const fallback = h.deps.frame('wayland-portal', false, 'lease');
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, 'anBlZw==');
  await expect(fallback).resolves.toBe('anBlZw==');
  expect(h.windows).toHaveLength(1);
  expect(
    owner.send.mock.calls.filter(
      ([, command]: [string, DesktopHostCommand]) => command.op === 'prepare',
    ),
  ).toHaveLength(1);
  h.deps.stopVideo();
  expect(owner.dead).toBe(true);
});

it('only grants the system-selected Wayland surface once, and never to a replacement lease', async () => {
  h.wayland = true;
  let select!: (sources: any[]) => void;
  h.source = new Promise((resolve) => {
    select = resolve;
  });
  const frame = h.deps.frame('wayland-portal', false, 'lease');
  const rejected = expect(frame).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  const handler = owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const callback = vi.fn();
  handler({ frame: owner.mainFrame, videoRequested: true, audioRequested: false }, callback);
  expect(callback).not.toHaveBeenCalled();
  const duplicate = vi.fn();
  handler({ frame: owner.mainFrame, videoRequested: true, audioRequested: false }, duplicate);
  expect(duplicate).toHaveBeenCalledWith({});
  h.deps.stopVideo();
  h.lease = 'replacement';
  let selectReplacement!: (sources: any[]) => void;
  h.source = new Promise((resolve) => {
    selectReplacement = resolve;
  });
  const replacementFrame = h.deps.frame('wayland-portal', false, 'replacement');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const replacementOwner = h.owner;
  const replacementHandler =
    replacementOwner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const replacementCallback = vi.fn();
  replacementHandler(
    { frame: replacementOwner.mainFrame, videoRequested: true, audioRequested: false },
    replacementCallback,
  );
  expect(replacementCallback).not.toHaveBeenCalled();
  select([{ id: 'screen:0:0', display_id: '' }]);
  await flush();
  await rejected;
  expect(callback).toHaveBeenCalledExactlyOnceWith({});
  expect(owner.dead).toBe(true);
  const source = { id: 'screen:1:0', display_id: '' };
  selectReplacement([source]);
  await flush();
  expect(replacementCallback).toHaveBeenCalledExactlyOnceWith({ video: source });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), replacementOwner.send.mock.calls.at(-1)[1].id, null);
  await replacementFrame;
});

it('accepts empty PipeWire display IDs only through the authorized portal selection', async () => {
  h.wayland = true;
  const source = { id: 'screen:0:0', display_id: '' };
  h.source = Promise.resolve([source]);
  const frame = h.deps.frame('wayland-portal', false, 'lease');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  const handler = owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const denied = vi.fn();
  handler({ frame: {}, videoRequested: true }, denied);
  expect(denied).toHaveBeenCalledWith({});
  const callback = vi.fn();
  handler({ frame: owner.mainFrame, videoRequested: true, audioRequested: false }, callback);
  await flush();
  expect(callback).toHaveBeenCalledExactlyOnceWith({ video: source });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, null);
  await frame;
});

it('settles a Wayland offer timeout even if its capture owner disappears before peer cleanup', async () => {
  h.wayland = true;
  const pending = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp');
  const rejected = expect(pending).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, 'anBlZw==');
  await flush();
  owner.send.mockImplementation(() => {
    throw new Error('destroyed');
  });
  await vi.advanceTimersByTimeAsync(18_000);
  await rejected;
  expect(owner.dead).toBe(true);
});

it('keeps consent outside the offer timeout and starts video after a late selection', async () => {
  h.wayland = true;
  const lease = { lease: 'lease', display: { id: 'wayland-portal' } };
  const waiting = h.deps.offer(lease, 'sdp');
  const rejected = expect(waiting).rejects.toThrow('DESKTOP_CAPTURE_PENDING');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, null);
  await rejected;
  await vi.advanceTimersByTimeAsync(90_000);
  expect(owner.dead).toBe(false);
  expect(
    owner.send.mock.calls.some(
      ([, command]: [string, DesktopHostCommand]) => command.op === 'offer',
    ),
  ).toBe(false);
  const next = h.deps.offer(lease, 'sdp');
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, 'anBlZw==');
  await flush();
  expect(owner.send.mock.calls.at(-1)[1].op).toBe('offer');
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls.at(-1)[1].id, 'answer');
  await expect(next).resolves.toBe('answer');
  expect(h.windows).toHaveLength(1);
});

it('uses native Hyprland capture for video and relay without opening a portal picker', async () => {
  h.wayland = h.hyprland = true;
  // Source enumeration would never resolve: neither transport may depend on it.
  h.source = new Promise(() => {});
  await expect(h.deps.frame('wayland-portal', false, 'lease')).resolves.toBe('anBlZw==');
  expect(h.windows).toHaveLength(0);
  await expect(h.deps.frame('wayland-portal', false, 'wrong')).rejects.toThrow(
    'DESKTOP_LEASE_EXPIRED',
  );
  expect(h.hyprlandFrame).toHaveBeenCalledTimes(1);
  const result = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp');
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls.at(-1)[1];
  expect(command).toMatchObject({
    op: 'offer',
    nativeCapture: true,
    continuousNativeCapture: true,
  });
  expect(() => structuredClone(command)).not.toThrow();
  expect(command.portalCapture).toBeUndefined();
  await expect(h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME)(event(), 'lease')).resolves.toBe(
    'anBlZw==',
  );
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await expect(result).resolves.toBe('answer');
  h.deps.stopVideo();
  expect(h.hyprlandStop).toHaveBeenCalled();
});

it.each(['control', 'heartbeat'] as const)('authorizes channel %s requests exactly like the relay', async (op) => {
  const settings = await import('../../device-link/settings-store');
  const config = {
    remoteDesktopEnabled: true,
    remoteControlEnabled: true,
    revokedControllers: [] as string[],
  };
  vi.spyOn(settings, 'readDeviceLinkSettings').mockImplementation(() => config as any);
  const { screen } = await import('electron');
  vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
    { id: 1, label: 'Main', size: { width: 1920, height: 1080 } },
  ] as any);
  expect(await h.deps.capabilities()).toMatchObject({ channelRequests: true, signalingContinuity: true });
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  h.controllerState = { peer: 'phone', controlling: true };
  h.controllerRequest.mockResolvedValue({ controlling: true });
  const channel = h.handlers.get(DESKTOP_LOCAL.CHANNEL_REQUEST);
  const control = op === 'control'
    ? { op, lease: h.lease, enabled: true }
    : { op, lease: h.lease };
  await expect(channel(event(), h.lease, control)).resolves.toEqual({
    ok: true,
    result: { controlling: true },
  });
  expect(h.controllerRequest).toHaveBeenLastCalledWith('phone', control, 'media');
  const relayed = { ...control, source: 'media' };
  await requestRemoteDesktop('phone', relayed);
  expect(h.controllerRequest).toHaveBeenLastCalledWith('phone', relayed, 'relay');
  h.controllerRequest.mockClear();
  for (const [value, error] of [
    [{ op: 'start', displayId: '1' }, 'INVALID_REQUEST'],
    [{ op: 'offer', lease: h.lease, sdp: 'x' }, 'INVALID_REQUEST'],
    [{ op: 'windowAction', lease: h.lease, action: 'list' }, 'INVALID_REQUEST'],
    [{ ...control, lease: 'other' }, 'INVALID_REQUEST'],
    [{ op: 'nope' }, 'INVALID_LEASE'],
  ] as const)
    await expect(channel(event(), h.lease, value)).resolves.toEqual({ ok: false, error });
  config.revokedControllers = ['phone'];
  await expect(channel(event(), h.lease, control)).resolves.toEqual({
    ok: false,
    error: 'DESKTOP_UNAVAILABLE',
  });
  expect(h.controllerRequest).not.toHaveBeenCalled();
  config.revokedControllers = [];
  h.controllerRequest.mockRejectedValueOnce(new Error('DESKTOP_VIEW_ONLY'));
  await expect(channel(event(), h.lease, control)).resolves.toEqual({
    ok: false,
    error: 'DESKTOP_VIEW_ONLY',
  });
  await expect(channel(event({ mainFrame: {} }), h.lease, control)).rejects.toThrow(
    'PERMISSION_DENIED',
  );
  await expect(channel(event(), 'other', control)).rejects.toThrow('PERMISSION_DENIED');
  h.controllerState = null;
});

it('does not start a fallback screenshot after the X11 frame lease ends', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  h.x11 = h.x11Capture = true;
  h.source = Promise.resolve([]);
  h.nativeFrame.mockImplementationOnce(async () => {
    h.lease = 'expired';
    return null;
  });
  await expect(h.deps.frame('1', true, h.lease)).resolves.toBeNull();
  expect(h.nativeFrame).toHaveBeenCalledOnce();
  expect(h.getSources).not.toHaveBeenCalled();
});

it('skips waitForGnomeDisplay on non-temporary GNOME Wayland resolution so one-shot beforeChange is not called twice', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    h.wayland = true;
    h.hyprland = false;
    h.gnome = true;
    h.gnomeCapture = true;
    const { setDesktopDisplayMode } = await import('../inputHost');
    const { waitForGnomeDisplay } = await import('../gnomeDesktop');
    vi.mocked(setDesktopDisplayMode).mockImplementationOnce(async (_id, _mode, beforeChange) => {
      beforeChange();
    });
    vi.mocked(waitForGnomeDisplay).mockImplementation(async (_id, _expected, current) => {
      current();
    });
    let stopped = false;
    const oneShotBeforeChange = vi.fn(() => {
      if (stopped) throw new Error('DESKTOP_LEASE_EXPIRED');
      stopped = true;
    });

    await expect(
      h.deps.resolution('gnome:eDP-1', '1', oneShotBeforeChange),
    ).resolves.toBeUndefined();
    expect(oneShotBeforeChange).toHaveBeenCalledTimes(1);
    expect(waitForGnomeDisplay).not.toHaveBeenCalled();

    const expected = { width: 1920, height: 1200 };
    const guard = vi.fn();
    vi.mocked(setDesktopDisplayMode).mockResolvedValueOnce(undefined);
    await h.deps.resolution('gnome:eDP-1', '2', guard, expected);
    expect(waitForGnomeDisplay).toHaveBeenCalledWith('gnome:eDP-1', expected, guard);

    vi.mocked(waitForGnomeDisplay).mockClear();
    vi.mocked(setDesktopDisplayMode).mockResolvedValueOnce(undefined);
    await h.deps.restoreResolution('gnome:eDP-1', '1', guard, expected);
    expect(waitForGnomeDisplay).toHaveBeenCalledWith('gnome:eDP-1', expected, guard);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('advertises liveDisplaySwitch on X11 native capture and falls back when target display is unsupported', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    h.x11 = true;
    h.wayland = false;
    h.hyprland = false;
    h.gnome = false;
    h.gnomeCapture = false;
    const settings = await import('../../device-link/settings-store');
    vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
      remoteDesktopEnabled: true,
      remoteControlEnabled: true,
    } as ReturnType<typeof settings.readDeviceLinkSettings>);

    h.x11Capture = false;
    expect((await h.deps.capabilities()).liveDisplaySwitch).toBe(false);

    h.x11Capture = true;
    const caps = await h.deps.capabilities();
    expect(caps.cursorOverlay).toBe(true);
    expect(caps.liveDisplaySwitch).toBe(true);

    const pending = h.deps.offer(
      { lease: h.lease, display: { id: '1' } },
      'sdp',
      undefined,
      true,
      'x11-switch',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await waitForHostOffer();
    const offerCommand = h.owner.send.mock.calls.at(-1)[1];
    expect(offerCommand).toMatchObject({ op: 'offer', nativeCapture: true, cursorOverlay: true });
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), offerCommand.id, 'answer');
    await pending;

    const owner = h.owner;
    const frame = h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME);
    const reply = h.handlers.get(DESKTOP_LOCAL.REPLY);
    expect(h.deps.pauseVideo!()).toBe(true);
    expect(owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'display-hold', lease: h.lease });

    h.nativeStop.mockClear();
    const resuming = h.deps.resumeVideo!({ id: '2', name: 'DP-2', width: 3840, height: 2160 });
    await flush();
    const swapCommand = owner.send.mock.calls.at(-1)[1];
    expect(swapCommand).toMatchObject({ op: 'display-swap', lease: h.lease });
    reply(event(), swapCommand.id, true);
    await expect(resuming).resolves.toBe(true);
    expect(h.nativeStop).toHaveBeenCalled();
    await frame(event(), h.lease);
    expect(h.nativeFrame).toHaveBeenLastCalledWith('2', true, undefined);

    expect(h.deps.pauseVideo!()).toBe(true);
    const callsBefore = owner.send.mock.calls.length;
    h.x11Display.mockResolvedValueOnce(null);
    await expect(
      h.deps.resumeVideo!({ id: '3', name: '8K', width: 7680, height: 4320 }),
    ).resolves.toBe(false);
    expect(owner.send.mock.calls.length).toBe(callsBefore);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('passes temporary=true only for temporary resolution switches and restoringOriginal=true for restores', async () => {
  const { setDesktopDisplayMode } = await import('../inputHost');
  const setMock = vi.mocked(setDesktopDisplayMode);
  setMock.mockClear();
  const before = vi.fn();

  await h.deps.resolution('1', '2', before);
  expect(setMock).toHaveBeenLastCalledWith('1', '2', before, false, false);

  await h.deps.resolution('1', '2', before, { width: 1280, height: 720 });
  expect(setMock).toHaveBeenLastCalledWith('1', '2', before, false, true);

  await h.deps.restoreResolution('1', '1', before, { width: 1920, height: 1080 });
  expect(setMock).toHaveBeenLastCalledWith('1', '1', before, true);
});

it('prefers a verified GNOME monitor and otherwise keeps the portal available', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  h.wayland = h.gnome = true;
  const settings = await import('../../device-link/settings-store');
  vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
    remoteDesktopEnabled: true,
    remoteControlEnabled: true,
  } as ReturnType<typeof settings.readDeviceLinkSettings>);
  expect((await h.deps.capabilities()).displays).toMatchObject([{ id: 'wayland-portal' }]);
  h.gnomeCapture = true;
  const caps = await h.deps.capabilities();
  expect(caps.displays).toMatchObject([{ id: 'gnome:eDP-1', width: 1440, height: 900 }]);
  expect(caps).toMatchObject({ cursorOverlay: true, canControl: false, liveDisplaySwitch: true });
  expect(await h.deps.displayPresent('gnome:eDP-1')).toBe(true);
  expect(await h.deps.displayPresent('gnome:missing')).toBe(false);
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: 'gnome:eDP-1' } },
    'sdp',
    undefined,
    true,
    'gnome-live',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls.at(-1)[1];
  expect(command).toMatchObject({
    op: 'offer',
    nativeCapture: true,
    continuousNativeCapture: true,
    cursorOverlay: true,
  });
  expect(command.sourceId).toBeUndefined();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
  const frame = h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME);
  await expect(frame(event(), h.lease)).resolves.toBe('frame');
  expect(h.nativeFrame).toHaveBeenLastCalledWith('gnome:eDP-1', true, undefined);
  expect(h.getSources).not.toHaveBeenCalled();
  await expect(h.deps.frame('gnome:eDP-1', false, 'old')).rejects.toThrow('DESKTOP_LEASE_EXPIRED');
  h.nativeFrame.mockImplementationOnce(async () => {
    h.lease = 'replacement';
    return 'late';
  });
  await expect(h.deps.frame('gnome:eDP-1', false, h.lease)).resolves.toBeNull();
});

it('advertises native Wayland geometry to existing viewers without a 16:9 placeholder', async () => {
  h.wayland = h.hyprland = true;
  const settings = await import('../../device-link/settings-store');
  const { screen } = await import('electron');
  vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
    remoteDesktopEnabled: true,
    remoteControlEnabled: true,
  } as any);
  vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
    { id: 1, bounds: { x: 0, y: 0, width: 1600, height: 1000 } },
  ] as any);
  expect((await h.deps.capabilities()).displays).toEqual([
    { id: 'hyprland:eDP-2', name: 'eDP-2', width: 1600, height: 1000 },
  ]);
});

it.each([true, false])(
  'advertises Linux control only after the native protocol probe succeeds: %s',
  async (supported) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      h.wayland = h.hyprland = true;
      h.linuxInput = supported;
      const settings = await import('../../device-link/settings-store');
      const { screen } = await import('electron');
      vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
        remoteDesktopEnabled: true,
        remoteControlEnabled: true,
      } as any);
      vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
        { id: 1, bounds: { x: 0, y: 0, width: 1600, height: 1000 } },
      ] as any);
      expect((await h.deps.capabilities()).canControl).toBe(supported);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  },
);

it.each([false, true])(
  'refuses native input outside the full Hyprland surface: %s',
  async (hyprland) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      h.wayland = true;
      h.hyprland = hyprland;
      h.linuxInput = !hyprland;
      h.startInput.mockClear();
      await expect(h.deps.startInput('wayland-portal')).rejects.toThrow(
        'DESKTOP_INPUT_UNSUPPORTED',
      );
      expect(h.startInput).not.toHaveBeenCalled();
      h.hyprland = h.linuxInput = true;
      await h.deps.startInput('wayland-portal');
      expect(h.startInput).toHaveBeenCalledExactlyOnceWith('wayland-portal');
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  },
);

it('binds Linux audio to the exact capture window, opted-in video lease and stop', async () => {
  h.wayland = h.hyprland = h.linuxAudio = true;
  const result = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp', {
    audio: true,
  });
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls.at(-1)[1];
  expect(command.nativeAudio).toBe(true);
  expect(h.audioStart).toHaveBeenCalledOnce();
  const read = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO);
  await expect(read(event(), 'lease')).resolves.toHaveLength(8);
  h.unlocked.mockResolvedValue(false);
  h.audioStop.mockClear();
  await expect(read(event(), 'lease')).rejects.toThrow('PERMISSION_DENIED');
  expect(h.audioStop).toHaveBeenCalledOnce();
  await expect(read(event({ mainFrame: {} }), 'lease')).rejects.toThrow('PERMISSION_DENIED');
  await expect(read(event(), 'old-lease')).rejects.toThrow('PERMISSION_DENIED');
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await result;
  const owner = h.owner;
  h.deps.stopVideo();
  expect(h.audioStop).toHaveBeenCalled();
  await expect(read(event(owner), 'lease')).rejects.toThrow('PERMISSION_DENIED');
  expect(h.audioRead).toHaveBeenCalledOnce();
});

it('does not start Linux audio while locked or unknown, and denies samples after locking', async () => {
  h.wayland = h.hyprland = h.linuxAudio = true;
  h.unlocked.mockResolvedValue(false);
  const result = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp', {
    audio: true,
  });
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  expect(h.audioStart).not.toHaveBeenCalled();
  const command = h.owner.send.mock.calls.at(-1)[1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await result;
  const read = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO);
  await expect(read(event(), 'lease')).rejects.toThrow('PERMISSION_DENIED');
  expect(h.audioRead).not.toHaveBeenCalled();
  h.audioStop.mockClear();
  h.powerHandlers.get('lock-screen')!();
  expect(h.audioStop).toHaveBeenCalledOnce();
  h.powerHandlers.get('unlock-screen')!();
  expect(h.audioStop).toHaveBeenCalledTimes(2);
  expect(h.audioStart).not.toHaveBeenCalled();
});

it('does not read or stop replacement Linux audio after a delayed lock check', async () => {
  h.wayland = h.hyprland = h.linuxAudio = true;
  const result = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp', {
    audio: true,
  });
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls.at(-1)[1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await result;
  let resolve!: (value: boolean) => void;
  h.unlocked.mockImplementationOnce(
    () =>
      new Promise<boolean>((done) => {
        resolve = done;
      }),
  );
  const pending = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO)(event(), 'lease');
  h.deps.stopVideo();
  h.audioStop.mockClear();
  resolve(false);
  await expect(pending).rejects.toThrow('PERMISSION_DENIED');
  expect(h.audioStop).not.toHaveBeenCalled();
  expect(h.audioRead).not.toHaveBeenCalled();
});

it.each(['unlock', 'relock', 'stop'])(
  'resumes Linux audio only for a still-current confirmed unlock: %s',
  async (outcome) => {
    h.wayland = h.hyprland = h.linuxAudio = true;
    const result = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp', {
      audio: true,
    });
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await flush();
    const command = h.owner.send.mock.calls.at(-1)[1];
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
    await result;
    h.audioStart.mockClear();
    let resolve!: (value: boolean) => void;
    h.unlocked.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    h.powerHandlers.get('unlock-screen')!();
    if (outcome === 'relock') h.powerHandlers.get('lock-screen')!();
    if (outcome === 'stop') h.deps.stopVideo();
    resolve(true);
    await flush();
    if (outcome === 'unlock') {
      expect(h.audioStart).toHaveBeenCalledOnce();
      expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
        op: 'capture-reset',
        lease: 'lease',
        nativeAudio: true,
      });
    } else expect(h.audioStart).not.toHaveBeenCalled();
  },
);

it.each([true, false])(
  'bounds same-screen audio recovery after the initial grant was consumed=%s',
  async (consumed) => {
    const pending = h.deps.offer(
      { lease: h.lease, display: { id: '1' } },
      'sdp',
      { audio: true, fps: 30, quality: 'auto' },
      true,
      'attempt',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await waitForHostOffer();
    const owner = h.owner;
    const grant = owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
    const callback = vi.fn();
    const request = { frame: owner.mainFrame, videoRequested: true, audioRequested: true };
    if (consumed) {
      grant(request, callback);
      expect(callback).toHaveBeenLastCalledWith({
        video: { id: 'screen:1', display_id: '1' },
        audio: 'loopback',
      });
    }
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls[0][1].id, 'answer');
    await pending;
    // An OS denial can happen before the first display grant is consumed.
    // The answered video lease still permits only bounded audio recovery.
    for (const invalid of [
      { ...request, frame: {} },
      { ...request, audioRequested: false },
      { ...request, videoRequested: false },
    ]) {
      grant(invalid, callback);
      expect(callback).toHaveBeenLastCalledWith({});
    }
    for (let i = consumed ? 1 : 0; i < 1 + DESKTOP_AUDIO_RETRY_MS.length; i++) {
      grant(request, callback);
      expect(callback).toHaveBeenLastCalledWith({
        video: { id: 'screen:1', display_id: '1' },
        audio: 'loopback',
      });
    }
    grant(request, callback);
    expect(callback).toHaveBeenLastCalledWith({});
    expect(owner.dead).toBe(false);
  },
);

it('revokes audio recovery with the lease and never grants it to an audio-off replacement', async () => {
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    { audio: true, fps: 30, quality: 'auto' },
    true,
    'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const oldOwner = h.owner;
  const oldGrant = oldOwner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), oldOwner.send.mock.calls[0][1].id, 'answer');
  await pending;
  h.lease = 'replacement';
  const callback = vi.fn();
  const oldRequest = { frame: oldOwner.mainFrame, videoRequested: true, audioRequested: true };
  oldGrant(oldRequest, callback);
  expect(callback).toHaveBeenLastCalledWith({});
  const replacement = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  const grant = owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  oldGrant(oldRequest, callback);
  expect(callback).toHaveBeenLastCalledWith({});
  const request = { ...oldRequest, frame: owner.mainFrame };
  grant(request, callback);
  expect(callback).toHaveBeenLastCalledWith({ video: { id: 'screen:1', display_id: '1' } });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.calls[0][1].id, 'answer');
  await replacement;
  grant(request, callback);
  expect(callback).toHaveBeenLastCalledWith({});
  expect(owner.dead).toBe(false);
});

it('starts and retunes video for a background viewer without a new offer', async () => {
  h.background = true;
  const pending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    { fps: 60, quality: 'auto', audio: false },
    false,
    'attempt',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const offer = h.owner.send.mock.calls[0][1];
  expect(offer).toMatchObject({ op: 'offer', lease: h.lease, background: true });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), offer.id, 'answer');
  await pending;
  const owner = h.owner;
  const sent = owner.send.mock.calls.length;
  h.deps.videoBackground('stale', false);
  expect(owner.send).toHaveBeenCalledTimes(sent);
  h.deps.videoBackground(h.lease, false);
  expect(owner.send.mock.calls.at(-1)[1]).toMatchObject({
    op: 'background-viewing',
    lease: h.lease,
    background: false,
  });
  expect(h.windows).toHaveLength(1);
});

it('streams only the 代输入 window: native window capture, no screen source, no audio', async () => {
  h.handoff = { windowId: 4242, pid: 77 };
  await expect(
    h.deps.offer({ lease: h.lease, display: { id: '1' } }, 'sdp', { audio: true }, false, 'a'),
  ).rejects.toThrow('DESKTOP_AUDIO_UNAVAILABLE');
  h.setWindow.mockClear();
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const command = h.owner.send.mock.calls[0][1];
  // The window stream is the native overlay capture of that one window.
  expect(h.setWindow).toHaveBeenLastCalledWith(4242);
  expect(command).toMatchObject({ op: 'offer', nativeCapture: true, cursorOverlay: true });
  expect(command.sourceId).toBeUndefined();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
  // Relay frames read the same window.
  h.nativeFrame.mockClear();
  await h.deps.frame('1', false, h.lease);
  expect(h.nativeFrame).toHaveBeenLastCalledWith('1', true, undefined);
  h.deps.stopVideo();
  expect(h.setWindow).toHaveBeenLastCalledWith(null);
});

it.each([
  ['10.0.19040', false],
  ['10.0.19041', true],
  ['10.0.26100', true],
] as const)('Windows %s 只在支持的版本响应手动遮屏请求', async (release, supported) => {
  // 平台能力在模块加载时确定，不能沿用默认的 macOS 实例。
  const { deps, permissionDeps, inputFailure } = h;
  vi.stubGlobal('process', { ...process, platform: 'win32' });
  vi.resetModules();
  vi.doMock('node:os', async (original) => ({
    ...(await original<typeof import('node:os')>()),
    release: () => release,
  }));
  try {
    const settings = await import('../../device-link/settings-store');
    vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
      remoteDesktopEnabled: true,
      remoteControlEnabled: true,
      revokedControllers: ['revoked'],
    } as ReturnType<typeof settings.readDeviceLinkSettings>);
    const { screen } = await import('electron');
    vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
      { id: 1, label: 'Main', size: { width: 1920, height: 1080 } },
    ] as ReturnType<typeof screen.getAllDisplays>);
    const { PrivacyScreen: WindowsScreen } = await import('../privacyScreen');
    const set = vi.spyOn(WindowsScreen.prototype, 'set').mockResolvedValue(undefined);
    await import('../index');
    const current = () => true;
    expect(h.deps.authorized('revoked')).toBe(false);
    await h.deps.prepare(current);
    expect((await h.deps.capabilities()).privacyScreen).toBe(supported);
    expect(set).not.toHaveBeenCalled();
    if (supported) {
      await h.deps.privacyScreen(true, current);
      expect(set).toHaveBeenCalledWith(true, current);
      await h.deps.privacyScreen(false, current);
      expect(set).toHaveBeenLastCalledWith(false, current);
    } else {
      await expect(h.deps.privacyScreen(true, current)).rejects.toThrow(
        'DESKTOP_PRIVACY_UNAVAILABLE',
      );
      expect(set).not.toHaveBeenCalled();
    }
  } finally {
    vi.doUnmock('node:os');
    vi.resetModules();
    Object.assign(h, { deps, permissionDeps, inputFailure });
  }
});

it('uses lease-bound PipeWire audio with X11 Chromium video and never grants loopback', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  h.x11 = true;
  h.linuxAudio = true;
  const pending = h.deps.offer(
    { lease: 'lease', display: { id: '1' } },
    'sdp',
    { audio: true },
    false,
    'x11-audio',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const command = h.owner.send.mock.calls.at(-1)[1];
  expect(command).toMatchObject({ op: 'offer', nativeAudio: true });
  expect(h.audioStart).toHaveBeenCalledOnce();
  const grant = h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const respond = vi.fn();
  grant({ frame: h.owner.mainFrame, videoRequested: true, audioRequested: true }, respond);
  expect(respond.mock.lastCall?.[0]?.audio).toBeUndefined();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
  h.audioStop.mockClear();
  h.powerHandlers.get('lock-screen')!();
  expect(h.audioStop).toHaveBeenCalledOnce();
  expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'capture-reset' });
});

it('stops and resumes X11 audio on logind lock transitions without Electron lock events', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  h.x11 = true;
  h.linuxAudio = h.graphicalSession = true;
  const pending = h.deps.offer(
    { lease: 'lease', display: { id: '1' } }, 'sdp', { audio: true }, false, 'x11-audio-lock',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const command = h.owner.send.mock.calls.at(-1)[1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
  expect(h.logindUnlocked).toHaveBeenCalledWith({ XDG_SESSION_ID: '2' }, true);
  expect(h.audioStart).toHaveBeenCalledOnce();
  h.audioStop.mockClear();
  h.logindUnlocked.mockResolvedValue(false);
  await vi.advanceTimersByTimeAsync(250);
  expect(h.audioStop).toHaveBeenCalledOnce();
  expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'capture-reset', nativeAudio: false });
  h.logindUnlocked.mockResolvedValue(true);
  await vi.advanceTimersByTimeAsync(250);
  expect(h.audioStart).toHaveBeenCalledTimes(2);
  expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'capture-reset', nativeAudio: true });
  h.deps.stopVideo();
  const checks = h.logindUnlocked.mock.calls.length;
  await vi.advanceTimersByTimeAsync(1000);
  expect(h.logindUnlocked).toHaveBeenCalledTimes(checks);
});

it.each(['lock', 'replace', 'stop'])(
  'discards a late logind unlock and audio read after %s',
  async (action) => {
    Object.defineProperty(process, 'platform', { value: 'linux' });
    h.x11 = h.linuxAudio = h.graphicalSession = true;
    h.logindUnlocked.mockResolvedValueOnce(false);
    const pending = h.deps.offer(
      { lease: 'lease', display: { id: '1' } }, 'sdp', { audio: true }, false, 'x11-lock',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await waitForHostOffer();
    const command = h.owner.send.mock.calls.at(-1)[1];
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
    await pending;
    let resolve!: (value: boolean) => void;
    h.logindUnlocked.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await vi.advanceTimersByTimeAsync(250);
    const read = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO)(event(), 'lease');
    if (action === 'lock') h.powerHandlers.get('lock-screen')!();
    if (action === 'replace') h.lease = 'replacement';
    if (action === 'stop') h.deps.stopVideo();
    h.audioStop.mockClear();
    resolve(true);
    await expect(read).rejects.toThrow('PERMISSION_DENIED');
    expect(h.audioRead).not.toHaveBeenCalled();
    expect(h.audioStart).not.toHaveBeenCalled();
    expect(h.audioStop).not.toHaveBeenCalled();
  },
);

it('keeps X11 audio off while session discovery fails and resumes after it succeeds', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  h.x11 = true;
  h.linuxAudio = true;
  h.graphicalSession = 'unavailable';
  const pending = h.deps.offer(
    { lease: 'lease', display: { id: '1' } }, 'sdp', { audio: true }, false, 'x11-audio-rediscover',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  const command = h.owner.send.mock.calls.at(-1)[1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await pending;
  expect(h.audioStart).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(500);
  expect(h.audioStart).not.toHaveBeenCalled();
  h.graphicalSession = true;
  await vi.advanceTimersByTimeAsync(250);
  expect(h.logindUnlocked).toHaveBeenCalledWith({ XDG_SESSION_ID: '2' }, true);
  expect(h.audioStart).toHaveBeenCalledOnce();
  expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({ op: 'capture-reset', nativeAudio: true });
  h.deps.stopVideo();
});

it.each([
  { mode: 'gnome-ready', gnomeSession: true, gnomeReady: true, linuxAudio: true, expected: true },
  { mode: 'gnome-no-pw', gnomeSession: true, gnomeReady: true, linuxAudio: false, expected: false },
  { mode: 'gnome-unready', gnomeSession: true, gnomeReady: false, linuxAudio: true, expected: false },
  { mode: 'portal-wayland', gnomeSession: false, gnomeReady: false, linuxAudio: true, expected: false },
])(
  'advertises Wayland systemAudio only for ready GNOME sessions with PipeWire ($mode -> $expected)',
  async ({ gnomeSession, gnomeReady, linuxAudio, expected }) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      h.wayland = true;
      h.hyprland = false;
      h.gnome = gnomeSession;
      h.gnomeCapture = gnomeReady;
      h.linuxAudio = linuxAudio;
      const settings = await import('../../device-link/settings-store');
      vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
        remoteDesktopEnabled: true,
        remoteControlEnabled: true,
      } as ReturnType<typeof settings.readDeviceLinkSettings>);
      expect((await h.deps.capabilities()).systemAudio).toBe(expected);
      expect(h.probeRawOutputArgs).toHaveBeenCalledTimes(expected ? 1 : 0);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  },
);

it('gates GNOME Wayland PipeWire audio on logind lock transitions, powerMonitor, and lease lifetime without loopback', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    h.wayland = true;
    h.hyprland = false;
    h.gnome = true;
    h.gnomeCapture = true;
    h.linuxAudio = true;
    h.graphicalSession = true;
    const pending = h.deps.offer(
      { lease: 'lease', display: { id: 'gnome:eDP-1' } },
      'sdp',
      { audio: true },
      true,
      'gnome-audio-lock',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await waitForHostOffer();
    const command = h.owner.send.mock.calls.at(-1)[1];
    expect(command).toMatchObject({
      op: 'offer',
      nativeCapture: true,
      continuousNativeCapture: true,
      nativeAudio: true,
    });
    expect(command.sourceId).toBeUndefined();
    expect(h.probeRawOutputArgs).toHaveBeenCalledOnce();
    expect(h.logindUnlocked).toHaveBeenCalledWith({ XDG_SESSION_ID: '2' }, true);
    expect(h.audioStart).toHaveBeenCalledOnce();

    const grant = h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
    const respond = vi.fn();
    grant({ frame: h.owner.mainFrame, videoRequested: true, audioRequested: true }, respond);
    expect(respond).toHaveBeenLastCalledWith({});

    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
    await pending;

    const read = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO);
    h.supportsLinuxAudio.mockClear();
    await expect(read(event(), 'lease')).resolves.toHaveLength(8);
    expect(h.supportsLinuxAudio).not.toHaveBeenCalled();

    h.audioStop.mockClear();
    h.logindUnlocked.mockResolvedValue(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.audioStop).toHaveBeenCalledOnce();
    expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
      op: 'capture-reset',
      lease: 'lease',
      nativeAudio: false,
    });
    await expect(read(event(), 'lease')).rejects.toThrow('PERMISSION_DENIED');

    h.logindUnlocked.mockResolvedValue(true);
    await vi.advanceTimersByTimeAsync(250);
    expect(h.audioStart).toHaveBeenCalledTimes(2);
    expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
      op: 'capture-reset',
      lease: 'lease',
      nativeAudio: true,
    });
    await expect(read(event(), 'lease')).resolves.toHaveLength(8);

    h.audioStop.mockClear();
    h.audioStart.mockClear();
    h.logindUnlocked.mockResolvedValue(false);
    h.powerHandlers.get('lock-screen')!();
    expect(h.audioStop).toHaveBeenCalledOnce();
    h.powerHandlers.get('unlock-screen')!();
    await flush();
    expect(h.audioStart).not.toHaveBeenCalled();
    h.logindUnlocked.mockResolvedValue(true);
    h.powerHandlers.get('unlock-screen')!();
    await flush();
    expect(h.audioStart).toHaveBeenCalledOnce();
    expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
      op: 'capture-reset',
      lease: 'lease',
      nativeAudio: true,
    });

    const owner = h.owner;
    h.audioStop.mockClear();
    h.deps.stopVideo();
    expect(h.audioStop).toHaveBeenCalledOnce();
    await expect(read(event(owner), 'lease')).rejects.toThrow('PERMISSION_DENIED');
    const checks = h.logindUnlocked.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.logindUnlocked).toHaveBeenCalledTimes(checks);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it.each(['unavailable', 'throw'] as const)(
  'keeps GNOME Wayland audio off when session discovery returns %s and resumes after recovery',
  async (failure) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      h.wayland = true;
      h.hyprland = false;
      h.gnome = true;
      h.gnomeCapture = true;
      h.linuxAudio = true;
      h.graphicalSession = failure;
      const pending = h.deps.offer(
        { lease: 'lease', display: { id: 'gnome:eDP-1' } },
        'sdp',
        { audio: true },
        true,
        `gnome-audio-rediscover-${failure}`,
      );
      h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
      await waitForHostOffer();
      const command = h.owner.send.mock.calls.at(-1)[1];
      h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
      await pending;

      const read = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO);
      expect(h.audioStart).not.toHaveBeenCalled();
      await expect(read(event(), 'lease')).rejects.toThrow('PERMISSION_DENIED');
      await vi.advanceTimersByTimeAsync(500);
      expect(h.audioStart).not.toHaveBeenCalled();

      h.graphicalSession = true;
      await vi.advanceTimersByTimeAsync(250);
      expect(h.logindUnlocked).toHaveBeenCalledWith({ XDG_SESSION_ID: '2' }, true);
      expect(h.audioStart).toHaveBeenCalledOnce();
      expect(h.owner.send.mock.calls.at(-1)[1]).toMatchObject({
        op: 'capture-reset',
        lease: 'lease',
        nativeAudio: true,
      });
      await expect(read(event(), 'lease')).resolves.toHaveLength(8);
      h.deps.stopVideo();
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  },
);

it('keeps pure Portal Wayland without system audio, PipeWire capture, or loopback grants', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    h.wayland = true;
    h.hyprland = false;
    h.gnome = false;
    h.gnomeCapture = false;
    h.linuxAudio = true;
    const settings = await import('../../device-link/settings-store');
    vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
      remoteDesktopEnabled: true,
      remoteControlEnabled: true,
    } as ReturnType<typeof settings.readDeviceLinkSettings>);
    expect((await h.deps.capabilities()).systemAudio).toBe(false);

    const pending = h.deps.offer(
      { lease: 'lease', display: { id: 'wayland-portal' } },
      'sdp',
      { audio: true },
      false,
      'portal-no-audio',
    );
    h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
    await flush();
    const frameRequest = h.owner.send.mock.calls.find(
      ([, msg]: [unknown, DesktopHostCommand]) => msg.op === 'frame',
    )![1];
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), frameRequest.id, 'anBlZw==');
    await flush();
    const offerCommand = h.owner.send.mock.calls.find(
      ([, msg]: [unknown, DesktopHostCommand]) => msg.op === 'offer',
    )![1];
    expect(offerCommand).toMatchObject({ op: 'offer', portalCapture: true });
    expect(offerCommand.nativeAudio).toBeUndefined();
    expect(h.audioStart).not.toHaveBeenCalled();

    const grant = h.owner.session.setDisplayMediaRequestHandler.mock.calls[0][0];
    const respond = vi.fn();
    grant({ frame: h.owner.mainFrame, videoRequested: true, audioRequested: true }, respond);
    expect(respond).toHaveBeenLastCalledWith({});

    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), offerCommand.id, 'answer');
    await pending;
    await expect(h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO)(event(), 'lease')).rejects.toThrow(
      'PERMISSION_DENIED',
    );
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('advertises and starts X11 input while retaining the local opt-in', async () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'linux' });
  try {
    h.wayland = h.hyprland = false;
    h.x11 = h.linuxInput = true;
    const settings = await import('../../device-link/settings-store');
    const { screen } = await import('electron');
    vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
      { id: 1, size: { width: 800, height: 600 }, bounds: { x: 0, y: 0, width: 800, height: 600 } },
    ] as any);
    const config = { remoteDesktopEnabled: true, remoteControlEnabled: true };
    vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue(config as any);
    expect((await h.deps.capabilities()).canControl).toBe(true);
    h.startInput.mockClear();
    await h.deps.startInput('1');
    expect(h.startInput).toHaveBeenCalledExactlyOnceWith('1');
    config.remoteDesktopEnabled = false;
    expect((await h.deps.capabilities()).canControl).toBe(false);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});

it('keeps GNOME view-only until the verified helper is available and preserves the local opt-in', async () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  h.wayland = h.gnome = h.gnomeCapture = true;
  const settings = await import('../../device-link/settings-store');
  const config = { remoteDesktopEnabled: true, remoteControlEnabled: true };
  vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue(config as any);
  expect((await h.deps.capabilities()).canControl).toBe(false);
  h.startInput.mockClear();
  await expect(h.deps.startInput('gnome:eDP-1')).rejects.toThrow('DESKTOP_INPUT_UNSUPPORTED');
  expect(h.startInput).not.toHaveBeenCalled();
  h.linuxInput = true;
  expect((await h.deps.capabilities()).canControl).toBe(true);
  await h.deps.startInput('gnome:eDP-1');
  expect(h.startInput).toHaveBeenCalledExactlyOnceWith('gnome:eDP-1');
  config.remoteControlEnabled = false;
  expect((await h.deps.capabilities()).canControl).toBe(false);
});

it.each([
  { mode: 'x11', wayland: false, gnome: false, x11Clip: true, gnomeClip: false, expected: true },
  { mode: 'gnome-wayland', wayland: true, gnome: true, x11Clip: false, gnomeClip: true, expected: true },
  { mode: 'portal-wayland', wayland: true, gnome: false, x11Clip: false, gnomeClip: true, expected: false },
])(
  'advertises Linux clipboard capabilities on $mode: $expected',
  async ({ wayland, gnome, x11Clip, gnomeClip, expected }) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'linux' });
    try {
      h.wayland = wayland;
      h.hyprland = false;
      h.gnome = gnome;
      h.gnomeCapture = gnome;
      h.x11Clipboard = x11Clip;
      h.gnomeClipboard = gnomeClip;
      const settings = await import('../../device-link/settings-store');
      const { screen } = await import('electron');
      vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
        { id: 1, size: { width: 1600, height: 1000 }, bounds: { x: 0, y: 0, width: 1600, height: 1000 } },
      ] as unknown as Electron.Display[]);
      const config = {
        remoteDesktopEnabled: true,
        remoteControlEnabled: true,
      } as ReturnType<typeof settings.readDeviceLinkSettings>;
      vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue(config);
      expect(await h.deps.capabilities()).toMatchObject({
        clipboardContent: expected,
        clipboardSync: expected,
        clipboardInline: expected,
        clipboardText: expected,
      });
      config.remoteDesktopEnabled = false;
      expect(await h.deps.capabilities()).toMatchObject({
        clipboardContent: false,
        clipboardSync: false,
        clipboardInline: false,
        clipboardText: false,
      });
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  },
);

it('retires the GNOME clipboard helper on lock and disconnect', () => {
  Object.defineProperty(process, 'platform', { value: 'linux' });
  h.wayland = h.gnome = h.gnomeCapture = h.gnomeClipboard = true;
  h.powerHandlers.get('lock-screen')!();
  expect(h.stopGnomeClipboard).toHaveBeenCalledOnce();
  h.controllerState = { peer: 'phone', controlling: true };
  try {
    h.deps.changed();
    expect(h.stopGnomeClipboard).toHaveBeenCalledOnce();
  } finally {
    h.controllerState = null;
    h.deps.changed();
  }
  expect(h.stopGnomeClipboard).toHaveBeenCalledTimes(2);
});

it('scopes secondary capture startup failures and early capture-stop to the reserved lease', async () => {
  const { screen } = await import('electron');
  vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
    {
      id: 1,
      label: 'DP-1',
      scaleFactor: 1,
      size: { width: 1920, height: 1080 },
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    },
    {
      id: 2,
      label: 'DP-2',
      scaleFactor: 1,
      size: { width: 1920, height: 1080 },
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
    },
  ] as any);
  h.activeLeases.add('lease-1');
  h.activeLeases.add('lease-2');
  h.source = Promise.resolve([
    { id: 'screen:1', display_id: '1' },
    { id: 'screen:2', display_id: '2' },
  ]);

  const offer1 = h.deps.offer(
    { lease: 'lease-1', display: { id: '1' } },
    'sdp-1',
    undefined,
    false,
    'attempt-1',
  );
  const win1 = h.windows[h.windows.length - 1];
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event(win1));
  await vi.waitFor(() => {
    expect(win1.send).toHaveBeenCalledWith(
      DESKTOP_LOCAL.COMMAND,
      expect.objectContaining({ op: 'offer', lease: 'lease-1' }),
    );
  });
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(win1), win1.send.mock.lastCall[1].id, 'answer-1');
  await expect(offer1).resolves.toBe('answer-1');

  const offer2 = h.deps.offer(
    { lease: 'lease-2', display: { id: '2' } },
    'sdp-2',
    undefined,
    false,
    'attempt-2',
  );
  const win2 = h.windows[h.windows.length - 1];
  expect(win2).not.toBe(win1);
  win2.fail();
  await expect(offer2).rejects.toThrow();

  expect(h.stopLeaseById).toHaveBeenCalledWith('lease-2', 'capture-exited');
  expect(h.stop).not.toHaveBeenCalled();
  expect(win1.dead).toBe(false);
  expect(win2.dead).toBe(true);
  expect(h.activeLeases.has('lease-1')).toBe(true);
  expect(h.activeLeases.has('lease-2')).toBe(false);
  expect(() => h.handlers.get(DESKTOP_LOCAL.VIEW_HEARTBEAT)(event(win1), 'lease-1')).not.toThrow();

  h.stopLeaseById.mockClear();
  h.activeLeases.add('lease-3');
  let resolveIce!: (servers: any[]) => void;
  h.iceConfig.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveIce = resolve;
      }),
  );
  const offer3 = h.deps.offer(
    { lease: 'lease-3', display: { id: '2' } },
    'sdp-3',
    undefined,
    false,
    'attempt-3',
  );
  const win3 = h.windows[h.windows.length - 1];
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event(win3));
  await vi.waitFor(() => expect(resolveIce).toBeTypeOf('function'));
  h.handlers.get(DESKTOP_LOCAL.CAPTURE_STOP)(event(win3));
  resolveIce([]);
  await expect(offer3).rejects.toThrow('DESKTOP_LEASE_EXPIRED');

  expect(h.stopLeaseById).toHaveBeenCalledWith('lease-3', 'capture-stop');
  expect(h.stop).not.toHaveBeenCalled();
  expect(win1.dead).toBe(false);
  expect(win3.dead).toBe(true);
  expect(h.activeLeases.has('lease-1')).toBe(true);
  expect(h.activeLeases.has('lease-3')).toBe(false);
});

it('binds simultaneous display grants to their own capture frame in a shared session', async () => {
  const { screen } = await import('electron');
  vi.spyOn(screen, 'getAllDisplays').mockReturnValue([
    {
      id: 1,
      label: 'DP-1',
      scaleFactor: 1,
      size: { width: 1920, height: 1080 },
      bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    },
    {
      id: 2,
      label: 'DP-2',
      scaleFactor: 1,
      size: { width: 1920, height: 1080 },
      bounds: { x: 1920, y: 0, width: 1920, height: 1080 },
    },
  ] as any);
  h.activeLeases.add('lease-1');
  h.activeLeases.add('lease-2');
  h.source = Promise.resolve([
    { id: 'screen:1', display_id: '1' },
    { id: 'screen:2', display_id: '2' },
  ]);
  const offers = ['1', '2'].map((id) => h.deps.offer(
    { lease: 'lease-' + id, display: { id } }, 'sdp-' + id,
  ));
  const [first, second] = h.windows;
  second.session = first.session;
  for (const win of [first, second]) h.handlers.get(DESKTOP_LOCAL.REGISTER)(event(win));
  await vi.waitFor(() => {
    for (const win of [first, second])
      expect(win.send).toHaveBeenCalledWith(DESKTOP_LOCAL.COMMAND, expect.objectContaining({ op: 'offer' }));
  });
  expect(first.session.setDisplayMediaRequestHandler).toHaveBeenCalledOnce();
  const handler = first.session.setDisplayMediaRequestHandler.mock.calls[0][0];
  const receive = vi.fn();
  for (const [win, id] of [[second, '2'], [first, '1']] as const) {
    handler({ frame: win.mainFrame, videoRequested: true, audioRequested: true }, receive);
    expect(receive).toHaveBeenLastCalledWith({ video: { id: 'screen:' + id, display_id: id } });
    handler({ frame: win.mainFrame, videoRequested: true }, receive);
    expect(receive).toHaveBeenLastCalledWith({});
    h.handlers.get(DESKTOP_LOCAL.REPLY)(event(win), win.send.mock.lastCall[1].id, 'answer-' + id);
  }
  await expect(Promise.all(offers)).resolves.toEqual(['answer-1', 'answer-2']);
  expect(() => h.handlers.get(DESKTOP_LOCAL.VIEW_HEARTBEAT)(event(first), 'lease-2')).toThrow('PERMISSION_DENIED');
  h.handlers.get(DESKTOP_LOCAL.CAPTURE_STOP)(event(first));
  expect(first.dead).toBe(true);
  expect(second.dead).toBe(false);
  expect(() => h.handlers.get(DESKTOP_LOCAL.VIEW_HEARTBEAT)(event(second), 'lease-2')).not.toThrow();
});

it('releases only the retiring desktop capture when its ICE retirement times out', async () => {
  vi.stubGlobal('process', { ...process, platform: 'linux' });
  h.gracefulClose = true;
  const pending = offer();
  const old = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), old.send.mock.calls[0][1].id, 'answer');
  await pending;
  h.nativeStop.mockClear();
  const closing = h.deps.ice({
    op: 'ice',
    lease: h.lease,
    attemptId: 'attempt',
    retire: true,
    after: 0,
    candidates: [],
  });
  const rejected = expect(closing).rejects.toThrow('DESKTOP_VIDEO_TIMEOUT');
  await vi.advanceTimersByTimeAsync(4000);
  await rejected;
  expect(h.nativeStop).toHaveBeenCalledOnce();
  expect(h.stop).not.toHaveBeenCalled();
  expect(h.owner).toBeNull();
  expect(old.dead).toBe(false);
  const next = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await waitForHostOffer();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'new-answer');
  await expect(next).resolves.toBe('new-answer');
  await vi.advanceTimersByTimeAsync(250);
  expect(old.dead).toBe(true);
  expect(h.owner.dead).toBe(false);
});

it('gives an active host peer a bounded stop grace period before destroying the capture window and flushes on quit', async () => {
  h.dispose.mockClear();
  const failedOffer = h.deps.offer(
    { lease: 'lease', display: { id: '1', width: 1920, height: 1080, scaleFactor: 1 } },
    'sdp',
  );
  h.lease = 'revoked';
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await expect(failedOffer).rejects.toThrow('DESKTOP_LEASE_EXPIRED');
  expect(h.dispose.mock.calls.at(-1)?.[0]).toBeUndefined();
  h.lease = 'lease';

  const pendingOffer = h.deps.offer(
    { lease: 'lease', display: { id: '1', width: 1920, height: 1080, scaleFactor: 1 } },
    'sdp',
    undefined,
    false,
    'attempt-turn-close',
  );
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const offerCommand = h.owner.send.mock.calls.find(
    ([, msg]: [unknown, DesktopHostCommand]) => msg.op === 'offer',
  )![1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), offerCommand.id, 'answer');
  await expect(pendingOffer).resolves.toBe('answer');

  h.dispose.mockClear();
  h.deps.stopVideo();
  const beforeDestroy = h.dispose.mock.calls.at(-1)?.[0] as
    | ((contents: unknown, destroy: () => void) => void)
    | undefined;
  expect(typeof beforeDestroy).toBe('function');

  const makeContents = (sendImpl?: () => void) => {
    const listeners = new Map<string, Set<() => void>>();
    return {
      destroyed: false,
      isDestroyed() {
        return this.destroyed;
      },
      send: vi.fn(sendImpl),
      once(name: string, fn: () => void) {
        let set = listeners.get(name);
        if (!set) listeners.set(name, (set = new Set()));
        set.add(fn);
      },
      removeListener(name: string, fn: () => void) {
        listeners.get(name)?.delete(fn);
      },
      emit(name: string) {
        for (const fn of Array.from(listeners.get(name) ?? [])) {
          listeners.get(name)?.delete(fn);
          fn();
        }
      },
    };
  };

  const liveContents = makeContents();
  const destroyTimed = vi.fn();
  beforeDestroy!(liveContents, destroyTimed);
  expect(liveContents.send).toHaveBeenCalledWith(
    DESKTOP_LOCAL.COMMAND,
    expect.objectContaining({ op: 'stop' }),
  );
  vi.advanceTimersByTime(249);
  expect(destroyTimed).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(destroyTimed).toHaveBeenCalledTimes(1);

  const earlyContents = makeContents();
  const destroyEarly = vi.fn();
  beforeDestroy!(earlyContents, destroyEarly);
  earlyContents.destroyed = true;
  earlyContents.emit('destroyed');
  expect(destroyEarly).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(500);
  expect(destroyEarly).toHaveBeenCalledTimes(1);

  const failingContents = makeContents(() => {
    throw new Error('ipc-closed');
  });
  const destroyFailed = vi.fn();
  beforeDestroy!(failingContents, destroyFailed);
  expect(destroyFailed).toHaveBeenCalledTimes(1);

  const quitContents = makeContents();
  const destroyQuit = vi.fn();
  beforeDestroy!(quitContents, destroyQuit);
  expect(destroyQuit).not.toHaveBeenCalled();
  h.quit.get('remote-desktop-stop')!.fn();
  expect(destroyQuit).toHaveBeenCalledTimes(1);
});

const connectHostPeer = async () => {
  const pending = offer();
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), h.owner.send.mock.calls[0][1].id, 'answer');
  await pending;
  return h.owner;
};

it('drops trailing input only from the retiring main frame for its own lease', async () => {
  h.gracefulClose = true;
  const old = await connectHostPeer();
  const retiring = event(old);
  const input = h.handlers.get(DESKTOP_LOCAL.INPUT);
  const events = [{ kind: 'move', x: 0.2, y: 0.5 }];
  h.deps.stopVideo();
  expect(input(retiring, 'lease', 1, events, true)).toBeUndefined();
  expect(input(retiring, 'lease', 2, [{ kind: 'release' }])).toBeUndefined();
  expect(() => input(retiring, 'other', 3, events)).toThrow('PERMISSION_DENIED');
  expect(() => input({ ...retiring, senderFrame: {} }, 'lease', 4, events)).toThrow('PERMISSION_DENIED');
  expect(() => input(event({ mainFrame: {} }), 'lease', 5, events)).toThrow('PERMISSION_DENIED');
  expect(h.input).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(250);
  expect(() => input(retiring, 'lease', 6, events)).toThrow('PERMISSION_DENIED');
  expect(h.input).not.toHaveBeenCalled();
});

it('lets the stopping capture process drain in-flight reads during the close grace while privileged calls and other senders stay denied', async () => {
  h.gracefulClose = true;
  const old = await connectHostPeer();
  const retiring = event(old);
  await expect(h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME)(retiring, 'lease')).resolves.toBe('frame');
  h.nativeFrame.mockClear();
  h.viewHeartbeat.mockClear();

  h.deps.stopVideo();
  expect(old.send).toHaveBeenLastCalledWith(
    DESKTOP_LOCAL.COMMAND,
    expect.objectContaining({ op: 'stop' }),
  );
  expect(old.dead).toBe(false);
  expect(h.owner).toBeNull();

  await expect(h.handlers.get(DESKTOP_LOCAL.NATIVE_FRAME)(retiring, 'lease', true)).resolves.toBeNull();
  await expect(h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO)(retiring, 'lease')).resolves.toEqual(new Uint8Array(0));
  expect(h.handlers.get(DESKTOP_LOCAL.VIEW_HEARTBEAT)(retiring, 'lease')).toBeUndefined();
  expect(h.nativeFrame).not.toHaveBeenCalled();
  expect(h.viewHeartbeat).not.toHaveBeenCalled();

  for (const key of [
    DESKTOP_LOCAL.REGISTER,
    DESKTOP_LOCAL.REPLY,
    DESKTOP_LOCAL.INPUT,
    DESKTOP_LOCAL.CAPTURE_STOP,
  ])
    expect(() => h.handlers.get(key)(retiring, 'lease', 1, [])).toThrow('PERMISSION_DENIED');
  await expect(
    h.handlers.get(DESKTOP_LOCAL.CHANNEL_REQUEST)(retiring, 'lease', { op: 'control', lease: 'lease' }),
  ).rejects.toThrow('PERMISSION_DENIED');
  expect(h.stop).not.toHaveBeenCalled();
  expect(h.input).not.toHaveBeenCalled();

  for (const caller of [event({ mainFrame: {} }), { sender: old, senderFrame: {} }]) {
    for (const key of [
      DESKTOP_LOCAL.NATIVE_FRAME,
      DESKTOP_LOCAL.NATIVE_AUDIO,
    ])
      await expect(h.handlers.get(key)(caller, 'lease', true)).rejects.toThrow('PERMISSION_DENIED');
    for (const key of [DESKTOP_LOCAL.VIEW_HEARTBEAT])
      expect(() => h.handlers.get(key)(caller, 'lease')).toThrow('PERMISSION_DENIED');
  }

  await vi.advanceTimersByTimeAsync(249);
  expect(old.dead).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(old.dead).toBe(true);
  for (const key of [
    DESKTOP_LOCAL.NATIVE_FRAME,
    DESKTOP_LOCAL.NATIVE_AUDIO,
  ])
    await expect(h.handlers.get(key)(retiring, 'lease', true)).rejects.toThrow('PERMISSION_DENIED');
  for (const key of [DESKTOP_LOCAL.VIEW_HEARTBEAT])
    expect(() => h.handlers.get(key)(retiring, 'lease')).toThrow('PERMISSION_DENIED');
  expect(h.nativeFrame).not.toHaveBeenCalled();
});

it.each([DESKTOP_LOCAL.NATIVE_FRAME, DESKTOP_LOCAL.NATIVE_AUDIO])(
  'answers a %s read whose own lease check ended the session with an empty result',
  async (key) => {
    h.gracefulClose = true;
    const owner = await connectHostPeer();
    h.nativeFrame.mockClear();
    h.leaseCheck = () => {
      h.leaseCheck = null;
      h.lease = 'expired';
      h.deps.stopVideo();
    };
    const result = await h.handlers.get(key)(event(owner), 'lease', true);
    expect(result).toEqual(key === DESKTOP_LOCAL.NATIVE_FRAME ? null : new Uint8Array(0));
    expect(h.nativeFrame).not.toHaveBeenCalled();
    expect(h.owner).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    expect(owner.dead).toBe(true);
    await expect(h.handlers.get(key)(event(owner), 'expired', true)).rejects.toThrow('PERMISSION_DENIED');
  },
);

it('answers a Linux audio read whose lock check outlived the stop with silence only while its process is still closing', async () => {
  h.gracefulClose = true;
  h.wayland = h.hyprland = h.linuxAudio = true;
  const result = h.deps.offer({ lease: 'lease', display: { id: 'wayland-portal' } }, 'sdp', {
    audio: true,
  });
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const owner = h.owner;
  const command = owner.send.mock.calls.at(-1)[1];
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, 'answer');
  await result;
  const gates: Array<(value: boolean) => void> = [];
  const gate = () =>
    new Promise<boolean>((done) => {
      gates.push(done);
    });
  h.unlocked.mockImplementationOnce(gate).mockImplementationOnce(gate);
  const drained = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO)(event(owner), 'lease');
  const late = h.handlers.get(DESKTOP_LOCAL.NATIVE_AUDIO)(event(owner), 'lease');
  expect(gates).toHaveLength(2);
  h.deps.stopVideo();
  h.audioStop.mockClear();
  gates[0](true);
  await expect(drained).resolves.toEqual(new Uint8Array(0));
  await vi.advanceTimersByTimeAsync(250);
  expect(owner.dead).toBe(true);
  gates[1](true);
  await expect(late).rejects.toThrow('PERMISSION_DENIED');
  expect(h.audioRead).not.toHaveBeenCalled();
  expect(h.audioStop).not.toHaveBeenCalled();
});

it('hands the active capture window only the named group and retires its peer before acknowledging', async () => {
  const iceServers = [0, 1, 2, 3].map((node) => ({
    urls: [`turns:node${node}.example.test:5349?transport=tcp`],
    username: 'temporary', credential: 'test-only',
  }));
  vi.mocked(deviceLinkApiFetch).mockResolvedValueOnce({
    iceServers, expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    iceServerGroups: [{ region: 'east', indexes: [0, 1] }, { region: 'west', indexes: [2, 3] }],
  });
  const pending = h.deps.offer({ lease: h.lease, display: { id: '1' } }, 'sdp', undefined, false, 'attempt', {
    peerDeviceId: 'phone+/=', region: 'west',
  });
  const owner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const offer = owner.send.mock.lastCall[1];
  expect(offer.iceServers).toEqual(iceServers.slice(2));
  expect(deviceLinkApiFetch).toHaveBeenLastCalledWith('/api/device-link/ice-servers?peerDeviceId=phone%2B%2F%3D', expect.objectContaining({ cache: 'no-store' }));
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), offer.id, 'answer');
  await pending;
  const retire = { op: 'ice', lease: h.lease, attemptId: 'attempt', retire: true, after: 0, candidates: [] };
  await expect(h.deps.ice({ ...retire, attemptId: 'old' })).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  const acknowledgement = { attemptId: 'attempt', candidates: [], next: 0, complete: true };
  const wrongAck = h.deps.ice(retire);
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), owner.send.mock.lastCall[1].id, { ...acknowledgement, attemptId: 'old' });
  await expect(wrongAck).rejects.toThrow('DESKTOP_VIDEO_STOPPED');
  expect(owner.dead).toBe(false);
  const closing = h.deps.ice(retire);
  const command = owner.send.mock.lastCall[1];
  expect(command).toMatchObject(retire);
  expect(owner.dead).toBe(false);
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), command.id, acknowledgement);
  await expect(closing).resolves.toEqual(acknowledgement);
  expect(owner.dead).toBe(true);
});

it('forwards iceTransportPolicy to capture host and skips ICE API on explicit direct route', async () => {
  const iceServers = [0, 1].map((node) => ({
    urls: [`turns:node${node}.example.test:5349?transport=tcp`],
    username: 'temporary',
    credential: 'test-only',
  }));
  vi.mocked(deviceLinkApiFetch).mockResolvedValueOnce({
    iceServers,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    iceServerGroups: [
      { region: 'sg-accel', indexes: [0], iceTransportPolicy: 'relay' },
      { region: 'hk-backup', indexes: [1] },
    ],
  });
  const relayPending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    undefined,
    false,
    'attempt-relay',
    { peerDeviceId: 'phone', region: 'sg-accel' },
  );
  const owner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const relayCommand = owner.send.mock.lastCall[1];
  expect(relayCommand.iceServers).toEqual([iceServers[0]]);
  expect(relayCommand.iceTransportPolicy).toBe('relay');
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), relayCommand.id, 'answer');
  await relayPending;

  vi.mocked(deviceLinkApiFetch).mockClear();
  const directPending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    undefined,
    false,
    'attempt-direct',
    { peerDeviceId: 'phone', route: 'direct' },
  );
  const directOwner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const directCommand = directOwner.send.mock.lastCall[1];
  expect(deviceLinkApiFetch).not.toHaveBeenCalled();
  expect(directCommand.iceTransportPolicy).toBeUndefined();
  expect(directCommand.iceServers.every((server: { credential?: string }) => !server.credential)).toBe(true);
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), directCommand.id, 'answer');
  await directPending;

  vi.mocked(deviceLinkApiFetch).mockResolvedValueOnce({
    iceServers,
    expiresAt: new Date(Date.now() + 3600_000).toISOString(),
    iceServerGroups: [
      { region: 'sg-accel', indexes: [0], iceTransportPolicy: 'relay' },
      { region: 'hk-backup', indexes: [1] },
    ],
  });
  const relaxedPending = h.deps.offer(
    { lease: h.lease, display: { id: '1' } },
    'sdp',
    undefined,
    false,
    'attempt-relaxed',
    { peerDeviceId: 'phone', region: 'sg-accel', route: 'all' },
  );
  const relaxedOwner = h.owner;
  h.handlers.get(DESKTOP_LOCAL.REGISTER)(event());
  await flush();
  const relaxedCommand = relaxedOwner.send.mock.lastCall[1];
  expect(relaxedCommand.iceTransportPolicy).toBeUndefined();
  expect(relaxedCommand.iceServers).toEqual([iceServers[0], ...directCommand.iceServers]);
  h.handlers.get(DESKTOP_LOCAL.REPLY)(event(), relaxedCommand.id, 'answer');
  await relaxedPending;
});

it.each([true, false])(
  'advertises Windows displayModes (%s) and settles temporary Windows resolution via waitForWindowsDisplay',
  async (available) => {
    const platform = process.platform;
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const { setDesktopDisplayMode, waitForWindowsDisplay, windowsDisplayModesAvailable } =
      await import('../inputHost');
    vi.mocked(windowsDisplayModesAvailable).mockResolvedValueOnce(available);
    vi.mocked(setDesktopDisplayMode).mockResolvedValue(undefined);
    vi.mocked(waitForWindowsDisplay).mockClear();
    try {
      const settings = await import('../../device-link/settings-store');
      vi.spyOn(settings, 'readDeviceLinkSettings').mockReturnValue({
        remoteDesktopEnabled: true,
        remoteControlEnabled: true,
      } as ReturnType<typeof settings.readDeviceLinkSettings>);
      expect((await h.deps.capabilities()).displayModes).toBe(available);

      const guard = vi.fn();
      const expected = { width: 1920, height: 1080 };
      await h.deps.resolution('1', '192001080', guard, expected);
      expect(waitForWindowsDisplay).toHaveBeenCalledWith('1', expected, guard, {
        requirePresent: true,
      });

      await h.deps.restoreResolution('1', '384002160', guard, { width: 3840, height: 2160 });
      expect(waitForWindowsDisplay).toHaveBeenLastCalledWith('1', { width: 3840, height: 2160 }, guard);
    } finally {
      Object.defineProperty(process, 'platform', { value: platform });
    }
  },
);

it('matches Windows display-metrics-changed against physical dimensions with DPI rounding tolerance', () => {
  const platform = process.platform;
  Object.defineProperty(process, 'platform', { value: 'win32' });
  h.stop.mockClear();
  h.geometryMatches.mockClear();
  try {
    const onMetrics = h.screenHandlers.get('display-metrics-changed');
    const scaledDisplay = {
      id: 1,
      scaleFactor: 1.5,
      size: { width: 1707, height: 960 },
      bounds: { x: 0, y: 0, width: 1707, height: 960 },
    };

    h.geometryMatches.mockReturnValueOnce(true);
    onMetrics({}, scaledDisplay, ['bounds', 'workArea', 'scaleFactor']);
    expect(h.geometryMatches).toHaveBeenLastCalledWith('1', 2561, 1440, 2);
    expect(h.stop).not.toHaveBeenCalled();

    h.geometryMatches.mockReturnValueOnce(false);
    onMetrics({}, scaledDisplay, ['bounds']);
    expect(h.stop).toHaveBeenCalledTimes(1);

    h.stop.mockClear();
    onMetrics({}, scaledDisplay, ['rotation']);
    expect(h.stop).toHaveBeenCalledTimes(1);
  } finally {
    Object.defineProperty(process, 'platform', { value: platform });
  }
});
