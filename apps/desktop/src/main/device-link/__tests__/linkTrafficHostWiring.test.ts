import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import { afterEach, expect, it, vi } from 'vitest';
import { AGENT_NET_RTC_LOCAL, DIRECT_LINK_LOCAL } from '../../../shared/directLink';
import { FILE_PEER_LOCAL } from '../../../shared/filePeer';
import { setHostClientMode } from '../../host-client-mode';
import {
  createDesktopHostTrafficBridge,
  captureTransportHostChannel,
  type CaptureTrafficWindowInput,
  type DeviceTrafficHostChannel,
} from '../../host-window-adapters/deviceTrafficHostBridgeCore';
import type { CaptureReportFrame } from '../../host-window-adapters/m10CaptureReports';
import { DesktopCaptureWindow } from '../../remote-desktop/captureWindow';
import {
  captureReporterKey,
  createTrafficHourStore,
  type CaptureReporter,
} from '../linkTrafficHourStoreCore';
import {
  configureHostRtcTrafficBridge,
  flushLinkTraffic,
  registerRtcTraffic,
} from '../linkTraffic.desktop';

type FinalReply = (message: { data: { sent?: number; received?: number; agentNet?: { sent?: number; received?: number } } }) => void;

const harness = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  portListeners: new Map<object, FinalReply>(),
  warns: [] as string[],
  desktopDir: '',
  owner: 'owner-traffic-1',
  generation: 1,
  boundaryPending: false,
}));

vi.mock('electron', () => ({
  BrowserWindow: class {},
  session: {},
  ipcMain: {
    handle(channel: string, fn: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown) {
      harness.handlers.set(channel, fn);
    },
    removeHandler(channel: string) {
      harness.handlers.delete(channel);
    },
    on() {},
    removeAllListeners() {},
  },
  MessageChannelMain: class {
    port1 = {
      once: (_event: string, listener: FinalReply) => {
        harness.portListeners.set(this.port2, listener);
      },
      start() {},
      close() {},
    };
    port2 = { close() {} };
  },
}));

vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => `${harness.owner}:${harness.generation}`,
  getActiveAppSession: () => ({ dataOwnerId: harness.owner, generation: harness.generation }),
  ownerScopedUserDataPath: (...parts: string[]) => path.join(harness.desktopDir, harness.owner, ...parts),
  isAppSessionBoundaryPending: () => harness.boundaryPending,
}));

vi.mock('../../logger', () => ({
  createLogger: () => ({
    info() {},
    debug() {},
    warn(message: string) {
      harness.warns.push(message);
    },
    error() {},
  }),
}));

afterEach(async () => {
  configureHostRtcTrafficBridge(null);
  setHostClientMode(false);
  harness.handlers.clear();
  harness.portListeners.clear();
  harness.warns.length = 0;
  harness.owner = 'owner-traffic-1';
  harness.generation = 1;
  harness.boundaryPending = false;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  if (harness.desktopDir) {
    await fs.rm(harness.desktopDir, { recursive: true, force: true });
    harness.desktopDir = '';
  }
});

function createFakeCapture(mode: 'direct' | 'files') {
  vi.stubGlobal('DESKTOP_CAPTURE_VITE_DEV_SERVER_URL', 'https://capture.fixture.invalid/');
  let destroyed = false;
  const mainFrame = {
    parent: null,
    detached: false,
    url: `https://capture.fixture.invalid/index.html?mode=${mode}`,
    isDestroyed: () => destroyed,
  };
  let lastPort: object | undefined;
  const sender = Object.assign(new EventEmitter(), {
    mainFrame,
    isDestroyed: () => destroyed,
    postMessage(_channel: string, _message: unknown, ports: object[]) {
      lastPort = ports[0];
    },
  });
  const capture = new DesktopCaptureWindow(() => {}, mode);
  Object.assign(capture, {
    window: {
      webContents: sender,
      isDestroyed: () => destroyed,
      destroy() {
        destroyed = true;
        sender.emit('destroyed');
      },
    },
  });
  const event = { sender, senderFrame: mainFrame } as unknown as IpcMainInvokeEvent;
  return {
    capture,
    sender: sender as unknown as WebContents,
    event,
    isDestroyed: () => destroyed,
    replyFinal(data: { sent?: number; received?: number; agentNet?: { sent?: number; received?: number } }) {
      const listener = lastPort ? harness.portListeners.get(lastPort) : undefined;
      expect(listener).toBeTypeOf('function');
      listener!({ data });
    },
  };
}


