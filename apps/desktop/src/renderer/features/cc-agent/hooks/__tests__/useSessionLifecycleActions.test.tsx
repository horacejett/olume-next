// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  setStatus: vi.fn(),
  resolveStatusWriteTarget: vi.fn(),
  refreshSessions: vi.fn(),
  emitRefresh: vi.fn(),
  patchLocal: vi.fn(),
  beginStatusTransition: vi.fn(),
  beginStatusTransitionWhenReady: vi.fn(),
  completeStatusTransition: vi.fn(),
  rollbackStatusTransition: vi.fn(),
  closeSessionQuery: vi.fn(),
  remoteClose: vi.fn().mockResolvedValue(undefined),
  localClose: vi.fn().mockResolvedValue(undefined),
  remotePatch: vi.fn(),
  makerForDevice: vi.fn(),
  getDevice: vi.fn(),
  remoteRows: vi.fn(),
  localRow: vi.fn(),
  getRunningSnapshot: vi.fn(),
  purgeSession: vi.fn(),
  releaseRemoteArchivedTombstone: vi.fn(),
  beginPendingStatus: vi.fn(),
  completePendingStatus: vi.fn(),
  rollbackPendingStatus: vi.fn(),
  clearComposerDraft: vi.fn(),
  cleanupSessionLayoutPrefs: vi.fn(),
  cleanupSessionImages: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn(),
  confirm: vi.fn(),
  resolveSession: vi.fn(),
  remoteInvoke: vi.fn(),
  loadSchedules: vi.fn(),
  preflight: vi.fn(),
  scheduleBindings: vi.fn(),
  deviceSessions: vi.fn(),
  logInfo: vi.fn(),
  logWarn: vi.fn(),
  logError: vi.fn(),
}));

vi.mock('react-router-dom', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-router-dom')>(),
  useNavigate: () => mocks.navigate,
}));

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ mode: 'cloud' }) }));
vi.mock('../../lib/taskArchiveSharing', () => ({ canArchiveUnsharedTask: async () => true }));
vi.mock('@/hooks/useTaskListMode', () => ({ useTaskListMode: () => ({ mode: 'tasks' }) }));
vi.mock('@/hooks/useAppShortcut', () => ({ useAppShortcutDisplay: () => '' }));
vi.mock('../useAutomationScheduleSessionIndex', () => ({ usePublishedAutomationScheduleSessionIndex: () => new Map() }));
vi.mock('../../sidebar/useInboxWorkingTask', () => ({ useInboxWorkingTask: () => false }));
vi.mock('../../sidebar/SessionSnoozeAction', () => ({ useSessionSnooze: () => ({ saving: false }) }));
vi.mock('@/hooks/usePendingAlertAttention', () => ({ refreshPendingAlerts: vi.fn() }));
vi.mock('@/features/device-link/refreshRemoteSessions', () => ({ readAndSyncRemoteScheduleIndex: vi.fn() }));

vi.mock('@/lib/toast', () => ({
  toast: { error: mocks.toastError, warning: mocks.toastWarning, info: mocks.toastInfo },
}));

vi.mock('@/features/scheduler/lib/archiveScheduleWarning', () => ({
  loadActiveBoundScheduleNames: mocks.loadSchedules,
  archiveConfirmDescription: (_t: unknown, details: object) => JSON.stringify(details),
}));
vi.mock('@/lib/worktreeRemovalWarning', () => ({ resolveWorktreeRemovalPreflight: mocks.preflight }));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({ useConfirmDialog: () => ({ confirm: mocks.confirm }) }));

vi.mock('@/lib/sessionService', () => ({
  setStatus: mocks.setStatus,
  resolveStatusWriteTarget: mocks.resolveStatusWriteTarget,
}));

vi.mock('@/lib/makerTransport', () => ({ makerApiForDevice: mocks.makerForDevice }));
vi.mock('@/lib/makerChatStore', () => ({
  makerChatStore: {
    getRunningSnapshot: mocks.getRunningSnapshot,
    closeSessionQuery: mocks.closeSessionQuery,
    purgeSession: mocks.purgeSession,
    releaseRemoteArchivedTombstone: mocks.releaseRemoteArchivedTombstone,
  },
}));

vi.mock('@/features/device-link/remoteProjectsStore', () => ({
  getSessionDeviceId: vi.fn(),
  remoteProjectsStore: {
    getSessionDeviceId: mocks.getDevice,
    getDeviceLifecycleEpoch: () => 1,
    getMergedRemoteSessions: mocks.remoteRows,
    applyPatch: mocks.remotePatch,
    getSessionScheduleBindings: mocks.scheduleBindings,
    getDeviceSessions: mocks.deviceSessions,
    beginPendingStatus: mocks.beginPendingStatus,
    completePendingStatus: mocks.completePendingStatus,
    rollbackPendingStatus: mocks.rollbackPendingStatus,
  },
}));

vi.mock('@/lib/composerDraftStore', () => ({
  discardDraft: mocks.clearComposerDraft,
}));

vi.mock('@/lib/sessionLayoutPrefs', () => ({
  cleanupSessionLayoutPrefs: mocks.cleanupSessionLayoutPrefs,
}));

