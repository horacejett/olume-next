// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import type { Session } from '@/lib/ccAgent.types';
import { useTaskInboxAction } from '../useTaskInboxAction';

const mocks = vi.hoisted(() => ({
  unshared: vi.fn(), error: vi.fn(), warning: vi.fn(), archive: vi.fn(), binding: vi.fn(), clear: vi.fn(),
  dismiss: vi.fn(), patch: vi.fn(), sync: vi.fn(), read: vi.fn(), queue: vi.fn(), remote: vi.fn(),
  origin: vi.fn(), schedules: vi.fn(), raw: vi.fn(),
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ mode: 'cloud' }) }));
vi.mock('../../lib/taskArchiveSharing', () => ({ canArchiveUnsharedTask: mocks.unshared }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('@/lib/toast', () => ({ toast: mocks }));
vi.mock('@/lib/sessionService', () => ({ patchMeta: mocks.patch }));
vi.mock('@/lib/sessionAttentionStore', () => ({ clearSessionAttentionMany: mocks.clear }));
vi.mock('@/hooks/usePendingAlertAttention', () => ({ refreshPendingAlerts: vi.fn() }));
vi.mock('@/features/scheduler/lib/archiveScheduleWarning', () => ({ loadConfirmedActiveBoundScheduleNames: mocks.schedules }));
vi.mock('@/features/scheduler/lib/scheduleRunReadSync', () => ({ markScheduleRunsReadAndSync: mocks.read }));
vi.mock('@/features/device-link/refreshRemoteSessions', () => ({ readAndSyncRemoteScheduleIndex: mocks.sync }));
vi.mock('@/features/device-link/offlineInboxIntentsStore', () => ({ queueOfflineInboxComplete: mocks.queue }));
vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  getSessionDeviceId: mocks.origin, remoteProjectsStore: { getDeviceSessions: mocks.raw },
}));
vi.mock('../useInboxArchiveAction', () => ({
  useInboxArchiveAction: () => mocks.archive, readInboxArchiveBindingState: mocks.binding,
}));

