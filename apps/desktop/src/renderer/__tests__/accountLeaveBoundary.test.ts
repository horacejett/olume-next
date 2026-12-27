// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { countSchedulesPausedOnLeave } from '@/lib/accountLeaveNotice';
import { createAuthService } from '@/lib/authService';
import { listSchedulesOnDevice } from '@/features/scheduler/lib/schedulerTransport';

afterEach(() => vi.unstubAllGlobals());

describe('account leave IPC boundary', () => {
  it('counts only active non-BOT schedules from this device without querying other devices', async () => {
    const list = vi.fn().mockResolvedValue([
      { status: 'active', source: 'bot' },
      { status: 'active' },
      { status: 'active', source: 'user' },
      { status: 'paused' },
      { status: 'expired' },
    ]);
    const invoke = vi.fn().mockResolvedValue([]);
    vi.stubGlobal('electronAPI', { maker: { schedule: { list } }, deviceLink: { invoke } });
    expect(await countSchedulesPausedOnLeave()).toBe(2);
    expect(invoke).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledOnce();
    await listSchedulesOnDevice('device-2', { summaryOnly: true });
    expect(invoke).toHaveBeenCalledWith('device-2', 'maker:schedule:list', [null, { summaryOnly: true }]);
  });

  it('preserves the plain sign-out question if the scheduler is not running', async () => {
    const list = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('electronAPI', { maker: { schedule: { list } } });
    expect(await countSchedulesPausedOnLeave()).toBe(0);
    expect(list).toHaveBeenCalledOnce();
  });

  it('keeps existing invocations intact and forwards explicit interruption consent only once', async () => {
    const authSwitchAccount = vi.fn().mockResolvedValue(undefined);
    const unsubscribe = vi.fn();
    vi.stubGlobal('electronAPI', { onAuthStateChange: () => unsubscribe, authSwitchAccount });
    const service = createAuthService();
    try {
      await service.switchAccount('a');
      await service.switchAccount('b', { interruptConfirmed: true });
      await service.switchAccount('a');
      expect(authSwitchAccount.mock.calls).toEqual([['a'], ['b', { interruptConfirmed: true }], ['a']]);
    } finally {
      service.dispose();
    }
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
