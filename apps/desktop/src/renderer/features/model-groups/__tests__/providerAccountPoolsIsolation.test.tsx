// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { providerShareHostPeer, sharedTaskHostPeer } from '@cindy/device-link';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import {
  resetSharedQuotaReadsForTest, useProviderAccountPools, useRemoteProviderAccountPools,
} from '../providerAccountPools';

vi.mock('@/hooks/useLiveQuotaForeground', () => ({ useLiveQuotaForeground: (live: boolean) => live }));

const pool = (providerId: string) => ({
  providerId, configured: true, strategy: 'expiring' as const,
  accounts: [{ id: 'first', paused: false, limit: 4, weight: 1, directory: '', status: 'ready' as const, running: 0 }],
});
const target = { deviceId: 'studio', providerId: 'anthropic' };
beforeEach(() => {
  resetSharedQuotaReadsForTest();
  setDataOwnerGeneration('owner-a', 1);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setDataOwnerGeneration(null, 0);
});

it('切换账户后拒绝未完成的旧账户读取和返回错误供应商的读取', async () => {
  let complete!: (value: ReturnType<typeof pool>) => void;
  const delayed = new Promise<ReturnType<typeof pool>>((resolve) => { complete = resolve; });
  const command = vi.fn(async () => pool('openai')).mockReturnValueOnce(delayed);
  const source = { api: { command, onChanged: () => () => {} } };
  const first = renderHook(() => useProviderAccountPools(['anthropic'], null, true, source));
  setDataOwnerGeneration('owner-b', 2);
  await act(async () => { complete(pool('anthropic')); });
  expect(first.result.current.size).toBe(0);
  first.rerender();
  await act(async () => { await Promise.resolve(); });
  expect(command).toHaveBeenCalledTimes(2);
  expect(first.result.current.size).toBe(0);
});

it('原地换号不会复用同一台电脑上旧账户的订阅池', async () => {
  const invoke = vi.fn(async () => pool('anthropic'));
  vi.stubGlobal('electronAPI', { deviceLink: { invoke } });
  const current = renderHook(() => useRemoteProviderAccountPools([target]));
  await act(async () => { await Promise.resolve(); });
  expect(current.result.current.size).toBe(1);
  setDataOwnerGeneration('owner-b', 2);
  invoke.mockResolvedValueOnce(pool('openai'));
  current.rerender();
  expect(current.result.current.size).toBe(0);
  await act(async () => { await Promise.resolve(); });
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(current.result.current.size).toBe(0);
});

it('共享任务和分享给我的供应商均不读取整台设备的订阅信息', () => {
  const invoke = vi.fn();
  vi.stubGlobal('electronAPI', { deviceLink: { invoke } });
  renderHook(() => useRemoteProviderAccountPools([
    { ...target, deviceId: 'share:alpha' },
    { ...target, deviceId: sharedTaskHostPeer('task-one', 'studio') },
    { ...target, deviceId: providerShareHostPeer('share-one', 'studio') },
    { ...target, deviceId: 'studio\nother' },
  ]));
  expect(invoke).not.toHaveBeenCalled();
});

it('旧宿主无订阅接口时不尝试其他账户或设备', () => {
  const invoke = vi.fn();
  vi.stubGlobal('electronAPI', { deviceLink: { invoke } });
  const current = renderHook(() => useProviderAccountPools(['anthropic']));
  expect(current.result.current.size).toBe(0);
  expect(invoke).not.toHaveBeenCalled();
});