// v0.1.198 的窗口注册、关闭、重试和账户切换场景。当前桌面没有独立 Host 的
// IPC 代理，在依赖注入边界模拟文档存活和回执，仍经真实窗口、桥及小时存储结算。
function attachHost(hostDir: string) {
  setHostClientMode(true);
  const now = Math.floor(Date.now() / 15_000) * 15_000 - 30_000;
  const tick = Math.floor(now / 15_000);
  const hostStore = createTrafficHourStore(path.join(hostDir, harness.owner, 'device-link', 'traffic-v1'), { warn() {} });
  const receivedFrames: Array<{ channel: DeviceTrafficHostChannel; documentId: string; frame: CaptureReportFrame }> = [];
  const docs = new Map<string, {
    input: CaptureTrafficWindowInput;
    owner: { dataOwnerId: string; ownerGeneration: number };
    abort: AbortController;
  }>();
  const control = {
    hostHeld: false,
    dropFileFinalReplies: 0,
    markRetiringCount: 0,
    directFinalAttempts: 0,
    fileFinalAttempts: 0,
    pauseNextDirectFinal: null as PromiseWithResolvers<void> | null,
    directFinalReached: Promise.withResolvers<void>(),
    revoked: [] as string[],
  };
  const readOwner = () => ({ dataOwnerId: harness.owner, ownerGeneration: harness.generation });
  configureHostRtcTrafficBridge(createDesktopHostTrafficBridge({
    readOwner,
    registerCaptureWindow(event, input) {
      input.check();
      const abort = new AbortController();
      const id = 'capture-' + docs.size;
      docs.set(id, { input, owner: readOwner(), abort });
      event.sender.once('destroyed', () => abort.abort());
      event.sender.once('render-process-gone', () => abort.abort());
      return { id, signal: abort.signal };
    },
    async markCaptureRetiring(document) {
      if (!docs.get(document.id)?.input.isRetiring()) throw new Error('Capture did not retire');
      control.markRetiringCount++;
    },
    async awaitCaptureDocumentRetired(id) {
      if (!docs.get(id)?.abort.signal.aborted) throw new Error('Capture still active');
      control.revoked.push(id);
    },
    async invoke(channel, frame, document) {
      const doc = docs.get(document.id);
      if (!doc) throw new Error('Missing document');
      doc.input.check();
      const spec = doc.input.streams.find(item => captureTransportHostChannel(item.transport) === channel);
      if (!spec) throw new Error('Wrong capture transport');
      const identity: CaptureReporter = {
        owner: doc.owner.dataOwnerId,
        ownerGeneration: doc.owner.ownerGeneration,
        ...spec,
      };
      if (captureReporterKey(identity) !== frame.source) throw new Error('Source mismatch');
      if (frame.final && !doc.input.isRetiring()) throw new Error('Not retiring');
      receivedFrames.push({ channel, documentId: document.id, frame });
      if (channel === 'direct-link:host:traffic' && frame.final === true) {
        control.directFinalAttempts++;
        if (control.pauseNextDirectFinal) {
          const gate = control.pauseNextDirectFinal;
          control.pauseNextDirectFinal = null;
          control.directFinalReached.resolve();
          await gate.promise;
        }
      }
      if (channel === 'file-peer:host:traffic' && frame.final === true) control.fileFinalAttempts++;
      if (control.hostHeld) throw new Error('PRECONDITION_FAILED');
      if ('sequence' in frame) {
        await hostStore.settle(identity, frame, () => {
          if (harness.owner !== identity.owner || harness.generation !== identity.ownerGeneration) {
            throw new Error('OWNER_CHANGED');
          }
        });
      }
      if (control.dropFileFinalReplies > 0 && channel === 'file-peer:host:traffic' && frame.final === true) {
        control.dropFileFinalReplies--;
        throw new Error('lost HTTP reply');
      }
    },
    now: () => now,
  }));
  return { control, tick, hostStore, receivedFrames };
}

