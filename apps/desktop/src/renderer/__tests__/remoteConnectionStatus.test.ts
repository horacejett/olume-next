// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { sharedTaskHostPeer } from '@cindy/device-link';

import { deriveRemoteConnectionStatus, useRemoteSessionConnection, useDeviceLinkConnectionIssue } from '@/features/cc-agent/hooks/useRemoteSessionConnection';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import type { Session } from '@/lib/ccAgent.types';
import { setDataOwnerGeneration, __testing as ownerTesting } from '@/contexts/dataOwnerGeneration';
import { unresponsiveDevicesStore } from '@/features/device-link/unresponsiveDevicesStore';
import { untrustedTransportDevicesStore } from '@/features/device-link/untrustedTransportDevicesStore';

afterEach(() => {
  cleanup();
  remoteProjectsStore.clear();
  unresponsiveDevicesStore.clearAll();
  untrustedTransportDevicesStore.clearAll();
  ownerTesting.reset();
  Reflect.deleteProperty(window, 'electronAPI');
});

it('uses shared-peer health without inheriting primary relay status or issues', async () => {
  const listeners = new Set<(payload: { status: 'connecting' | 'online' | 'stopped' }) => void>();
  Object.defineProperty(window, 'electronAPI', { configurable: true, value: { deviceLink: {
    getState: async () => ({ linkStatus: 'stopped', connectionIssue: { kind: 'auth-failed' } }),
    onStatusChanged: (cb: (payload: { status: 'connecting' | 'online' | 'stopped' }) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
    onConnectionIssue: () => () => {},
  } } });
  const peer = sharedTaskHostPeer('shared-task', 'shared-host');
  remoteProjectsStore.setDeviceSessions(peer, 'Shared', [{ id: 'shared', status: 'active' } as Session]);
  const hook = renderHook(() => ({
    shared: useRemoteSessionConnection(peer),
    ordinary: useRemoteSessionConnection('ordinary-host'),
    issue: useDeviceLinkConnectionIssue(true, peer),
  }));
  await act(async () => {});
  expect(hook.result.current).toEqual({ shared: 'connected', ordinary: 'reconnecting', issue: null });
  await act(async () => { for (const cb of listeners) cb({ status: 'connecting' }); });
  expect(hook.result.current.shared).toBe('connected');
  await act(async () => remoteProjectsStore.markDeviceDisconnected(peer));
  expect(hook.result.current.shared).toBe('host-offline');
  await act(async () => remoteProjectsStore.setDeviceSessions(peer, 'Shared', [{ id: 'shared', status: 'active' } as Session]));
  expect(hook.result.current.shared).toBe('connected');
});

describe('deriveRemoteConnectionStatus', () => {
  it('keeps the retained direct target writable without treating the other peer or relay as online', async () => {
    type Status = { status: 'connecting' | 'online' | 'stopped'; directDataDeviceIds?: string[]; dataPathChangedDeviceId?: string };
    const listeners = new Set<(status: Status) => void>();
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { deviceLink: {
      getState: async () => ({ linkStatus: 'online', directDataDeviceIds: ['M'] }),
      onStatusChanged: (cb: (status: Status) => void) => { listeners.add(cb); return () => listeners.delete(cb); },
    } } });
    const row = { id: 'task', status: 'active' } as Session;
    remoteProjectsStore.setDeviceSessions('M', 'M', [row]);
    remoteProjectsStore.setDeviceSessions('other', 'Other', [row]);
    const hook = renderHook(() => ({ m: useRemoteSessionConnection('M'), other: useRemoteSessionConnection('other') }));
    await act(async () => {});
    await act(async () => { for (const cb of listeners) cb({ status: 'connecting', directDataDeviceIds: ['M'] }); });
    expect(hook.result.current).toEqual({ m: 'connected', other: 'reconnecting' });
    await act(async () => { for (const cb of listeners) cb({ status: 'connecting', directDataDeviceIds: [], dataPathChangedDeviceId: 'M' }); });
    expect(hook.result.current).toEqual({ m: 'reconnecting', other: 'reconnecting' });
  });
  it('本机链路非 online → reconnecting(优先级最高,与被控端在线与否无关)', () => {
    expect(deriveRemoteConnectionStatus('connecting', true)).toBe('reconnecting');
    expect(deriveRemoteConnectionStatus('stopped', true)).toBe('reconnecting');
    expect(deriveRemoteConnectionStatus('connecting', false)).toBe('reconnecting');
  });
  it('本机 online + 被控端离线 → host-offline', () => {
    expect(deriveRemoteConnectionStatus('online', false)).toBe('host-offline');
  });
  it('本机 online + 被控端在线 → connected', () => {
    expect(deriveRemoteConnectionStatus('online', true)).toBe('connected');
  });
});

