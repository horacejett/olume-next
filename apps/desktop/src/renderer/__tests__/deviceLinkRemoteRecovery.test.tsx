// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    deviceId: 'self',
    dataOwnerId: 'test-owner',
  }),
}));
vi.mock('@/hooks/useAgentCapabilities', () => ({
  prefetchDeviceCapabilities: vi.fn(),
  evictDeviceCapabilities: vi.fn(),
}));
vi.mock('@/hooks/useDeviceProviders', () => ({
  prefetchDeviceProviders: vi.fn(),
  evictDeviceProviders: vi.fn(),
}));
vi.mock('@/hooks/useGitSafetySettings', () => ({
  prefetchDeviceGitSafetySettings: vi.fn(),
  evictDeviceGitSafetySettings: vi.fn(),
}));
vi.mock('@/features/device-link/mirrorCacheClient', () => ({
  cancelSessionListPersist: vi.fn(),
  clearCachedDevice: vi.fn(),
  clearMirrorCacheAccountState: vi.fn(),
  readCachedSessionList: vi.fn(async () => []),
  scheduleSessionListPersist: vi.fn(),
  sessionListOwnerTokensReady: () => true,
}));
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { makerChatStore } from '@/lib/makerChatStore';
import { isRemoteSessionSyncPaused, isPeerUpstreamDisconnected } from '@/features/device-link/remoteChannelBackoff';
import { untrustedTransportDevicesStore } from '@/features/device-link/untrustedTransportDevicesStore';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { useDeviceLinkRemoteProjects } from '@/features/device-link/useDeviceLinkRemoteProjects';
import { remoteProjectsStore, retryRemoteSessionBootstrap } from '@/features/device-link/remoteProjectsStore';
import { revokedDevicesStore } from '@/features/device-link/revokedDevicesStore';
import { prefetchDeviceGitSafetySettings } from '@/hooks/useGitSafetySettings';

/** Real hook/store/refresh orchestration with independent controllable peer transports. */
const peers = ['slow', 'healthy'].map((deviceId) => ({
  deviceId,
  name: deviceId,
  online: true,
  remoteControlEnabled: true,
  isSelf: false,
}));
type Listener = (event: unknown) => void;
let listeners: Record<string, Listener>;
const subscribe = vi.fn();
const invoke = vi.fn();
const getState = vi.fn();
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
const control = (enabled: boolean) =>
  listeners.onControlTargetChanged({
    deviceId: 'slow',
    enabled,
    disabledControlDeviceIds: enabled ? [] : ['slow'],
  });

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(prefetchDeviceGitSafetySettings).mockReset();
  listeners = {};
  subscribe.mockReset().mockResolvedValue({});
  invoke
    .mockReset()
    .mockImplementation(async (_peer, channel) =>
      channel === 'maker:schedule:list-sidebar-index-runs' ? { runs: [] } : [],
    );
  getState.mockReset().mockResolvedValue({ linkStatus: 'online', disabledControlDeviceIds: [] });
  const events = Object.fromEntries(
    [
      'onResponsivenessChanged',
      'onPresenceChanged',
      'onRemotePush',
      'onStatusChanged',
      'onAccessRevoked',
      'onControlTargetChanged',
      'onPeerLinkReopened',
      'onUntrustedTransportChanged',
    ].map((name) => [
      name,
      (listener: Listener) => {
        listeners[name] = listener;
        return () => {};
      },
    ]),
  );
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: {
      deviceLink: {
        ...events,
        subscribe,
        invoke,
        getState,
        unsubscribe: vi.fn(async () => {}),
        listDevices: vi.fn(async () => ({ devices: peers })),
      },
    },
  });
});
afterEach(() => {
  cleanup();
  remoteProjectsStore.clear();
  vi.useRealTimers();
});

