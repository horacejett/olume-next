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

import { useDeviceLinkRemoteProjects } from '@/features/device-link/useDeviceLinkRemoteProjects';
import { remoteProjectsStore } from '@/features/device-link/remoteProjectsStore';
import { applyRemoteSessionActivity, clearRemoteSessionActivity } from '../remoteSessionActivityStore';
import { useRemoteScheduleRunning, useRemoteScheduleSignals, useRemoteSessionScheduleInfo } from '../remoteProjectsStore';
import { remoteInboxPhase, sidebarPriorityContext } from '../../cc-agent/lib/sidebarPriorityContext';
import { sessionPriorityRank, sortSessionsForMainList } from '../../cc-agent/lib/mainListModel';
import { canAutoReadScheduleRuns, groupAutomationSidebarEntries } from '../../cc-agent/lib/automationSidebarGrouping';
import { sessionRowKey } from '../../cc-agent/sidebar/sessionRowKey';
import { aggregateSessionLamps } from '../../cc-agent/lib/sessionLampAggregation';
import type { Session } from '@/lib/ccAgent.types';
import { LIVE_TASK_PRIORITY } from '@cindy/maker-shared/live-task-priority';
import { projectScheduleEvent } from '@cindy/maker-shared/schedule-events';
import { refreshRemoteDeviceSessions } from '../refreshRemoteSessions';
import { setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { resetRemoteDataOwnerPushFence } from '@/lib/remoteDataOwnerPushFence';

/** Real hook/store/refresh orchestration with independent controllable peer transports. */
const peers = [{
  deviceId: 'studio',
  name: 'Studio',
  online: true,
  remoteControlEnabled: true,
  isSelf: false,
}];
type Listener = (event: unknown, stamp?: unknown) => void;
let listeners: Record<string, Listener>;
const subscribe = vi.fn();
const invoke = vi.fn();
const getState = vi.fn();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => { resolve = yes; });
  return { promise, resolve };
}
async function settle() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}
const control = (enabled: boolean) =>
  listeners.onControlTargetChanged({
    deviceId: 'studio',
    enabled,
    disabledControlDeviceIds: enabled ? [] : ['studio'],
  });

beforeEach(() => {
  vi.useFakeTimers();
  setDataOwnerGeneration('test-owner', 2);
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
  clearRemoteSessionActivity();
  resetRemoteDataOwnerPushFence();
  setDataOwnerGeneration(null);
  Reflect.deleteProperty(window, 'electronAPI');
  vi.useRealTimers();
});

const studio = { id: 'scheduled', title: 'Reports', source: 'scheduler', status: 'active', deviceLinkDeviceId: 'studio' } as Session;
const other = { ...studio, deviceLinkDeviceId: 'other' };
const local = { ...studio, deviceLinkDeviceId: undefined };
const empty = new Set<string>();
const base = { runningSessionIds: empty, attentionSessionIds: empty };
const lamps = {
  runningSessionIds: empty, notifications: empty, urgentSessionIds: empty,
  attentionKinds: new Map<string, 'done' | 'error' | 'awaiting'>(),
};
const policy = { runId: 'r1', sessionId: studio.id, silenced: true };
const event = (type: string, runId = 'r1') => ({
  type, scheduleId: 'job', runId, sessionId: studio.id,
});
const patch = (type: string, runId = 'r1') =>
  remoteProjectsStore.applyScheduleRunPatch('studio', projectScheduleEvent(event(type, runId)).runPatch);

function useRows() {
  const { running, unread, failed } = useRemoteScheduleSignals();
  const sessions = [local, other, studio];
  const priority = sidebarPriorityContext(
    { ...base, remoteUnreadScheduleRows: unread, remoteWaitingRows: failed },
    sessions,
    (session) => remoteInboxPhase(session, running),
  );
  return {
    running, unread, failed,
    ranks: sessions.map((session) => sessionPriorityRank(session, priority)),
    first: sortSessionsForMainList(sessions, 'priority', priority)[0],
    studioRunning: useRemoteScheduleRunning(studio),
    localInfo: useRemoteSessionScheduleInfo(local.id, null),
    otherInfo: useRemoteSessionScheduleInfo(other.id, other.deviceLinkDeviceId),
    studioInfo: useRemoteSessionScheduleInfo(studio.id, studio.deviceLinkDeviceId),
  };
}