it('routes all 3 traffic channels through bound capture documents, keeps retiring window alive on hold failure without swallowing errors, blocks takeover, and recovers idempotently', async () => {
  harness.desktopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-traffic-attached-'));
  const hostDir = await fs.mkdtemp(path.join(os.tmpdir(), 'host-traffic-attached-'));
  try {
    const { control, tick, hostStore, receivedFrames } = attachHost(hostDir);
    const direct = createFakeCapture('direct');
    const files = createFakeCapture('files');
    const finishDirect = registerRtcTraffic(direct.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    const finishFiles = registerRtcTraffic(files.capture, FILE_PEER_LOCAL);

    expect(harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(direct.event)).toBeUndefined();
    expect(harness.handlers.get(FILE_PEER_LOCAL.REGISTER)!(files.event)).toBeUndefined();

    const ordinaryAppEvent = {
      sender: Object.assign(new EventEmitter(), { mainFrame: { parent: null, url: 'app://main/index.html' }, isDestroyed: () => false }),
      senderFrame: { parent: null, url: 'app://main/index.html' },
    } as unknown as IpcMainInvokeEvent;
    expect(() => harness.handlers.get(DIRECT_LINK_LOCAL.TRAFFIC)!(ordinaryAppEvent, 10, 20)).toThrow(/PERMISSION_DENIED/);
    expect(() => harness.handlers.get(AGENT_NET_RTC_LOCAL.TRAFFIC)!(ordinaryAppEvent, 10, 20)).toThrow(/PERMISSION_DENIED/);
    expect(() => harness.handlers.get(FILE_PEER_LOCAL.TRAFFIC)!(ordinaryAppEvent, 10, 20)).toThrow(/PERMISSION_DENIED/);

    expect(await harness.handlers.get(DIRECT_LINK_LOCAL.TRAFFIC)!(direct.event, 40, 50)).toBeUndefined();
    expect(await harness.handlers.get(AGENT_NET_RTC_LOCAL.TRAFFIC)!(direct.event, 12, 18)).toBeUndefined();
    expect(await harness.handlers.get(FILE_PEER_LOCAL.TRAFFIC)!(files.event, 7, 9)).toBeUndefined();

    control.hostHeld = true;
    direct.capture.dispose(finishDirect);
    direct.replyFinal({ sent: 55, received: 75, agentNet: { sent: 20, received: 30 } });
    await expect(flushLinkTraffic()).rejects.toThrow(/PRECONDITION_FAILED/);
    expect(direct.isDestroyed()).toBe(false);

    const directReplacement = createFakeCapture('direct');
    const finishDirectReplacement = registerRtcTraffic(directReplacement.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    await expect(Promise.resolve().then(() => harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directReplacement.event)))
      .rejects.toThrow(/PRECONDITION_FAILED/);

    control.hostHeld = false;
    await flushLinkTraffic();
    expect(direct.isDestroyed()).toBe(true);

    expect(harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directReplacement.event)).toBeUndefined();
    directReplacement.capture.dispose(finishDirectReplacement);
    directReplacement.replyFinal({ sent: 0, received: 0, agentNet: { sent: 0, received: 0 } });
    await flushLinkTraffic();
    expect(directReplacement.isDestroyed()).toBe(true);

    control.dropFileFinalReplies = 3;
    files.capture.dispose(finishFiles);
    files.replyFinal({ sent: 11, received: 13 });
    await expect(flushLinkTraffic()).rejects.toThrow(/RESULT_UNKNOWN|lost HTTP reply/);
    expect(files.isDestroyed()).toBe(false);

    const filesReplacement = createFakeCapture('files');
    registerRtcTraffic(filesReplacement.capture, FILE_PEER_LOCAL);
    await expect(Promise.resolve().then(() => harness.handlers.get(FILE_PEER_LOCAL.REGISTER)!(filesReplacement.event)))
      .rejects.toThrow(/RESULT_UNKNOWN|lost HTTP reply/);

    await flushLinkTraffic();
    expect(files.isDestroyed()).toBe(true);
    expect(control.markRetiringCount).toBeGreaterThanOrEqual(4);

    expect(await hostStore.read()).toEqual([[tick, 66, 88, 20, 30]]);
    await expect(fs.access(path.join(harness.desktopDir, harness.owner, 'device-link', 'traffic-v1'))).rejects.toMatchObject({ code: 'ENOENT' });

    const finalFrames = receivedFrames.filter(item => item.frame.final === true);
    expect(new Set(finalFrames.map(item => item.channel))).toEqual(new Set([
      'agent-net-rtc:host:traffic',
      'direct-link:host:traffic',
      'file-peer:host:traffic',
    ]));
  } finally {
    await fs.rm(hostDir, { recursive: true, force: true });
  }
});