vi.mock('@/lib/sessionsBus', () => ({
  emitRefresh: mocks.emitRefresh,
}));

vi.mock('@/lib/sessionsStore', () => ({
  sessionsStore: {
    findById: mocks.localRow,
    beginStatusTransition: mocks.beginStatusTransition,
    beginStatusTransitionWhenReady: mocks.beginStatusTransitionWhenReady,
    completeStatusTransition: mocks.completeStatusTransition,
    rollbackStatusTransition: mocks.rollbackStatusTransition,
  },
}));

vi.mock('@/hooks/useCCSessions', () => ({
  useCCSessions: () => ({
    refreshSessions: mocks.refreshSessions,
    patchLocal: mocks.patchLocal,
  }),
}));

vi.mock('@/lib/logger', () => ({
  createLogger: () => ({
    info: mocks.logInfo,
    warn: mocks.logWarn,
    error: mocks.logError,
  }),
}));

import type { Session } from '@/lib/ccAgent.types';
import { getDataOwnerGeneration, setDataOwnerGeneration } from '@/contexts/dataOwnerGeneration';
import { getOfflineInboxIntent, resetOfflineInboxIntents } from '@/features/device-link/offlineInboxIntentsStore';
import { getSessionDeviceId } from '@/features/device-link/remoteProjectsStore';
import { useSessionHeaderInboxActions } from '../useSessionHeaderInboxActions';
import { useInboxArchiveAction } from '../useInboxArchiveAction';
import { useSessionLifecycleActions } from '../useSessionLifecycleActions';
import { beginOfflineArchiveReplayWrite } from '@/features/device-link/offlineInboxIntentsStore';
import { undoQueuedOfflineArchive } from '../../lib/offlineSessionArchive';
import { isSessionRemovalRouteCurrent } from '../../lib/sessionRemovalNavigation';
import { clearRemoteSessionActivity, applyRemoteSessionActivity } from '@/features/device-link/remoteSessionActivityStore';

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState(null, '', '#/cc-agent/session-1');
  mocks.getRunningSnapshot.mockReturnValue(new Map());
  clearRemoteSessionActivity();
  mocks.setStatus.mockImplementation(async (id: string, status: string) => ({
    id,
    status,
    title: `title-${id}`,
    updatedAt: '2026-08-27T00:00:00.000Z',
  }));
  mocks.resolveStatusWriteTarget.mockResolvedValue({ kind: 'local' });
  mocks.beginStatusTransition.mockImplementation((sessionId: string) => ({
    sessionId,
    token: 1,
  }));
  mocks.beginStatusTransitionWhenReady.mockImplementation(
    async (sessionId: string, patch: unknown, apply?: (begin: () => unknown) => unknown) => {
      const begin = () => mocks.beginStatusTransition(sessionId, patch);
      return apply ? apply(begin) : begin();
    },
  );
  mocks.completeStatusTransition.mockReturnValue(true);
  mocks.beginPendingStatus.mockImplementation(
    (deviceId: string, sessionId: string, status: string) => ({ deviceId, sessionId, status }),
  );
  mocks.completePendingStatus.mockReturnValue(true);
  mocks.rollbackPendingStatus.mockReturnValue(true);
  mocks.rollbackStatusTransition.mockReturnValue(true);
  mocks.refreshSessions.mockResolvedValue([]);
  mocks.cleanupSessionImages.mockResolvedValue(undefined);
  Object.defineProperty(window, 'electronAPI', {
    configurable: true,
    value: { cleanupSessionImages: mocks.cleanupSessionImages, maker: { closeSession: mocks.localClose } },
  });
});

it('preserves the newest Archive when it follows an in-flight offline Undo of the same task', async () => {
  const target = { kind: 'device-link', deviceId: 'device-1' } as const;
  const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));
  const finishReplay = beginOfflineArchiveReplayWrite(target.deviceId, 'session-1');
  let undo!: Promise<boolean>;
  let archive!: Promise<unknown>;
  await act(async () => {
    undo = undoQueuedOfflineArchive(target.deviceId, 'session-1', result.current.unarchiveSession);
    archive = result.current.runSessionAction('session-1', 'archive', {
      activeSessionId: null, statusWriteTarget: target,
    });
    await result.current.runSessionAction('session-1', 'archive', {
      activeSessionId: null, statusWriteTarget: { kind: 'device-link', deviceId: 'other-device' },
    });
  });
  expect(mocks.setStatus).toHaveBeenCalledExactlyOnceWith('session-1', 'archived', {
    kind: 'device-link', deviceId: 'other-device',
  });
  await act(async () => {
    finishReplay();
    await undo;
    await archive;
  });
  expect(mocks.setStatus).toHaveBeenNthCalledWith(2, 'session-1', 'active', target);
  expect(mocks.setStatus).toHaveBeenNthCalledWith(3, 'session-1', 'archived', target);
});