describe('multi-device recovery lifecycle', () => {
  it('does not bootstrap a controller-only device via the directory or a later presence', async () => {
    const list = vi.mocked(window.electronAPI.deviceLink.listDevices);
    list.mockResolvedValue({ devices: [
      { ...peers[0], app: 'other', platform: 'darwin' },
      { ...peers[1], platform: 'web' },
    ] as DeviceLinkDeviceView[] });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(list).toHaveBeenCalled();
    for (const peer of peers) {
      listeners.onPresenceChanged({ ...peer, deviceName: peer.name });
    }
    listeners.onPresenceChanged({ ...peers[0], deviceName: 'H5', deviceId: 'new', platform: 'web' });
    await settle();
    expect(subscribe).not.toHaveBeenCalled();
    expect(invoke).not.toHaveBeenCalled();
  });

  // 从冷启动恢复真实 hook 和离线队列，远程调用由设备专属替身接收。
  it.each(['main', 'sidebar'] as const)('恢复已持久化的稍后处理，只有主窗口在设备上线后写回 (%s)', async (role) => {
    setDataOwnerGeneration('test-owner', 3);
    const owner = { dataOwnerId: 'test-owner', ownerGeneration: 3 };
    const until = '2099-12-31T12:00:00.000Z';
    const intent = {
      deviceId: 'healthy', sessionId: 'task', kind: 'snooze', snoozedUntil: until,
      createdAt: '2026-11-26T10:00:00.000Z',
    };
    const list = vi.fn(async () => [intent]);
    const remove = vi.fn(async () => []);
    Object.assign(window.electronAPI.deviceLink, { offlineInboxIntents: { list, remove } });
    invoke.mockImplementation(async (_device, channel) => {
      if (channel === 'local-db:sessions:get') return { id: 'task', status: 'active' };
      if (channel === 'local-db:sessions:patch-meta') return { id: 'task', snoozedUntil: until };
      if (channel === 'maker:schedule:list-sidebar-index-runs') return { runs: [] };
      return [];
    });
    renderHook(() => useDeviceLinkRemoteProjects(true, role));
    await settle();
    expect(list).toHaveBeenCalledExactlyOnceWith(owner);
    const writes = invoke.mock.calls.filter(([, channel]) => channel === 'local-db:sessions:patch-meta');
    if (role === 'main') {
      expect(writes).toEqual([['healthy', 'local-db:sessions:patch-meta', ['task', { snoozedUntil: until }]]]);
      expect(remove).toHaveBeenCalledExactlyOnceWith('healthy', 'task', owner, expect.objectContaining(intent));
    } else {
      expect(writes).toEqual([]);
      expect(remove).not.toHaveBeenCalled();
    }
  });

  it('clears only the host capability on recovery, and all negative entries on control removal', async () => {
    const capability = vi.spyOn(makerChatStore, 'clearRemoteHistoryPrefetchDeviceCapability');
    const device = vi.spyOn(makerChatStore, 'clearRemoteHistoryPrefetchDevice');
    try {
      const view = renderHook(() => useDeviceLinkRemoteProjects());
      await settle();
      capability.mockClear();
      act(() => listeners.onResponsivenessChanged({ deviceId: 'slow', unresponsive: false, recovered: false }));
      expect(capability).not.toHaveBeenCalled();
      act(() => listeners.onPeerLinkReopened({ deviceId: 'slow' }));
      expect(capability).toHaveBeenCalledExactlyOnceWith('slow');
      act(() => listeners.onStatusChanged({ status: 'connecting' }));
      capability.mockClear();
      act(() => listeners.onStatusChanged({ status: 'online' }));
      await settle();
      expect(capability).toHaveBeenCalledWith('healthy');
      expect(capability).toHaveBeenCalledWith('slow');
      expect(device).not.toHaveBeenCalled();
      act(() => control(false));
      expect(device).toHaveBeenCalledExactlyOnceWith('slow');
      act(() => listeners.onAccessRevoked({ deviceId: 'healthy' }));
      expect(device).toHaveBeenLastCalledWith('healthy');
      view.unmount();
      capability.mockClear();
      act(() => listeners.onPeerLinkReopened({ deviceId: 'healthy' }));
      expect(capability).not.toHaveBeenCalled();
    } finally {
      capability.mockRestore();
      device.mockRestore();
    }
  });

  it('late catalog completion cannot clear a newer revocation', async () => {
    const old = deferred<void>();
    vi.mocked(prefetchDeviceGitSafetySettings).mockImplementation((peer) =>
      peer === 'slow' ? old.promise : Promise.resolve(),
    );
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(prefetchDeviceGitSafetySettings).toHaveBeenCalledWith('slow');
    act(() => listeners.onAccessRevoked({ deviceId: 'slow' }));
    expect(revokedDevicesStore.has('slow')).toBe(true);
    old.resolve();
    await settle();
    expect(revokedDevicesStore.has('slow')).toBe(true);
    expect(remoteProjectsStore.hasDevice('slow')).toBe(false);
    expect(remoteProjectsStore.hasDevice('healthy')).toBe(true);
  });

  it('slow subscription does not delay a healthy peer, and disable cancels queued bootstrap', async () => {
    const slow = deferred<object>();
    subscribe.mockImplementation((peer: string) =>
      peer === 'slow' ? slow.promise : Promise.resolve({}),
    );
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(remoteProjectsStore.hasDevice('healthy')).toBe(true);
    expect(remoteProjectsStore.hasDevice('slow')).toBe(false);
    act(() =>
      listeners.onResponsivenessChanged({ deviceId: 'slow', unresponsive: false, recovered: true }),
    );
    act(() => control(false));
    slow.resolve({});
    await settle();
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(1);
    expect(invoke.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(0);
    expect(remoteProjectsStore.hasDevice('healthy')).toBe(true);
  });

  it('clearing failure state does not bootstrap, but genuine recovery does', async () => {
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    subscribe.mockClear();
    act(() =>
      listeners.onResponsivenessChanged({
        deviceId: 'slow',
        unresponsive: false,
        recovered: false,
      }),
    );
    await settle();
    expect(subscribe).not.toHaveBeenCalled();
    act(() =>
      listeners.onResponsivenessChanged({ deviceId: 'slow', unresponsive: false, recovered: true }),
    );
    await settle();
    expect(subscribe).toHaveBeenCalledExactlyOnceWith('slow', ['sessions']);
  });

  it('transient sessions subscribe failure is retried by the periodic reconcile', async () => {
    subscribe.mockImplementation((peer: string) =>
      peer === 'slow' && subscribe.mock.calls.filter(([p]) => p === 'slow').length === 1
        ? Promise.reject(new Error('[DEVICE_LINK_BUSY] request expired before socket write'))
        : Promise.resolve({}),
    );
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(1);
    // The list still bootstraps; only live pushes (running activity / island) were missing.
    expect(remoteProjectsStore.hasDevice('slow')).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(2);
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'healthy')).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(2);
  });

  /** slow 首次 subscribe 报 BUSY,第二次(周期补订)交给返回的 deferred 手动收尾。 */
  async function startPendingResubscribe() {
    const retry = deferred<object>();
    let slowCalls = 0;
    let inFlight = 0;
    let maxInFlight = 0;
    subscribe.mockImplementation((peer: string) => {
      if (peer !== 'slow') return Promise.resolve({});
      slowCalls += 1;
      if (slowCalls === 1) {
        return Promise.reject(new Error('[DEVICE_LINK_BUSY] request expired before socket write'));
      }
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const pending = slowCalls === 2 ? retry.promise : Promise.resolve({});
      return pending.finally(() => {
        inFlight -= 1;
      });
    });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(2);
    return { retry, maxInFlight: () => maxInFlight };
  }

  it('a late resubscribe revocation cannot remove a device that re-entered', async () => {
    const { retry } = await startPendingResubscribe();
    act(() => control(false));
    act(() => control(true));
    await settle();
    retry.reject(new Error('[DEVICE_LINK_ACCESS_REVOKED] old connection'));
    await settle();
    expect(revokedDevicesStore.has('slow')).toBe(false);
    expect(remoteProjectsStore.hasDevice('slow')).toBe(true);
    // The re-entered lifecycle still runs its own full bootstrap after the stale request.
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(3);
  });

  it('a bootstrap requested during resubscribe waits instead of subscribing concurrently', async () => {
    const { retry, maxInFlight } = await startPendingResubscribe();
    act(() =>
      listeners.onResponsivenessChanged({ deviceId: 'slow', unresponsive: false, recovered: true }),
    );
    await settle();
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(2);
    retry.resolve({});
    await settle();
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(3);
    expect(maxInFlight()).toBe(1);
  });

  it('unsupported sessions subscribe is not retried', async () => {
    subscribe.mockImplementation((peer: string) =>
      peer === 'slow'
        ? Promise.reject(new Error('[DEVICE_LINK_CHANNEL_NOT_ALLOWED] old peer'))
        : Promise.resolve({}),
    );
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(1);
  });

  it('late initial settings cannot undo a disable notification', async () => {
    const initial = deferred<object>();
    getState.mockReturnValue(initial.promise);
    renderHook(() => useDeviceLinkRemoteProjects());
    act(() => control(false));
    initial.resolve({ linkStatus: 'online', disabledControlDeviceIds: [] });
    await settle();
    expect(subscribe.mock.calls.map(([peer]) => peer)).toEqual(['healthy']);
  });

  it('disable/re-enable waits for the old subscription and rejects its late revocation', async () => {
    const old = deferred<object>();
    subscribe.mockImplementationOnce(() => old.promise);
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    act(() => control(false));
    act(() => control(true));
    await settle();
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(1);
    old.reject(new Error('[DEVICE_LINK_ACCESS_REVOKED] old connection'));
    await settle();
    expect(subscribe.mock.calls.filter(([peer]) => peer === 'slow')).toHaveLength(2);
    expect(remoteProjectsStore.hasDevice('slow')).toBe(true);
    expect(remoteProjectsStore.hasDevice('healthy')).toBe(true);
  });
});

