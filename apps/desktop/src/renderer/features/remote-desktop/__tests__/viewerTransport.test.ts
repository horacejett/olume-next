import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RemoteDesktopViewerApi } from '../../../../shared/remoteDesktopViewer';
import { DesktopViewerController, type ViewerSnapshot } from '../viewerController';

const runtime = vi.hoisted(() => ({
  lowLatencyVideo: undefined as unknown,
  receive: vi.fn(),
  post: null as ((message: Record<string, unknown>) => void) | null,
}));
vi.mock('@cindy/maker-shared/remote-desktop-viewer', () => ({
  mountRemoteDesktopViewer: (_root: HTMLElement, post: typeof runtime.post, config: { lowLatencyVideo?: unknown }) => {
    runtime.lowLatencyVideo = config.lowLatencyVideo;
    runtime.post = post;
    return { receive: runtime.receive, dispose: vi.fn() };
  },
}));

let api: RemoteDesktopViewerApi;
let controller: DesktopViewerController;
let snapshot: ViewerSnapshot;
beforeEach(async () => {
  vi.useFakeTimers();
  api = {
    state: async () => ({
      generation: 1,
      active: true,
      target: { deviceId: 'host', name: 'Computer' },
    }),
    onActive: () => () => {},
    onLocale: () => () => {},
    onCloseRequested: () => () => {},
    ice: async () => ({ kind: 'stun' as const }),
    clipboard: async () => {},
    close: async () => {},
    fullscreen: async () => {},
    resize: async () => {},
    rendererReady: async () => {},
    presentationReady: async () => {},
    inputFocus: async () => {},
    request: async (_generation, request) => {
      if (request.op === 'capabilities')
        return {
          version: 1,
          enabled: true,
          canControl: true,
          displays: [{ id: 'one', width: 1280, height: 720 }],
        };
      if (request.op === 'start')
        return {
          lease: 'lease',
          controlling: false,
          display: { id: 'one', width: 1280, height: 720 },
        };
      if (request.op === 'control' || request.op === 'heartbeat') return { controlling: true };
      return {};
    },
  } satisfies RemoteDesktopViewerApi;
  await mount();
});
async function mount() {
  controller = new DesktopViewerController(api, {} as HTMLElement, (state) => {
    snapshot = state;
  });
  await vi.advanceTimersByTimeAsync(0);
}
afterEach(() => {
  controller.dispose();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const receive = (message: Record<string, unknown>) =>
  runtime.post?.({ epoch: 'lease', ...message });

it('identifies the first screenshot before video negotiation settles', () => {
  receive({ type: 'framePresented' });
  expect(snapshot).toMatchObject({ ready: true, transport: 'screenshots', latency: null });
});

it('clears old route and RTT during fallback and waits for the recovered video route', () => {
  receive({ type: 'streaming' });
  receive({ type: 'network', transport: 'direct', latencyMs: 23 });
  expect(snapshot).toMatchObject({ transport: 'direct', latency: 23 });
  receive({ type: 'framePresented' }); // A late JPEG must not replace presented video.
  expect(snapshot.transport).toBe('direct');
  receive({ type: 'fallback' });
  expect(snapshot).toMatchObject({ transport: 'screenshots', latency: null });
  receive({ type: 'network', transport: 'direct', latencyMs: 24 });
  expect(snapshot).toMatchObject({ transport: 'screenshots', latency: null });
  receive({ type: 'streaming' });
  expect(snapshot).toMatchObject({ transport: 'video', latency: null });
  receive({ type: 'network', transport: 'relay', latencyMs: 96 });
  expect(snapshot).toMatchObject({ transport: 'relay', latency: 96 });
});

it('does not present unrecognized routes or invalid latency as confirmed measurements', () => {
  receive({ type: 'streaming' });
  receive({ type: 'network', transport: 'unknown', latencyMs: 10 });
  expect(snapshot).toMatchObject({ transport: 'video', latency: null });
  receive({ type: 'network', transport: 'direct', latencyMs: Number.NaN });
  expect(snapshot).toMatchObject({ transport: 'direct', latency: null });
});

it.each([
  ['darwin', 'after-idle'],
  ['win32', true],
  ['linux', false],
] as const)('selects the canvas policy for the local %s viewer', async (platform, policy) => {
  controller.dispose();
  vi.stubGlobal('window', { electronAPI: { platform } });
  await mount();
  expect(runtime.lowLatencyVideo).toBe(policy);
});

it('clears reception statistics for JPEG and rejects a retired attempt on the recovered lease', () => {
  receive({ type: 'iceConfig', attemptId: 'first' });
  receive({ type: 'streaming', attemptId: 'first' });
  receive({ type: 'network', attemptId: 'first', transport: 'direct', latencyMs: 23, decodedFps: 1.4 });
  expect(snapshot).toMatchObject({ transport: 'direct', latency: 23, videoQuality: { decodedFps: 1.4 } });
  receive({ type: 'framePresented' });
  expect(snapshot.transport).toBe('direct');
  receive({ type: 'fallback', attemptId: 'first' });
  expect(snapshot).toMatchObject({ transport: 'screenshots', latency: null, videoQuality: null });
  receive({ type: 'network', attemptId: 'first', transport: 'direct', latencyMs: 24, decodedFps: 60 });
  expect(snapshot).toMatchObject({ transport: 'screenshots', latency: null, videoQuality: null });
  receive({ type: 'iceConfig', attemptId: 'second' });
  receive({ type: 'streaming', attemptId: 'second' });
  receive({ type: 'network', attemptId: 'first', transport: 'direct', latencyMs: 24, decodedFps: 60 });
  expect(snapshot).toMatchObject({ transport: 'video', latency: null, videoQuality: null });
  receive({ type: 'network', attemptId: 'second', transport: 'relay', latencyMs: 96 });
  expect(snapshot).toMatchObject({ transport: 'relay', latency: 96, videoQuality: null });
});

it('keeps recovered video when the obsolete screenshot times out', async () => {
  const original = api.request;
  let rejectFrame!: (cause: unknown) => void;
  const request = vi.spyOn(api, 'request').mockImplementation((generation, message) =>
    message.op === 'frame'
      ? new Promise((_resolve, reject) => { rejectFrame = reject; })
      : original(generation, message),
  );
  await vi.advanceTimersByTimeAsync(350);
  receive({ type: 'streaming' });
  rejectFrame(new Error('[PRECONDITION_FAILED] INVOKE_TIMEOUT'));
  await vi.advanceTimersByTimeAsync(0);
  expect(snapshot).toMatchObject({ ready: true, transport: 'video' });
  expect(request.mock.calls.filter(([, message]) => message.op === 'stop')).toEqual([]);
});

it('clears a stopped lease immediately and ignores a pending screenshot and later media events', async () => {
  receive({ type: 'framePresented' });
  let finish!: (value: unknown) => void;
  const frame = new Promise((resolve) => { finish = resolve; });
  const original = api.request;
  vi.spyOn(api, 'request').mockImplementation((generation, request, attempt) => {
    if (request.op === 'frame') return frame;
    if (request.op === 'heartbeat') return Promise.reject(new Error('DESKTOP_STOPPED'));
    return original(generation, request, attempt);
  });
  runtime.receive.mockClear();
  await vi.advanceTimersByTimeAsync(3000);
  expect(runtime.receive).toHaveBeenCalledWith({ type: 'stop', preserveFrame: false });
  expect(snapshot).toMatchObject({ status: 'stopped', error: 'disconnected', controlling: false });
  finish({ jpeg: 'bGF0ZQ==' });
  receive({ type: 'streaming' });
  receive({ type: 'framePresented' });
  await vi.advanceTimersByTimeAsync(6000);
  expect(runtime.receive).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'frame' }));
  expect(snapshot).toMatchObject({ ready: false, controlling: false, status: 'stopped' });
});