describe('archive uses current state after asynchronous checks', () => {
  it('shares a live running guard with callers before they close sharing', () => {
    const { result } = renderHook(() => useSessionLifecycleActions());
    const guard = result.current.archiveBlockedByRunning;
    expect(guard('session-1', 'device-1')).toBe(false);
    mocks.getRunningSnapshot.mockReturnValue(new Map([['session-1', { isRunning: true }]]));
    expect(guard('session-1')).toBe(true);
    mocks.getRunningSnapshot.mockReturnValue(new Map());
    applyRemoteSessionActivity('device-1', { sessionId: 'session-1', phase: 'needs-interaction' });
    expect(guard('session-1', 'device-1')).toBe(true);
    expect(guard('session-1', 'other-device')).toBe(false);
    clearRemoteSessionActivity();
    expect(guard('session-1', 'device-1')).toBe(false);
  });
  it.each(['local', 'device-link'] as const)('does not interrupt a newly running %s task', async (kind) => {
    let finishTarget!: (target: unknown) => void;
    mocks.resolveStatusWriteTarget.mockImplementationOnce(() => new Promise((resolve) => {
      finishTarget = resolve;
    }));
    const { result } = renderHook(() => useSessionLifecycleActions());
    let pending!: Promise<boolean | undefined>;
    await act(async () => {
      pending = result.current.runSessionAction('session-1', 'archive', { activeSessionId: 'session-1' });
    });
    mocks.getRunningSnapshot.mockReturnValue(new Map([['session-1', { isRunning: true }]]));
    await act(async () => {
      finishTarget({ kind, deviceId: 'device-1' });
      await pending;
    });
    expect(mocks.toastWarning).toHaveBeenCalledWith('ccAgent.sidebar.archiveBlocked.running');
    expect(mocks.beginStatusTransition).not.toHaveBeenCalled();
    expect(mocks.beginPendingStatus).not.toHaveBeenCalled();
    expect(mocks.closeSessionQuery).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each(['running', 'needs-interaction'])('also blocks a remote %s activity without a local chat mirror', async (phase) => {
    mocks.resolveStatusWriteTarget.mockResolvedValue({ kind: 'device-link', deviceId: 'device-1' });
    applyRemoteSessionActivity('device-1', { sessionId: 'session-1', phase });
    const { result } = renderHook(() => useSessionLifecycleActions());
    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', { activeSessionId: 'session-1' });
    });
    expect(mocks.toastWarning).toHaveBeenCalledWith('ccAgent.sidebar.archiveBlocked.running');
    expect(mocks.closeSessionQuery).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.beginPendingStatus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('rechecks running state after waiting for a previous local status transition', async () => {
    mocks.beginStatusTransitionWhenReady.mockImplementationOnce(async (_id, _patch, apply) => {
      mocks.getRunningSnapshot.mockReturnValue(new Map([['session-1', { isRunning: true }]]));
      return apply(() => mocks.beginStatusTransition('session-1'));
    });
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));
    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', { activeSessionId: 'session-1' });
    });
    expect(mocks.beginStatusTransition).not.toHaveBeenCalled();
    expect(mocks.closeSessionQuery).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each(['active', 'all'] as const)('keeps the new route when the old view unmounts before archive (%s)', async (includeArchived) => {
    mocks.resolveStatusWriteTarget.mockResolvedValue({ kind: 'device-link', deviceId: 'device-1' });
    const { result, unmount } = renderHook(() => useSessionLifecycleActions({ includeArchived }));
    const runSessionAction = result.current.runSessionAction;
    unmount();
    window.history.replaceState(null, '', '#/cc-agent/other-session');
    await act(async () => {
      await runSessionAction('session-1', 'archive', { activeSessionId: 'session-1' });
    });
    expect(mocks.setStatus).toHaveBeenCalledWith('session-1', 'archived', expect.anything());
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('keeps a route changed while resolving the status write target', async () => {
    mocks.resolveStatusWriteTarget.mockImplementationOnce(async () => {
      window.history.replaceState(null, '', '#/settings');
      return { kind: 'device-link', deviceId: 'device-1' };
    });
    const { result } = renderHook(() => useSessionLifecycleActions());
    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', { activeSessionId: 'session-1' });
    });
    expect(mocks.setStatus).toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it.each([
    '/cc-agent/session-1',
    '/cc-agent/files/session-1?path=src',
    '/cc-agent/orca/session-1',
    '/bots/bot/session/session-1',
    '/bots/bot/history/session-1',
  ])('recognizes the currently viewed task at %s', (route) => {
    window.history.replaceState(null, '', '#' + route);
    expect(isSessionRemovalRouteCurrent('session-1')).toBe(true);
    expect(isSessionRemovalRouteCurrent('other-session')).toBe(false);
  });
});

describe('useSessionLifecycleActions archive optimistic ordering', () => {
  it('drops the row before navigating away when the row leaves the list', async () => {
    // active 桶:store 已把行就地移出,高亮随行消失 → 先让行消失,别把
    // navigate 的整屏视图切换同步渲染堵在前面。
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', {
        activeSessionId: 'session-1',
      });
    });

    expect(mocks.beginStatusTransition).toHaveBeenCalledWith('session-1', {
      status: 'archived',
      pinnedAt: null,
    });
    expect(mocks.beginStatusTransition.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.navigate.mock.invocationCallOrder[0],
    );
    expect(mocks.navigate).toHaveBeenCalledWith('/cc-agent/new');
    expect(mocks.completeStatusTransition).toHaveBeenCalledWith(
      { sessionId: 'session-1', token: 1 },
      expect.objectContaining({ id: 'session-1', status: 'archived' }),
    );
    expect(mocks.emitRefresh).not.toHaveBeenCalled();
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
    expect(mocks.logInfo).toHaveBeenCalledWith(
      'archive timing',
      expect.objectContaining({
        event: 'renderer.session.archive.timing',
        outcome: 'success',
        sessionId: 'session-1',
        deviceLink: false,
        preWriteMs: expect.any(Number),
        writeMs: expect.any(Number),
        convergeMs: expect.any(Number),
        cleanupMs: expect.any(Number),
        totalMs: expect.any(Number),
      }),
    );
  });

  it('navigates first when the archived row stays visible in the all bucket', async () => {
    // 'all' 桶:行只是重排到归档段,还在列表里 → 必须先 paint 掉 isActive 高亮,
    // 否则会看到"归档后的行在新位置还高亮"。
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));

    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', {
        activeSessionId: 'session-1',
      });
    });

    expect(mocks.navigate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.beginStatusTransition.mock.invocationCallOrder[0],
    );
  });

  it('does not navigate when archiving a session that is not the active one', async () => {
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', {
        activeSessionId: 'other-session',
      });
    });

    expect(mocks.beginStatusTransition).toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('patches optimistically before the status write, and rolls back when it fails', async () => {
    mocks.setStatus.mockRejectedValueOnce(new Error('write failed'));
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', {
        activeSessionId: null,
      });
    });

    expect(mocks.beginStatusTransition).toHaveBeenCalledWith('session-1', {
      status: 'archived',
      pinnedAt: null,
    });
    expect(mocks.beginStatusTransition.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setStatus.mock.invocationCallOrder[0],
    );
    expect(mocks.rollbackStatusTransition).toHaveBeenCalledWith({
      sessionId: 'session-1',
      token: 1,
    });
    expect(mocks.toastError).toHaveBeenCalledWith('ccAgent.sidebar.archiveFailed');
    expect(mocks.purgeSession).not.toHaveBeenCalled();
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'archive timing',
      expect.objectContaining({
        event: 'renderer.session.archive.timing',
        outcome: 'failed',
        sessionId: 'session-1',
        deviceLink: false,
        preWriteMs: expect.any(Number),
        writeMs: expect.any(Number),
        totalMs: expect.any(Number),
      }),
    );
  });

  it('does not turn consecutive archives into global or current-bucket refreshes', async () => {
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', { activeSessionId: null });
      await result.current.runSessionAction('session-2', 'archive', { activeSessionId: null });
      await result.current.runSessionAction('session-3', 'archive', { activeSessionId: null });
    });

    expect(mocks.setStatus).toHaveBeenCalledTimes(3);
    expect(mocks.beginStatusTransition).toHaveBeenCalledTimes(3);
    expect(mocks.completeStatusTransition).toHaveBeenCalledTimes(3);
    expect(mocks.emitRefresh).not.toHaveBeenCalled();
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
  });

  it('uses the serialized begin before starting the archive write', async () => {
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'all' }),
    );

    await act(async () => {
      await result.current.runSessionAction('session-1', 'archive', {
        activeSessionId: null,
      });
    });

    expect(mocks.beginStatusTransitionWhenReady).toHaveBeenCalledWith(
      'session-1',
      { status: 'archived', pinnedAt: null },
      expect.any(Function),
    );
    expect(mocks.beginStatusTransition.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setStatus.mock.invocationCallOrder[0],
    );
  });

  it('converges a disabled remote-id collision through the local status buckets', async () => {
    mocks.resolveStatusWriteTarget.mockResolvedValueOnce({ kind: 'local' });
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('copied-local-session', 'archive', {
        activeSessionId: null,
      });
    });

    expect(mocks.setStatus).toHaveBeenCalledWith('copied-local-session', 'archived', {
      kind: 'local',
    });
    expect(mocks.beginStatusTransition).toHaveBeenCalledWith('copied-local-session', {
      status: 'archived',
      pinnedAt: null,
    });
    expect(mocks.completeStatusTransition).toHaveBeenCalledWith(
      { sessionId: 'copied-local-session', token: 1 },
      expect.objectContaining({ id: 'copied-local-session', status: 'archived' }),
    );
  });

  it('hides a device-link row through the remote overlay before the write and completes it', async () => {
    window.history.replaceState(null, '', '#/cc-agent/remote-session');
    mocks.resolveStatusWriteTarget.mockResolvedValueOnce({
      kind: 'device-link',
      deviceId: 'device-1',
    });
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('remote-session', 'archive', {
        activeSessionId: 'remote-session',
      });
    });

    const token = { deviceId: 'device-1', sessionId: 'remote-session', status: 'archived' };
    expect(mocks.beginPendingStatus).toHaveBeenCalledWith('device-1', 'remote-session', 'archived');
    expect(mocks.beginPendingStatus.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.navigate.mock.invocationCallOrder[0],
    );
    expect(mocks.beginPendingStatus.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setStatus.mock.invocationCallOrder[0],
    );
    expect(mocks.navigate).toHaveBeenCalledWith('/cc-agent/new');
    expect(mocks.setStatus).toHaveBeenCalledWith('remote-session', 'archived', {
      kind: 'device-link',
      deviceId: 'device-1',
    });
    expect(mocks.completePendingStatus).toHaveBeenCalledWith(
      token,
      expect.objectContaining({ id: 'remote-session', status: 'archived' }),
    );
    expect(mocks.beginStatusTransition).not.toHaveBeenCalled();
    expect(mocks.patchLocal).not.toHaveBeenCalled();
    expect(mocks.logInfo).toHaveBeenCalledWith(
      'archive timing',
      expect.objectContaining({ outcome: 'success', deviceLink: true }),
    );
  });

  it('sends an unarchive only after the in-flight remote archive of the same task settles', async () => {
    const target = { kind: 'device-link', deviceId: 'device-1' };
    mocks.resolveStatusWriteTarget.mockResolvedValue(target);
    let releaseArchive!: () => void;
    mocks.setStatus.mockImplementationOnce(
      (id: string, status: string) =>
        new Promise((resolve) => {
          releaseArchive = () => resolve({ id, status, title: id });
        }),
    );
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));

    let archiving!: Promise<boolean | undefined>;
    let unarchiving!: Promise<void>;
    await act(async () => {
      archiving = result.current.runSessionAction('remote-session', 'archive', {
        activeSessionId: null,
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    await act(async () => {
      unarchiving = result.current.unarchiveSession('remote-session');
      await Promise.resolve();
      await Promise.resolve();
    });
    // 两次叠加层都已当帧切换,但恢复的写库要等归档那笔结算,被控端按操作顺序落库。
    expect(mocks.beginPendingStatus).toHaveBeenCalledWith('device-1', 'remote-session', 'active');
    expect(mocks.setStatus.mock.calls.map((call) => call[1])).toEqual(['archived']);

    await act(async () => {
      releaseArchive();
      await archiving;
      await unarchiving;
    });
    expect(mocks.setStatus.mock.calls.map((call) => call[1])).toEqual(['archived', 'active']);
  });

  it('rolls the device-link overlay back and reports when the remote write fails', async () => {
    mocks.resolveStatusWriteTarget.mockResolvedValueOnce({
      kind: 'device-link',
      deviceId: 'device-1',
    });
    mocks.setStatus.mockRejectedValueOnce(new Error('tunnel down'));
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'active' }),
    );

    await act(async () => {
      await result.current.runSessionAction('remote-session', 'archive', {
        activeSessionId: null,
      });
    });

    expect(mocks.rollbackPendingStatus).toHaveBeenCalledWith({
      deviceId: 'device-1',
      sessionId: 'remote-session',
      status: 'archived',
    });
    expect(mocks.completePendingStatus).not.toHaveBeenCalled();
    expect(mocks.purgeSession).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('ccAgent.sidebar.archiveFailed');
    expect(mocks.logWarn).toHaveBeenCalledWith(
      'archive timing',
      expect.objectContaining({ outcome: 'failed', deviceLink: true }),
    );
  });

  it('navigates before moving an archived remote row in the all bucket', async () => {
    window.history.replaceState(null, '', '#/cc-agent/remote-session');
    mocks.resolveStatusWriteTarget.mockResolvedValue({ kind: 'device-link', deviceId: 'device-1' });
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));
    await act(async () => {
      await result.current.runSessionAction('remote-session', 'archive', {
        activeSessionId: 'remote-session',
      });
    });
    expect(mocks.navigate).toHaveBeenCalledTimes(1);
    expect(mocks.beginPendingStatus).toHaveBeenCalledTimes(1);
    expect(mocks.navigate.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.beginPendingStatus.mock.invocationCallOrder[0],
    );
  });

  it('uses the local status bucket when a copied remote task resolves to a local row', async () => {
    mocks.resolveStatusWriteTarget.mockResolvedValueOnce({ kind: 'local' });
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'active' }));
    await act(async () => {
      await result.current.runSessionAction('copied', 'archive', { activeSessionId: null });
    });
    expect(mocks.beginStatusTransition).toHaveBeenCalledWith('copied', {
      status: 'archived', pinnedAt: null,
    });
    expect(mocks.beginPendingStatus).not.toHaveBeenCalled();
    expect(mocks.completePendingStatus).not.toHaveBeenCalled();
  });

});

