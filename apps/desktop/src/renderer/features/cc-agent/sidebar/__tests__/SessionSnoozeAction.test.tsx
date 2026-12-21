// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { INDEFINITE_SNOOZE_UNTIL } from '@cindy/maker-shared/live-task-priority';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { useSessionSnooze } from '../SessionSnoozeAction';

const mocks = vi.hoisted(() => ({
  patch: vi.fn(),
  queue: vi.fn(),
  hostRows: vi.fn(),
  error: vi.fn(),
  success: vi.fn(),
}));

vi.mock('react-i18next', async original => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock('@/lib/sessionService', () => ({ patchMeta: mocks.patch }));
vi.mock('@/lib/toast', () => ({ toast: { error: mocks.error } }));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  remoteProjectsStore: { getDeviceSessions: mocks.hostRows },
}));
vi.mock('@/features/device-link/offlineInboxIntentsStore', () => ({ queueOfflineInboxSnooze: mocks.queue }));

const local = { id: 'task', status: 'active' } as Session;
const remote = { ...local, deviceLinkDeviceId: 'host' };
const until = INDEFINITE_SNOOZE_UNTIL;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.patch.mockImplementation(async (_id, patch) => patch);
  mocks.hostRows.mockReturnValue([remote]);
});
afterEach(() => {
  cleanup();
  setDataOwnerGeneration(null);
});

describe('收件箱稍后处理与解除', () => {
  it('写入期间合并重复点击，失败后允许重试并解除稍后处理', async () => {
    const { result } = renderHook(() => useSessionSnooze(local, { onSuccess: mocks.success }));
    const pending = Promise.withResolvers<Session>();
    mocks.patch.mockReturnValueOnce(pending.promise);
    let first!: Promise<void>;
    act(() => { first = result.current.snooze(until); });
    expect(result.current.saving).toBe(true);
    await act(() => result.current.snooze(until));
    expect(mocks.patch).toHaveBeenCalledTimes(1);
    await act(async () => { pending.reject(new Error('write failed')); await first; });
    expect(mocks.error).toHaveBeenCalledExactlyOnceWith('ccAgent.sidebar.inbox.snoozeFailed');
    expect(mocks.success).not.toHaveBeenCalled();
    expect(result.current.saving).toBe(false);
    await act(() => result.current.snooze(until));
    await act(() => result.current.snooze(null));
    expect(mocks.success.mock.calls).toEqual([[until], [null]]);
    expect(mocks.patch).toHaveBeenLastCalledWith('task', { snoozedUntil: null }, { kind: 'local' });
  });

  it('旧宿主忽略稍后字段时提示失败，不回写本机', async () => {
    const { result } = renderHook(() => useSessionSnooze(remote, { onSuccess: mocks.success }));
    mocks.patch.mockResolvedValueOnce(remote);
    await act(() => result.current.snooze(until));
    expect(mocks.patch).toHaveBeenCalledExactlyOnceWith(
      'task', { snoozedUntil: until }, { kind: 'device-link', deviceId: 'host' },
    );
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('原设备快照已移除时不提交离线提醒', async () => {
    mocks.hostRows.mockReturnValueOnce([]);
    const row = { ...remote, deviceLinkConnectionStatus: 'disconnected' } as const;
    const { result } = renderHook(() => useSessionSnooze(row, { onSuccess: mocks.success }));
    await act(() => result.current.snooze(until));
    expect(mocks.error).toHaveBeenCalledOnce();
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.patch).not.toHaveBeenCalled();
    expect(mocks.success).not.toHaveBeenCalled();
  });

  it('离线撤销基于宿主的原始快照，切换账号后不触发旧回调', async () => {
    const row = { ...remote, deviceLinkConnectionStatus: 'disconnected', snoozedUntil: until } as const;
    const { result } = renderHook(() => useSessionSnooze(row, { onSuccess: mocks.success }));
    mocks.queue.mockImplementationOnce(async () => setDataOwnerGeneration('other'));
    await act(() => result.current.snooze(null));
    expect(mocks.queue).toHaveBeenCalledExactlyOnceWith('host', 'task', remote, null);
    expect(mocks.success).not.toHaveBeenCalled();
    expect(mocks.patch).not.toHaveBeenCalled();
  });
});