describe('直连状态与初始化时序', () => {
  it('订阅早于快照读取，迟到的状态不能覆盖直连推送，旧接口仍可回到中继', async () => {
    type Event = { status: 'online' | 'connecting'; directDataDeviceIds?: string[] };
    const listeners = new Set<(p: Event) => void>();
    const push = (event: Event) => { for (const cb of listeners) cb(event); };
    const getState = vi.fn(async () => {
      push({ status: 'connecting', directDataDeviceIds: ['A'] });
      return { linkStatus: 'stopped', directDataDeviceIds: ['B'], connectionIssue: { kind: 'unstable', at: 1 } };
    });
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { deviceLink: {
      getState,
      onStatusChanged(cb: (p: Event) => void) { listeners.add(cb); return () => listeners.delete(cb); },
    } } });
    const hook = renderHook(() => ({
      a: useRemoteSessionConnection('A'),
      b: useRemoteSessionConnection('B'),
      issue: useDeviceLinkConnectionIssue(true),
    }));
    await act(async () => {});
    expect(hook.result.current).toEqual({ a: 'connected', b: 'reconnecting', issue: { kind: 'unstable', at: 1 } });
    expect(getState).toHaveBeenCalledTimes(1);
    expect(listeners.size).toBe(1);
    act(() => push({ status: 'online' }));
    expect(hook.result.current.a).toBe('host-offline');
    hook.unmount();
    expect(listeners.size).toBe(0);
  });

  it('问题推送单独胜出，快照仍能补全直连，失信及无响应不显示为已连接', async () => {
    let pushIssue: (p: { issue: null }) => void;
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { deviceLink: {
      onConnectionIssue(cb: typeof pushIssue) { pushIssue = cb; return () => {}; },
      async getState() {
        pushIssue({ issue: null });
        return { linkStatus: 'connecting', directDataDeviceIds: ['A'], connectionIssue: { kind: 'unstable', at: 1 } };
      },
    } } });
    const hook = renderHook(() => ({
      status: useRemoteSessionConnection('A'),
      issue: useDeviceLinkConnectionIssue(true, 'A'),
    }));
    await act(async () => {});
    expect(hook.result.current).toEqual({ status: 'connected', issue: null });
    act(() => unresponsiveDevicesStore.apply('A', true));
    expect(hook.result.current.status).toBe('degraded');
    act(() => untrustedTransportDevicesStore.apply('A', true));
    expect(hook.result.current.status).toBe('identity-untrusted');
  });

  it('换账号后不沿用旧账号迟到的直连设备与连接问题', async () => {
    let resolveOld!: (value: unknown) => void;
    const pending = new Promise(resolve => { resolveOld = resolve; });
    const getState = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce({
      linkStatus: 'connecting', directDataDeviceIds: ['B'], connectionIssue: null,
    });
    Object.defineProperty(window, 'electronAPI', { configurable: true, value: { deviceLink: { getState } } });
    setDataOwnerGeneration('one');
    const hook = renderHook(() => ({
      a: useRemoteSessionConnection('A'),
      b: useRemoteSessionConnection('B'),
      issue: useDeviceLinkConnectionIssue(true),
    }));
    await act(async () => { setDataOwnerGeneration('two'); });
    await act(async () => { resolveOld({ linkStatus: 'online', directDataDeviceIds: ['A'], connectionIssue: { kind: 'auth-failed', at: 1 } }); });
    expect(getState).toHaveBeenCalledTimes(2);
    expect(hook.result.current).toEqual({ a: 'reconnecting', b: 'connected', issue: null });
  });
});