describe('useSessionLifecycleActions delete cache invalidation', () => {
  it('patches every loaded status bucket only after the delete write succeeds', async () => {
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));

    await act(async () => {
      await result.current.runSessionAction('session-1', 'delete', { activeSessionId: null });
    });

    expect(mocks.setStatus).toHaveBeenCalledWith('session-1', 'deleted', { kind: 'local' });
    expect(mocks.patchLocal).toHaveBeenCalledWith(
      'session-1',
      expect.objectContaining({ id: 'session-1', status: 'deleted' }),
    );
    expect(mocks.setStatus.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.patchLocal.mock.invocationCallOrder[0],
    );
    expect(mocks.emitRefresh).not.toHaveBeenCalled();
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
  });

  it('keeps cached sessions unchanged when the delete write fails', async () => {
    mocks.setStatus.mockRejectedValueOnce(new Error('write failed'));
    const { result } = renderHook(() => useSessionLifecycleActions({ includeArchived: 'all' }));

    await act(async () => {
      await result.current.runSessionAction('session-1', 'delete', { activeSessionId: null });
    });

    expect(mocks.patchLocal).not.toHaveBeenCalled();
    expect(mocks.emitRefresh).not.toHaveBeenCalled();
    expect(mocks.purgeSession).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('ccAgent.sidebar.deleteFailed');
  });
});