it('recovers transport readiness during normal operation after transient hold or lost final reply without quit flush, keeps independent transports isolated, and rechecks sender/owner after async drain', async () => {
  harness.desktopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-traffic-normal-retry-'));
  const hostDir = await fs.mkdtemp(path.join(os.tmpdir(), 'host-traffic-normal-retry-'));
  try {
    const { control, tick, hostStore } = attachHost(hostDir);
    const attachReadyProbe = (capture: DesktopCaptureWindow) => {
      let resolved = false;
      Object.assign(capture, {
        ready: {
          resolve() { resolved = true; },
          reject() {},
          timer: undefined as unknown as ReturnType<typeof setTimeout>,
        },
      });
      return {
        isReady: () => resolved,
        clear: () => {},
      };
    };

    const direct = createFakeCapture('direct');
    const files = createFakeCapture('files');
    const finishDirect = registerRtcTraffic(direct.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    const finishFiles = registerRtcTraffic(files.capture, FILE_PEER_LOCAL);
    await harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(direct.event);
    await harness.handlers.get(FILE_PEER_LOCAL.REGISTER)!(files.event);
    await harness.handlers.get(DIRECT_LINK_LOCAL.TRAFFIC)!(direct.event, 40, 50);
    await harness.handlers.get(AGENT_NET_RTC_LOCAL.TRAFFIC)!(direct.event, 12, 18);
    await harness.handlers.get(FILE_PEER_LOCAL.TRAFFIC)!(files.event, 7, 9);

    control.hostHeld = true;
    const warnsBeforeDirectHold = harness.warns.length;
    direct.capture.dispose(finishDirect);
    direct.replyFinal({ sent: 55, received: 75, agentNet: { sent: 20, received: 30 } });
    await vi.waitFor(() => {
      expect(control.directFinalAttempts).toBeGreaterThanOrEqual(1);
      expect(harness.warns.length).toBeGreaterThan(warnsBeforeDirectHold);
    });
    expect(direct.isDestroyed()).toBe(false);

    const directBlocked = createFakeCapture('direct');
    const blockedProbe = attachReadyProbe(directBlocked.capture);
    registerRtcTraffic(directBlocked.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    await expect(Promise.resolve().then(() => harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directBlocked.event)))
      .rejects.toThrow(/PRECONDITION_FAILED/);
    expect(blockedProbe.isReady()).toBe(false);
    expect(direct.isDestroyed()).toBe(false);
    blockedProbe.clear();

    control.hostHeld = false;
    control.dropFileFinalReplies = 1;
    const warnsBeforeFileDrop = harness.warns.length;
    files.capture.dispose(finishFiles);
    files.replyFinal({ sent: 11, received: 13 });
    await vi.waitFor(() => {
      expect(control.fileFinalAttempts).toBeGreaterThanOrEqual(1);
      expect(harness.warns.length).toBeGreaterThan(warnsBeforeFileDrop);
    });
    expect(files.isDestroyed()).toBe(false);

    const directRetry = createFakeCapture('direct');
    const directProbe = attachReadyProbe(directRetry.capture);
    const finishDirectRetry = registerRtcTraffic(directRetry.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    await harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directRetry.event);
    expect(directProbe.isReady()).toBe(true);
    expect(direct.isDestroyed()).toBe(true);
    expect(files.isDestroyed()).toBe(false);
    directProbe.clear();

    const filesRetry = createFakeCapture('files');
    const filesProbe = attachReadyProbe(filesRetry.capture);
    const finishFilesRetry = registerRtcTraffic(filesRetry.capture, FILE_PEER_LOCAL);
    await harness.handlers.get(FILE_PEER_LOCAL.REGISTER)!(filesRetry.event);
    expect(filesProbe.isReady()).toBe(true);
    expect(files.isDestroyed()).toBe(true);
    filesProbe.clear();

    expect(await hostStore.read()).toEqual([[tick, 66, 88, 20, 30]]);

    control.hostHeld = true;
    const warnsBeforeRetryHold = harness.warns.length;
    directRetry.capture.dispose(finishDirectRetry);
    directRetry.replyFinal({ sent: 0, received: 0, agentNet: { sent: 0, received: 0 } });
    await vi.waitFor(() => { expect(harness.warns.length).toBeGreaterThan(warnsBeforeRetryHold); });
    expect(directRetry.isDestroyed()).toBe(false);
    control.hostHeld = false;

    const diesGate = Promise.withResolvers<void>();
    control.pauseNextDirectFinal = diesGate;
    control.directFinalReached = Promise.withResolvers<void>();
    const directDiesDuringDrain = createFakeCapture('direct');
    const diesProbe = attachReadyProbe(directDiesDuringDrain.capture);
    registerRtcTraffic(directDiesDuringDrain.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    const attemptsBefore = control.directFinalAttempts;
    const regA = Promise.resolve().then(() => harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directDiesDuringDrain.event));
    const regB = Promise.resolve().then(() => harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directDiesDuringDrain.event));
    await control.directFinalReached.promise;
    expect(control.directFinalAttempts).toBe(attemptsBefore + 1);
    directDiesDuringDrain.capture.dispose();
    diesGate.resolve();
    await expect(regA).rejects.toThrow(/PERMISSION_DENIED/);
    await expect(regB).rejects.toThrow(/PERMISSION_DENIED/);
    expect(diesProbe.isReady()).toBe(false);
    expect(directRetry.isDestroyed()).toBe(true);
    diesProbe.clear();

    const directRetireCrash = createFakeCapture('direct');
    const retireCrashProbe = attachReadyProbe(directRetireCrash.capture);
    const finishRetireCrash = registerRtcTraffic(directRetireCrash.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    await harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directRetireCrash.event);
    expect(retireCrashProbe.isReady()).toBe(true);
    retireCrashProbe.clear();
    await harness.handlers.get(DIRECT_LINK_LOCAL.TRAFFIC)!(directRetireCrash.event, 4, 6);
    control.hostHeld = true;
    const warnsBeforeCrashHold = harness.warns.length;
    directRetireCrash.capture.dispose(finishRetireCrash);
    directRetireCrash.replyFinal({ sent: 6, received: 8, agentNet: { sent: 0, received: 0 } });
    await vi.waitFor(() => { expect(harness.warns.length).toBeGreaterThan(warnsBeforeCrashHold); });
    expect(directRetireCrash.isDestroyed()).toBe(false);
    directRetireCrash.event.sender.emit('render-process-gone');
    directRetireCrash.event.sender.emit('destroyed');
    control.hostHeld = false;

    const directAfterRetireCrash = createFakeCapture('direct');
    const afterCrashProbe = attachReadyProbe(directAfterRetireCrash.capture);
    const finishAfterRetireCrash = registerRtcTraffic(directAfterRetireCrash.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    await harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directAfterRetireCrash.event);
    expect(afterCrashProbe.isReady()).toBe(true);
    expect(control.revoked).toHaveLength(1);
    afterCrashProbe.clear();

    directAfterRetireCrash.capture.dispose(finishAfterRetireCrash);
    const directOwnerChanges = createFakeCapture('direct');
    const ownerChangeProbe = attachReadyProbe(directOwnerChanges.capture);
    registerRtcTraffic(directOwnerChanges.capture, {
      ...DIRECT_LINK_LOCAL,
      AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
    });
    const ownerDrainPromise = harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directOwnerChanges.event) as Promise<void>;
    harness.generation += 1;
    directAfterRetireCrash.replyFinal({ sent: 0, received: 0, agentNet: { sent: 0, received: 0 } });
    await expect(ownerDrainPromise).rejects.toThrow(/OWNER_CHANGED/);
    expect(ownerChangeProbe.isReady()).toBe(false);
    expect(directAfterRetireCrash.isDestroyed()).toBe(true);
    ownerChangeProbe.clear();

    filesRetry.capture.dispose(finishFilesRetry);
    filesRetry.replyFinal({ sent: 0, received: 0 });
    await flushLinkTraffic();
  } finally {
    await fs.rm(hostDir, { recursive: true, force: true });
  }
});