describe('远端列表读取恢复', () => {
  const connected = () => remoteProjectsStore.getDeviceIds();
  const advance = async (ms: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  };

  it('retains only the verified direct peer while relay is reconnecting and handles path loss and recovery', async () => {
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(connected().sort()).toEqual(['healthy', 'slow']);
    const change = (ids: string[], changed?: string) => act(() => listeners.onStatusChanged({
      status: 'connecting', directDataDeviceIds: ids, dataPathChangedDeviceId: changed,
    }));
    change(['healthy']);
    expect(connected()).toEqual(['healthy']);
    expect(remoteProjectsStore.hasDevice('slow')).toBe(true);
    change([], 'healthy');
    expect(connected()).toEqual([]);
    change(['healthy'], 'healthy');
    await settle();
    expect(connected()).toEqual(['healthy']);
    act(() => listeners.onStatusChanged({ status: 'online' }));
    await settle();
    expect(connected().sort()).toEqual(['healthy', 'slow']);
  });

  it('loads a retained direct path from the initial snapshot without probing other offline peers', async () => {
    getState.mockResolvedValue({ linkStatus: 'connecting', directDataDeviceIds: ['slow'] });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(connected()).toEqual(['slow']);
    expect(invoke.mock.calls.some(([id]) => id === 'healthy')).toBe(false);
    act(() => control(false));
    act(() => listeners.onStatusChanged({ status: 'connecting', dataPathChangedDeviceId: 'slow', directDataDeviceIds: ['slow'] }));
    await settle();
    expect(connected()).toEqual([]);
  });

  it('does not resurrect a direct peer from getState after a newer disconnect', async () => {
    const initial = deferred<unknown>();
    getState.mockReturnValueOnce(initial.promise);
    renderHook(() => useDeviceLinkRemoteProjects());
    act(() => listeners.onStatusChanged({ status: 'connecting', directDataDeviceIds: [] }));
    initial.resolve({ linkStatus: 'connecting', directDataDeviceIds: ['slow'] });
    await settle();
    expect(connected()).toEqual([]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it.each([
    { kind: 'an unavailable peer', failure: '[DEVICE_LINK_UNAVAILABLE] not yet', maxLists: 10, recoveryMs: 130_000 },
    { kind: 'a permanent channel rejection', failure: '[DEVICE_LINK_CHANNEL_NOT_ALLOWED] not yet', maxLists: 1, recoveryMs: 4 * 60_000 + 130_000 },
  ])('a failed bootstrap is completed without user activity, with bounded retries, after $kind', async ({ failure, maxLists, recoveryMs }) => {
    let slowAvailable = false;
    invoke.mockImplementation(async (peer, channel) => {
      if (peer === 'slow' && channel === 'local-db:sessions:list' && !slowAvailable) {
        throw new Error(failure);
      }
      return channel === 'maker:schedule:list-sidebar-index-runs' ? { runs: [] } : [];
    });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(connected()).toEqual(['healthy']);
    const slowLists = () =>
      invoke.mock.calls.filter(([peer, channel]) => peer === 'slow' && channel === 'local-db:sessions:list').length;

    await advance(6 * 60_000);
    expect(slowLists()).toBeLessThanOrEqual(maxLists);

    slowAvailable = true;
    await advance(recoveryMs);
    expect(connected()).toEqual(expect.arrayContaining(['slow', 'healthy']));
  });

  const slowReads = () => invoke.mock.calls.filter(([peer, channel]) =>
    peer === 'slow' && channel === 'local-db:sessions:list').length;
  const trust = (untrusted: boolean) =>
    act(() => listeners.onUntrustedTransportChanged({ deviceId: 'slow', untrusted }));

  it('只暂停被拒绝的设备，用户恢复控制后不等冷却到期', async () => {
    let denied = true;
    invoke.mockImplementation(async (peer, channel) => {
      if (denied && peer === 'slow' && channel === 'local-db:sessions:list') {
        throw new Error('[DEVICE_LINK_VERSION_MISMATCH] old host');
      }
      return channel === 'maker:schedule:list-sidebar-index-runs' ? { runs: [] } : [];
    });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(isRemoteSessionSyncPaused('slow')).toBe(true);
    await advance(65_000);
    expect(slowReads()).toBe(1);
    expect(connected()).toEqual(['healthy']);
    act(() => control(false));
    denied = false;
    act(() => control(true));
    await settle();
    expect(isRemoteSessionSyncPaused('slow')).toBe(false);
    expect(slowReads()).toBe(2);
    expect(connected()).toContain('slow');
  });

  it('连接恢复后的迟到拒绝不能再次暂停列表', async () => {
    const pending = deferred<never>();
    invoke.mockImplementation(async (peer, channel) => {
      if (peer === 'slow' && channel === 'local-db:sessions:list' && slowReads() === 1) {
        return pending.promise;
      }
      return channel === 'maker:schedule:list-sidebar-index-runs' ? { runs: [] } : [];
    });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    act(() => listeners.onPeerLinkReopened({ deviceId: 'slow' }));
    pending.reject(new Error('[DEVICE_LINK_REMOTE_DISABLED] old response'));
    await settle();
    expect(isRemoteSessionSyncPaused('slow')).toBe(false);
    expect(slowReads()).toBe(2);
    expect(connected()).toContain('slow');
  });

  it('对端服务未启动时仅尝试恢复订阅，不连续拉列表', async () => {
    let stopped = true;
    subscribe.mockImplementation(async peer => {
      if (peer === 'slow' && stopped) throw new Error('[DEVICE_LINK_UNAVAILABLE] REMOTE_DAEMON_STOPPED');
      return {};
    });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(isPeerUpstreamDisconnected('slow')).toBe(true);
    await advance(26_000);
    expect(slowReads()).toBe(0);
    expect(connected()).toEqual(['healthy']);
    stopped = false;
    act(() => listeners.onPeerLinkReopened({ deviceId: 'slow' }));
    await settle();
    expect(slowReads()).toBe(1);
    expect(isPeerUpstreamDisconnected('slow')).toBe(false);
    expect(connected()).toContain('slow');
  });

  it('初始信任状态和恢复推送按设备生效，不可信期间重连与手动触发不读取', async () => {
    getState.mockResolvedValue({ linkStatus: 'online', untrustedTransportDeviceIds: ['slow'] });
    const view = renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(untrustedTransportDevicesStore.has('slow')).toBe(true);
    expect(isRemoteSessionSyncPaused('slow')).toBe(true);
    act(() => listeners.onPeerLinkReopened({ deviceId: 'slow' }));
    act(() => listeners.onResponsivenessChanged({ deviceId: 'slow', unresponsive: false, recovered: true }));
    act(() => retryRemoteSessionBootstrap('slow'));
    await advance(610_000);
    expect(slowReads()).toBe(0);
    expect(connected()).toEqual(['healthy']);
    trust(false);
    await settle();
    expect(connected()).toContain('slow');
    expect(slowReads()).toBe(1);
    trust(true);
    view.unmount();
    expect(untrustedTransportDevicesStore.has('slow')).toBe(false);
  });

  it('信任中断令迟到的列表失效，恢复后只读取一次新列表', async () => {
    const pending = deferred<unknown[]>();
    invoke.mockImplementation(async (peer, channel) => {
      if (peer === 'slow' && channel === 'local-db:sessions:list' && slowReads() === 1) {
        return pending.promise;
      }
      return channel === 'maker:schedule:list-sidebar-index-runs' ? { runs: [] } : [];
    });
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    expect(slowReads()).toBe(1);
    trust(true);
    pending.resolve([]);
    await settle();
    expect(connected()).toEqual(['healthy']);
    expect(isRemoteSessionSyncPaused('slow')).toBe(true);
    expect(slowReads()).toBe(1);
    trust(false);
    await settle();
    expect(connected()).toContain('slow');
    expect(slowReads()).toBe(2);
  });

  it('信任恢复推送优先于迟到的初始快照', async () => {
    const initial = deferred<object>();
    getState.mockReturnValueOnce(initial.promise);
    renderHook(() => useDeviceLinkRemoteProjects());
    await settle();
    trust(false);
    initial.resolve({ linkStatus: 'online', untrustedTransportDeviceIds: ['slow'] });
    await settle();
    expect(connected()).toContain('slow');
    expect(slowReads()).toBe(1);
  });
});