const now = '2026-12-21T08:30:00.000Z';
const task = { id: 'same', title: '项目答复', status: 'active', lastActivityAt: now, inboxHandledAt: null } as Session;
const pinned = { ...task, pinnedAt: now };
const remote = { ...pinned, deviceLinkDeviceId: 'host' };
function setup(captureAdvance?: (session: Session) => (() => void) | undefined) {
  const lifecycle = {
    archiveBlockedByRunning: vi.fn(() => false), runSessionAction: vi.fn(), unarchiveSession: vi.fn(), queueOfflineArchive: vi.fn(),
  };
  const { result } = renderHook(() => useTaskInboxAction({
    lifecycle, captureAdvance, attachedSessionIds: new Set(), scheduleSessionIndex: new Map(), viewedSessionId: task.id,
  }));
  return { act: result.current, lifecycle };
}
beforeEach(() => {
  vi.resetAllMocks();
  setDataOwnerGeneration('alice', 3);
  vi.stubGlobal('electronAPI', {
    localDb: { sessions: { dismissPendingAlerts: mocks.dismiss } }, deviceLink: { invoke: mocks.remote },
  });
  mocks.unshared.mockResolvedValue(true);
  mocks.dismiss.mockResolvedValue({ failed: [] });
  mocks.binding.mockResolvedValue('unbound');
  mocks.schedules.mockResolvedValue(new Map());
  mocks.archive.mockResolvedValue('handled');
  mocks.sync.mockResolvedValue({ status: 'ok', index: new Map() });
  mocks.patch.mockResolvedValue({ inboxHandledAt: now });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('完成普通任务按来源归档，恢复仍写回同一台设备', async () => {
  const { act } = setup();
  const row = { ...task, deviceLinkDeviceId: 'office' };
  expect(await act(task.id, 'complete', row)).toBe('handled');
  await act(task.id, 'unarchive', { ...row, status: 'archived' });
  for (const action of ['archive', 'unarchive']) {
    expect(mocks.archive).toHaveBeenCalledWith(expect.objectContaining({
      action, statusWriteTarget: { kind: 'device-link', deviceId: 'office' }, activeSessionId: null,
    }));
  }
  expect(mocks.clear).not.toHaveBeenCalled();
});

it('置顶和绑定自动化任务保持活跃，重复点击仅写一次完成水位', async () => {
  const { act } = setup();
  const first = act(task.id, 'complete', pinned);
  await act(task.id, 'complete', pinned);
  expect(await first).toBe('marked-read');
  expect(mocks.patch).toHaveBeenCalledExactlyOnceWith(task.id, { inboxHandled: now }, { kind: 'local' });
  mocks.schedules.mockResolvedValue(new Map([[task.id, ['weekly']]]));
  expect(await act(task.id, 'complete', task)).toBe('marked-read');
  expect(mocks.archive).not.toHaveBeenCalled();
});

it('远程同名任务严格同步回执，写后同步失败不确认完成，恢复后允许重试', async () => {
  const { act } = setup();
  mocks.sync.mockResolvedValue({ status: 'ok', index: new Map([[task.id, { unreadRunIds: ['r'] }]]) });
  mocks.read.mockResolvedValueOnce({ failed: [], firstError: 'superseded' }).mockResolvedValue({ failed: [] });
  expect(await act(task.id, 'complete', remote)).toBeUndefined();
  expect(mocks.patch).not.toHaveBeenCalled();
  expect(await act(task.id, 'complete', remote)).toBe('marked-read');
  expect(mocks.read).toHaveBeenCalledWith(['r'], 'host', mocks.sync);
  expect(mocks.remote).toHaveBeenCalledWith('host', 'notification:clear-session-attention', ['same', 'explicit']);
  expect(mocks.patch).toHaveBeenCalledWith('same', { inboxHandled: now }, { kind: 'device-link', deviceId: 'host' });
  expect(mocks.dismiss).not.toHaveBeenCalled();
});

it('未能确认自动化绑定时不归档，稍后重试成功', async () => {
  const { act } = setup();
  mocks.schedules.mockResolvedValueOnce(null);
  expect(await act(task.id, 'complete', task)).toBeUndefined();
  expect(mocks.archive).not.toHaveBeenCalled();
  expect(await act(task.id, 'complete', task)).toBe('handled');
});

it('离线使用原主机快照排队，丢失快照时拒绝写入', async () => {
  const { act } = setup();
  const offline = { ...remote, deviceLinkConnectionStatus: 'disconnected' as const };
  mocks.raw.mockReturnValueOnce([]).mockReturnValue([pinned]);
  expect(await act(task.id, 'complete', offline)).toBeUndefined();
  expect(mocks.queue).not.toHaveBeenCalled();
  expect(await act(task.id, 'complete', offline)).toBe('handled');
  expect(mocks.queue).toHaveBeenCalledExactlyOnceWith('host', task.id, pinned);
  expect(mocks.archive).not.toHaveBeenCalled();
});

it('拒绝运行、接管、无法读取绑定和跨账号的迟到结果', async () => {
  const { act, lifecycle } = setup();
  lifecycle.archiveBlockedByRunning.mockReturnValueOnce(true);
  await act(task.id, 'complete', pinned);
  expect(mocks.binding).not.toHaveBeenCalled();
  for (const state of ['attached', 'unavailable']) {
    mocks.binding.mockResolvedValueOnce(state);
    await act(task.id, 'complete', pinned);
  }
  mocks.binding.mockImplementationOnce(async () => { setDataOwnerGeneration('bob', 4); return 'unbound'; });
  await act(task.id, 'complete', pinned);
  expect(mocks.patch).not.toHaveBeenCalled();
  expect(mocks.dismiss).not.toHaveBeenCalled();
  expect(mocks.archive).not.toHaveBeenCalled();
});

it('重新打开已完成工作树时只向原设备提交处理水位，不触发会话归档', async () => {
  const { act } = setup();
  const session: Session = { ...remote, worktreePath: '/repo/task', lastTurnInboxPolicy: 'silent', inboxHandledAt: now };
  mocks.patch.mockResolvedValueOnce({ inboxHandledAt: null });
  expect(await act(task.id, 'unarchive', session)).toBe('handled');
  expect(mocks.patch).toHaveBeenCalledExactlyOnceWith(task.id, { inboxHandled: { reopen: now } }, {
    kind: 'device-link', deviceId: 'host',
  });
  expect(mocks.archive).not.toHaveBeenCalled();
});

it('恢复已处理会话携带旧水位，迟到的恢复不能覆盖新完成', async () => {
  const { act } = setup();
  const handled = { ...task, imInboxBound: true, inboxHandledAt: now };
  mocks.patch.mockResolvedValueOnce({ inboxHandledAt: '2026-12-21T09:00:00Z' }).mockResolvedValueOnce({ inboxHandledAt: null });
  expect(await act(task.id, 'unarchive', handled)).toBeUndefined();
  expect(await act(task.id, 'unarchive', handled)).toBe('handled');
  expect(mocks.patch).toHaveBeenCalledWith(task.id, { inboxHandled: { reopen: now } }, { kind: 'local' });
  expect(mocks.archive).not.toHaveBeenCalled();
});

it('实际写入确认后才推进，拒绝、取消或切换账号都保留用户选择', async () => {
  const advance = vi.fn();
  const { act } = setup(() => advance);
  mocks.unshared.mockResolvedValueOnce(false);
  await act(task.id, 'complete', task);
  expect(mocks.archive).not.toHaveBeenCalled();
  mocks.archive.mockResolvedValueOnce(undefined);
  await act(task.id, 'complete', task);
  expect(advance).not.toHaveBeenCalled();
  expect(await act(task.id, 'complete', task)).toBe('handled');
  expect(advance).toHaveBeenCalledOnce();
  expect(mocks.archive).toHaveBeenLastCalledWith(expect.objectContaining({ activeSessionId: null }));
  mocks.archive.mockImplementationOnce(async () => {
    setDataOwnerGeneration('other');
    return 'handled';
  });
  expect(await act(task.id, 'complete', task)).toBeUndefined();
  expect(advance).toHaveBeenCalledOnce();
});