it('fails closed in attached mode without a configured bridge and preserves standalone disk recording when detached', async () => {
  harness.desktopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'desktop-traffic-standalone-'));
  setHostClientMode(true);
  configureHostRtcTrafficBridge(null);
  const directAttached = createFakeCapture('direct');
  registerRtcTraffic(directAttached.capture, {
    ...DIRECT_LINK_LOCAL,
    AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
  });
  expect(() => harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directAttached.event)).toThrow(/PRECONDITION_FAILED/);
  await expect(fs.access(path.join(harness.desktopDir, harness.owner, 'device-link', 'traffic-v1'))).rejects.toMatchObject({ code: 'ENOENT' });

  setHostClientMode(false);
  harness.handlers.clear();
  const directStandalone = createFakeCapture('direct');
  const finishStandalone = registerRtcTraffic(directStandalone.capture, {
    ...DIRECT_LINK_LOCAL,
    AGENT_NET_TRAFFIC: AGENT_NET_RTC_LOCAL.TRAFFIC,
  });
  harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(directStandalone.event);
  harness.handlers.get(DIRECT_LINK_LOCAL.TRAFFIC)!(directStandalone.event, 30, 40);
  harness.handlers.get(AGENT_NET_RTC_LOCAL.TRAFFIC)!(directStandalone.event, 5, 6);
  directStandalone.capture.dispose(finishStandalone);
  directStandalone.replyFinal({ sent: 35, received: 45, agentNet: { sent: 8, received: 9 } });
  await flushLinkTraffic();
  const desktopStore = createTrafficHourStore(path.join(harness.desktopDir, harness.owner, 'device-link', 'traffic-v1'), { warn() {} });
  const rows = await desktopStore.read();
  expect(rows).toHaveLength(1);
  expect(rows[0]!.slice(1)).toEqual([35, 45, 8, 9]);
});