describe('useSessionLifecycleActions unarchive convergence', () => {
  it('uses the serialized begin before starting the restore write', async () => {
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'archived' }),
    );

    await act(async () => {
      await result.current.unarchiveSession('session-1');
    });

    expect(mocks.beginStatusTransitionWhenReady).toHaveBeenCalledWith('session-1', {
      status: 'active',
    });
    expect(mocks.beginStatusTransition.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setStatus.mock.invocationCallOrder[0],
    );
  });

  it('stops a queued restore when the session store resets', async () => {
    mocks.beginStatusTransitionWhenReady.mockResolvedValueOnce(null);
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'archived' }),
    );

    await act(async () => {
      await result.current.unarchiveSession('session-1');
    });

    expect(mocks.beginStatusTransition).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('uses a serialized local transition and the persisted row without refreshing', async () => {
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'archived' }),
    );

    await act(async () => {
      await result.current.unarchiveSession('session-1');
    });

    expect(mocks.beginStatusTransition).toHaveBeenCalledWith('session-1', {
      status: 'active',
    });
    expect(mocks.beginStatusTransition.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setStatus.mock.invocationCallOrder[0],
    );
    expect(mocks.completeStatusTransition).toHaveBeenCalledWith(
      { sessionId: 'session-1', token: 1 },
      expect.objectContaining({ id: 'session-1', status: 'active' }),
    );
    expect(mocks.emitRefresh).not.toHaveBeenCalled();
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
  });

  it('rolls back every loaded local bucket when the restore write fails', async () => {
    mocks.setStatus.mockRejectedValueOnce(new Error('write failed'));
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'archived' }),
    );

    await act(async () => {
      await result.current.unarchiveSession('session-1');
    });

    expect(mocks.rollbackStatusTransition).toHaveBeenCalledWith({
      sessionId: 'session-1',
      token: 1,
    });
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('ccAgent.sidebar.unarchiveFailed');
  });

  it('restores a device-link row optimistically and releases the archived tombstone', async () => {
    mocks.resolveStatusWriteTarget.mockResolvedValueOnce({
      kind: 'device-link',
      deviceId: 'device-1',
    });
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'archived' }),
    );

    await act(async () => {
      await result.current.unarchiveSession('remote-session');
    });

    const token = { deviceId: 'device-1', sessionId: 'remote-session', status: 'active' };
    expect(mocks.beginPendingStatus).toHaveBeenCalledWith('device-1', 'remote-session', 'active');
    expect(mocks.beginPendingStatus.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.setStatus.mock.invocationCallOrder[0],
    );
    expect(mocks.releaseRemoteArchivedTombstone).toHaveBeenCalledWith(
      'remote-session',
      'device-1',
    );
    expect(mocks.completePendingStatus).toHaveBeenCalledWith(
      token,
      expect.objectContaining({ id: 'remote-session', status: 'active' }),
    );
    expect(mocks.beginStatusTransition).not.toHaveBeenCalled();
    expect(mocks.patchLocal).not.toHaveBeenCalled();
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
  });

  it('rolls a failed device-link restore back without releasing the tombstone', async () => {
    mocks.resolveStatusWriteTarget.mockResolvedValueOnce({
      kind: 'device-link',
      deviceId: 'device-1',
    });
    mocks.setStatus.mockRejectedValueOnce(new Error('tunnel down'));
    const { result } = renderHook(() =>
      useSessionLifecycleActions({ includeArchived: 'archived' }),
    );

    await act(async () => {
      await result.current.unarchiveSession('remote-session');
    });

    expect(mocks.rollbackPendingStatus).toHaveBeenCalledWith({
      deviceId: 'device-1',
      sessionId: 'remote-session',
      status: 'active',
    });
    expect(mocks.releaseRemoteArchivedTombstone).not.toHaveBeenCalled();
    expect(mocks.completePendingStatus).not.toHaveBeenCalled();
    expect(mocks.refreshSessions).not.toHaveBeenCalled();
    expect(mocks.toastError).toHaveBeenCalledWith('ccAgent.sidebar.unarchiveFailed');
  });
});