describe('远端调度与侧栏行状态', () => {
  it('只对有权限的设备应用实时绑定，隐藏时不重拉，撤销后不再受理', async () => {
    renderHook(() => useDeviceLinkRemoteProjects(false, 'sidebar'));
    await settle();
    expect(remoteProjectsStore.hasDevice('studio')).toBe(true);
    const view = renderHook(useRows);
    const push = (deviceId: string, ownerGeneration = 2) => act(() => listeners.onRemotePush({
      channel: 'maker:schedule:event', deviceId, payload: event('session-bound'),
      ownerStamp: { dataOwnerId: 'test-owner', ownerGeneration: 1 },
    }, { dataOwnerId: 'test-owner', ownerGeneration }));
    invoke.mockClear();
    push('other');
    push('studio', 1);
    expect(view.result.current.running.size).toBe(0);
    push('studio');
    expect([...view.result.current.running]).toEqual(['studio:scheduled']);
    expect(invoke).not.toHaveBeenCalled();
    act(() => control(false));
    push('studio');
    expect(view.result.current.running.size).toBe(0);
  });

  it('同名的本机和另一台电脑不显示运行中，等待交互、未读终态优先于在途快照', () => {
    remoteProjectsStore.setDeviceSessions('studio', 'Studio', [studio]);
    const view = renderHook(useRows);
    const read = remoteProjectsStore.beginDeviceScheduleIndexRead('studio');
    act(() => {
      read.commit(new Map(), [policy]);
      read.release();
    });
    const { rest, running, waiting, unread } = LIVE_TASK_PRIORITY;
    expect(view.result.current.ranks).toEqual([rest, rest, running]);
    expect(view.result.current.first).toBe(studio);
    expect(aggregateSessionLamps([other, local], lamps).running).toBe(false);
    expect(aggregateSessionLamps([studio], lamps).running).toBe(true);
    expect(remoteInboxPhase(studio, view.result.current.running, true)).toBe('needs-interaction');
    expect(remoteInboxPhase({ ...studio, deviceLinkConnectionStatus: 'disconnected' }, view.result.current.running)).toBeUndefined();
    for (const [phase, rank] of [['needs-interaction', waiting], ['error', waiting], ['completed', unread]] as const) {
      applyRemoteSessionActivity('studio', { sessionId: studio.id, phase, attention: true });
      view.rerender();
      expect(view.result.current.ranks).toEqual([rest, rest, rank]);
      expect(aggregateSessionLamps([studio], lamps).running).toBe(false);
    }
  });

  it('旧运行已读后可再绑定，同时运行的两个批次分别结束', () => {
    remoteProjectsStore.setDeviceSessions('studio', 'Studio', [studio]);
    const view = renderHook(useRows);
    applyRemoteSessionActivity('studio', { sessionId: studio.id, phase: 'completed', attention: false });
    act(() => patch('session-bound', 'r2'));
    expect(view.result.current.studioRunning).toBe(true);
    const initial = view.result.current.running;
    act(() => {
      patch('session-bound', 'r3');
      patch('completed', 'r2');
    });
    expect(view.result.current.running).toBe(initial);
    act(() => patch('deferred', 'r3'));
    expect(view.result.current.studioRunning).toBe(false);
  });

  it('慢索引不能复活已结束运行，也不能冲掉后来的绑定，旧设备缺少策略时保留绑定', async () => {
    remoteProjectsStore.setDeviceSessions('studio', 'Studio', [studio]);
    const view = renderHook(useRows);
    const pending = deferred<unknown>();
    invoke.mockReturnValueOnce(pending.promise);
    const refresh = refreshRemoteDeviceSessions('studio', 'Studio', { scope: 'schedule' });
    expect(invoke).toHaveBeenCalledWith('studio', 'maker:schedule:list-sidebar-index-runs', []);
    await act(async () => {
      patch('completed');
      remoteProjectsStore.applyScheduleRunPatch('studio',
        projectScheduleEvent({ ...event('session-bound', 'r2'), sessionId: 'new' }).runPatch);
      pending.resolve({ runs: [], inflightPolicies: [policy] });
      expect(await refresh).toBe('ok');
    });
    expect([...view.result.current.running]).toEqual(['studio:new']);
    invoke.mockResolvedValueOnce({ runs: [] });
    await act(async () => { await refreshRemoteDeviceSessions('studio', 'Studio', { scope: 'schedule' }); });
    expect([...view.result.current.running]).toEqual(['studio:new']);
    invoke.mockResolvedValueOnce({ runs: [], inflightPolicies: [] });
    await act(async () => { await refreshRemoteDeviceSessions('studio', 'Studio', { scope: 'schedule' }); });
    expect(view.result.current.running.size).toBe(0);
  });

  it('无活动重播也能恢复未读和失败提示，各设备分开消除', async () => {
    remoteProjectsStore.setDeviceSessions('studio', 'Studio', [studio]);
    remoteProjectsStore.setDeviceSessions('other', 'Other', [other]);
    const view = renderHook(useRows);
    async function publish(device: string, status: string, readAt?: number) {
      invoke.mockResolvedValueOnce({ runs: [{
        ...policy, scheduleId: 'auto', scheduleName: device, scheduleStatus: 'active', status, firedAt: 1, readAt,
      }] });
      await act(async () => { await refreshRemoteDeviceSessions(device, device, { scope: 'schedule' }); });
    }
    await publish('studio', 'failed');
    await publish('other', 'success');
    const { rest, waiting, unread } = LIVE_TASK_PRIORITY;
    expect(view.result.current.ranks).toEqual([rest, unread, waiting]);
    expect(view.result.current.localInfo).toBeUndefined();
    expect(view.result.current.studioInfo?.hasUnreadFailedRun).toBe(true);
    expect(view.result.current.otherInfo?.hasUnreadFailedRun).toBe(false);
    expect(aggregateSessionLamps([studio], lamps).dotTone).toBe('error');
    expect(aggregateSessionLamps([other], lamps).dotTone).toBe('done');
    await publish('studio', 'failed', 10);
    expect(view.result.current.ranks).toEqual([rest, unread, rest]);
    expect(aggregateSessionLamps([studio], lamps).dotTone).toBeNull();
    act(() => remoteProjectsStore.removeDevice('other'));
    expect(view.result.current.unread.size).toBe(0);
  });

  it('同一任务 ID 在两台设备的自动化组和本机独立保留', () => {
    const tasks = [studio, other].flatMap((task) => [task, { ...task, id: 'previous' }]);
    const index = new Map(tasks.map((task) => [sessionRowKey(task), {
      scheduleId: 'daily', scheduleName: task.deviceLinkDeviceId ?? 'local',
      hasUnreadRun: false, unreadRunIds: [], hasUnreadFailedRun: false, unreadFailedRunIds: [],
    }]));
    const grouped = groupAutomationSidebarEntries([local, ...tasks], {
      notifications: empty, scheduleSessionIndex: index,
    });
    expect(grouped).toMatchObject([
      { kind: 'session', session: local },
      { kind: 'automation-group', group: { title: 'studio', sessions: tasks.slice(0, 2) } },
      { kind: 'automation-group', group: { title: 'other', sessions: tasks.slice(2) } },
    ]);
  });

  it('自动已读只作用于唯一已知来源，同名冲突或归属未就绪时保留未读', () => {
    const canRead = (device: string | undefined, here: Session[], there: Session[]) =>
      canAutoReadScheduleRuns(studio.id, device, here, there);
    expect(canRead('studio', [], [studio])).toBe(true);
    expect(canRead(undefined, [local], [])).toBe(true);
    expect(canRead('studio', [local], [studio])).toBe(false);
    expect(canRead(undefined, [local], [studio])).toBe(false);
    expect(canRead('studio', [], [studio, other])).toBe(false);
    expect(canRead('studio', [], [other])).toBe(false);
    expect(canRead(undefined, [], [])).toBe(false);
  });

  it.each(['markDeviceDisconnected', 'markAllDisconnected', 'removeDevice', 'clear'] as const)(
    '%s 后断开旧快照，重连仅接受本轮读取',
    (method) => {
      remoteProjectsStore.setDeviceSessions('studio', 'Studio', [studio]);
      patch('session-bound');
      const view = renderHook(useRows);
      const old = remoteProjectsStore.beginDeviceScheduleIndexRead('studio');
      act(() => remoteProjectsStore[method]('studio'));
      expect(view.result.current.running.size).toBe(0);
      act(() => remoteProjectsStore.setDeviceSessions('studio', 'Studio', [studio]));
      const latest = remoteProjectsStore.beginDeviceScheduleIndexRead('studio');
      expect(old.commit(new Map(), [policy])).toBe(false);
      old.release();
      act(() => { expect(latest.commit(new Map(), [policy])).toBe(true); });
      latest.release();
      expect(view.result.current.studioRunning).toBe(true);
    },
  );
});