it('keeps a late standalone final with the old owner and releases an unresponsive window only once', async () => {
  harness.desktopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-traffic-owner-'));
  harness.owner = 'owner-a';
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const first = createFakeCapture('files');
  const finish = registerRtcTraffic(first.capture, FILE_PEER_LOCAL);
  harness.handlers.get(FILE_PEER_LOCAL.REGISTER)!(first.event);
  harness.handlers.get(FILE_PEER_LOCAL.TRAFFIC)!(first.event, 30, 40);
  first.capture.dispose(finish);
  harness.owner = 'owner-b';
  harness.generation++;
  const second = createFakeCapture('files');
  const finishSecond = registerRtcTraffic(second.capture, FILE_PEER_LOCAL);
  harness.handlers.get(FILE_PEER_LOCAL.REGISTER)!(second.event);
  harness.handlers.get(FILE_PEER_LOCAL.TRAFFIC)!(second.event, 50, 60);
  const destroyed = vi.fn();
  second.sender.on('destroyed', destroyed);
  second.capture.dispose(finishSecond);
  const quitting = Promise.all([flushLinkTraffic(), flushLinkTraffic()]);
  first.replyFinal({ sent: 35, received: 45 });
  expect(first.isDestroyed()).toBe(true);
  await vi.advanceTimersByTimeAsync(999);
  expect(second.isDestroyed()).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(second.isDestroyed()).toBe(true);
  // 已退役窗口的迟到回执不能导致第二次销毁或重新计量。
  second.replyFinal({ sent: 100, received: 200 });
  expect(destroyed).toHaveBeenCalledOnce();
  vi.useRealTimers();
  await quitting;
  await flushLinkTraffic();
  const totals = async (owner: string) => {
    const store = createTrafficHourStore(path.join(harness.desktopDir, owner, 'device-link', 'traffic-v1'), { warn() {} });
    const rows = await store.read();
    return rows.reduce(([tx, rx], row) => [tx + row[1], rx + row[2]], [0, 0]);
  };
  expect(await totals('owner-a')).toEqual([35, 45]);
  expect(await totals('owner-b')).toEqual([50, 60]);
});

it('bounds repeated post-async quits while a Host final is held and drains the same receipt once', async () => {
  const source = await fs.readFile(new URL('../index.ts', import.meta.url), 'utf8');
  expect(source).toContain("onQuit('device-link-traffic', () => flushLinkTraffic(), 'post-async')");
  const { onQuit, runQuitDisposers } = await import('../../lifecycle');
  onQuit('device-link-traffic', () => flushLinkTraffic(), 'post-async');
  harness.desktopDir = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-traffic-quit-'));
  const { control } = attachHost(harness.desktopDir);
  const gate = Promise.withResolvers<void>();
  control.pauseNextDirectFinal = gate;
  const direct = createFakeCapture('direct');
  const finish = registerRtcTraffic(direct.capture, DIRECT_LINK_LOCAL);
  harness.handlers.get(DIRECT_LINK_LOCAL.REGISTER)!(direct.event);
  direct.capture.dispose(finish);
  direct.replyFinal({ sent: 0, received: 0 });
  await control.directFinalReached.promise;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    for (let attempt = 1; attempt <= 2; attempt++) {
      const result = runQuitDisposers(50);
      await vi.advanceTimersByTimeAsync(50);
      await result;
      expect(harness.warns.filter(message => message.includes('device-link-traffic') && message.includes('timed out')))
        .toHaveLength(attempt);
      expect(direct.isDestroyed()).toBe(false);
      expect(control.directFinalAttempts).toBe(1);
    }
  } finally {
    gate.resolve();
    vi.useRealTimers();
    await flushLinkTraffic();
  }
  await runQuitDisposers(50);
  expect(control.directFinalAttempts).toBe(1);
  expect(direct.isDestroyed()).toBe(true);
});