describe('收件箱归档与恢复', () => {
  const local = { id: 'task', status: 'active' } as Session;
  const remote = { ...local, deviceLinkDeviceId: 'host' };
  const offline = { ...remote, deviceLinkConnectionStatus: 'disconnected' } as const;
  function mount() {
    return renderHook(() => useInboxArchiveAction(useSessionLifecycleActions())).result;
  }

  beforeEach(() => {
    resetOfflineInboxIntents();
    mocks.confirm.mockResolvedValue(true);
    mocks.preflight.mockResolvedValue('clean');
    mocks.loadSchedules.mockResolvedValue(new Map());
    mocks.resolveSession.mockResolvedValue({ attached: false });
    mocks.remoteInvoke.mockResolvedValue({ id: 'task', imAttached: false });
    mocks.scheduleBindings.mockReturnValue([]);
    mocks.deviceSessions.mockReturnValue([remote]);
    Object.defineProperty(window, 'electronAPI', {
      configurable: true,
      value: {
        binding: { resolveSession: mocks.resolveSession },
        deviceLink: { invoke: mocks.remoteInvoke },
      },
    });
  });

  it.each([
    ['clean', false, true],
    ['dirty', false, false],
    ['unknown', false, false],
    ['dirty', false, true],
    ['unknown', false, true],
    ['clean', true, false],
  ] as const)('顶栏归档保留当前任务直到预检及确认完成，状态 %s，有自动化 %s，归档 %s', async (state, scheduled, accept) => {
    window.history.replaceState(null, '', '#/cc-agent/task?device=host');
    vi.mocked(getSessionDeviceId).mockReturnValue('host');
    const preflight = Promise.withResolvers<string>();
    const decision = Promise.withResolvers<boolean>();
    mocks.preflight.mockReturnValueOnce(preflight.promise);
    mocks.confirm.mockReturnValue(decision.promise);
    if (scheduled) mocks.loadSchedules.mockResolvedValueOnce(new Map([['task', ['每日检查']]]));
    const { result, unmount } = renderHook(() => useSessionHeaderInboxActions({
      session: remote, sessionOwner: getDataOwnerGeneration(), lifecycle: useSessionLifecycleActions(),
      enabled: true, remoteWritesBlocked: false, localRunning: false,
    }));
    const stillOpen = () => {
      expect(mocks.beginPendingStatus).not.toHaveBeenCalled();
      expect(mocks.setStatus).not.toHaveBeenCalled();
      expect(mocks.navigate).not.toHaveBeenCalled();
    };
    try {
      expect(result.current.menu.onArchive()).toBe(true);
      await vi.waitFor(() => expect(mocks.preflight).toHaveBeenCalledWith('task', 'host'));
      stillOpen();
      await act(async () => { preflight.resolve(state); });
      if (scheduled || state !== 'clean') {
        expect(mocks.confirm).toHaveBeenCalledOnce();
        stillOpen();
        await act(async () => { decision.resolve(accept); });
      } else expect(mocks.confirm).not.toHaveBeenCalled();
      if (accept) {
        expect(mocks.beginPendingStatus).toHaveBeenCalledExactlyOnceWith('host', 'task', 'archived');
        expect(mocks.setStatus).toHaveBeenCalledExactlyOnceWith('task', 'archived', { kind: 'device-link', deviceId: 'host' });
        expect(mocks.navigate).toHaveBeenCalledWith('/cc-agent/new');
      } else stillOpen();
    } finally {
      unmount();
      vi.mocked(getSessionDeviceId).mockReset();
    }
  });

  it.each(['dirty', 'unknown', 'schedule'])('保留审批并在取消后允许重试 %s', async reason => {
    if (reason === 'schedule') mocks.loadSchedules.mockResolvedValue(new Map([['task', ['每日检查']]]));
    else mocks.preflight.mockResolvedValue(reason);
    mocks.confirm.mockResolvedValueOnce(false);
    const result = mount();
    const archive = () => result.current({ sessionId: 'task', session: local, action: 'archive' });
    expect(await archive()).toBeUndefined();
    expect(mocks.confirm).toHaveBeenCalledWith(expect.objectContaining({
      description: JSON.stringify({
        dirtyWorktree: reason === 'dirty',
        scheduleNames: reason === 'schedule' ? ['每日检查'] : [],
      }),
    }));
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.beginStatusTransition).not.toHaveBeenCalled();
    expect(await archive()).toBe('handled');
    expect(mocks.setStatus).toHaveBeenCalledExactlyOnceWith('task', 'archived', { kind: 'local' });
  });

  it.each(['attached', 'error', 'owner', 'running'])('预检结束后仍需核实当前状态 %s', async reason => {
    const result = mount();
    if (reason === 'attached') mocks.resolveSession.mockResolvedValue({ attached: true });
    if (reason === 'error') mocks.resolveSession.mockRejectedValue(new Error('unavailable'));
    mocks.preflight.mockImplementation(async () => {
      if (reason === 'owner') setDataOwnerGeneration('another-owner');
      if (reason === 'running') mocks.getRunningSnapshot.mockReturnValue(new Map([['task', { isRunning: true }]]));
      return 'clean';
    });
    expect(await result.current({ sessionId: 'task', session: local, action: 'archive' })).toBeUndefined();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.closeSessionQuery).not.toHaveBeenCalled();
    if (reason === 'owner') setDataOwnerGeneration(null);
  });

  it('远端接管状态不可得时拒绝，重试及恢复始终使用同一设备', async () => {
    mocks.remoteInvoke.mockResolvedValueOnce({ id: 'other', imAttached: false });
    const result = mount();
    const archive = () => result.current({ sessionId: 'task', session: remote, action: 'archive' });
    await archive();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.resolveSession).not.toHaveBeenCalled();
    expect(await archive()).toBe('handled');
    await result.current({ sessionId: 'task', session: remote, action: 'unarchive' });
    const target = { kind: 'device-link', deviceId: 'host' };
    expect(mocks.remoteInvoke).toHaveBeenCalledWith('host', 'local-db:sessions:get', ['task']);
    expect(mocks.setStatus.mock.calls).toEqual([['task', 'archived', target], ['task', 'active', target]]);
    expect(mocks.resolveStatusWriteTarget).not.toHaveBeenCalled();
  });

  it('任务状态检查目标与操作设备不同则拒绝', async () => {
    const result = mount();
    await result.current({
      sessionId: 'task', session: remote, action: 'archive', statusWriteTarget: { kind: 'local' },
    });
    expect(mocks.remoteInvoke).not.toHaveBeenCalled();
    expect(mocks.setStatus).not.toHaveBeenCalled();
  });

  it('离线归档缺少原设备快照时不使用视图中的行入队', async () => {
    mocks.deviceSessions.mockReturnValueOnce([]);
    const result = mount();
    expect(await result.current({ sessionId: 'task', session: offline, action: 'archive' })).toBeUndefined();
    expect(getOfflineInboxIntent('host', 'task')).toBeFalsy();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  });

  it('离线归档遇到自动化时保留任务，解除绑定后可排队并撤销', async () => {
    mocks.scheduleBindings.mockReturnValueOnce([{ status: 'active' }]);
    const result = mount();
    const archive = () => result.current({ sessionId: 'task', session: offline, action: 'archive' });
    expect(await archive()).toBeUndefined();
    expect(mocks.toastWarning).toHaveBeenCalledWith('ccAgent.sidebar.offlineArchive.automationNeedsOnline');
    expect(await archive()).toBe('handled');
    expect(getOfflineInboxIntent('host', 'task')?.kind).toBe('archive');
    await result.current({ sessionId: 'task', session: offline, action: 'unarchive' });
    expect(getOfflineInboxIntent('host', 'task')).toBeFalsy();
    expect(mocks.setStatus).not.toHaveBeenCalled();
    expect(mocks.remoteInvoke).not.toHaveBeenCalled();
  });
});

describe('搜索结果生命周期使用明确来源', () => {
  beforeEach(() => {
    mocks.getDevice.mockReturnValue('other-host');
    mocks.remoteRows.mockReturnValue([{ id: 'session-1', deviceLinkDeviceId: 'other-host' }]);
    mocks.localRow.mockReturnValue({ id: 'session-1' });
    mocks.makerForDevice.mockReturnValue({ closeSession: mocks.remoteClose });
  });

  it.each(['archive', 'delete'] as const)('远端 %s 不关闭或清理本机及另一设备的同 ID 任务', async action => {
    const { result } = renderHook(() => useSessionLifecycleActions());
    const target = { kind: 'device-link', deviceId: 'explicit-host' } as const;
    await act(async () => {
      await result.current.runSessionAction('session-1', action, {
        fromSearchResult: true, statusWriteTarget: target, activeSessionId: 'session-1',
      });
    });
    expect(mocks.resolveStatusWriteTarget).not.toHaveBeenCalled();
    expect(mocks.makerForDevice).toHaveBeenCalledWith('explicit-host');
    expect(mocks.remoteClose).toHaveBeenCalledWith('session-1');
    expect(mocks.setStatus).toHaveBeenCalledWith('session-1', action === 'delete' ? 'deleted' : 'archived', target);
    expect(mocks.closeSessionQuery).not.toHaveBeenCalled();
    expect(mocks.localClose).not.toHaveBeenCalled();
    expect(mocks.purgeSession).not.toHaveBeenCalled();
    expect(mocks.clearComposerDraft).not.toHaveBeenCalled();
    expect(mocks.cleanupSessionLayoutPrefs).not.toHaveBeenCalled();
    expect(mocks.cleanupSessionImages).not.toHaveBeenCalled();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.patchLocal).not.toHaveBeenCalled();
    if (action === 'delete') {
      expect(mocks.remotePatch).toHaveBeenCalledWith('explicit-host', 'session-1', { status: 'deleted' });
    }
  });

  it('缺少来源拒绝写入，本机删除只操作本机，保留同 ID 缓存', async () => {
    const { result } = renderHook(() => useSessionLifecycleActions());
    const options = { fromSearchResult: true, activeSessionId: 'session-1' };
    await act(async () => {
      await result.current.runSessionAction('session-1', 'delete', options);
      await result.current.runSessionAction('session-1', 'delete', {
        ...options, statusWriteTarget: { kind: 'local' },
      });
    });
    expect(mocks.resolveStatusWriteTarget).not.toHaveBeenCalled();
    expect(mocks.setStatus).toHaveBeenCalledOnce();
    expect(mocks.localClose).toHaveBeenCalledWith('session-1');
    expect(mocks.makerForDevice).not.toHaveBeenCalled();
    expect(mocks.clearComposerDraft).not.toHaveBeenCalled();
    expect(mocks.cleanupSessionImages).toHaveBeenCalledOnce();
    expect(mocks.navigate).not.toHaveBeenCalled();
  });
});
