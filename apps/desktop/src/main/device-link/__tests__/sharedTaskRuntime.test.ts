import { classifyAgentNetSharingError } from '../agentNetSharingDiagnostics.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type HostRecord = {
  detail: ReturnType<typeof vi.fn>;
  refresh: ReturnType<typeof vi.fn>;
  authorize: ReturnType<typeof vi.fn>;
  options: { creationState: unknown; isCurrent(): boolean; revoke(sharedTaskId: string, memberId?: string): void;
    readSession(sessionId: string): Promise<{ id: string; source?: string | null } | null> };
  restore: ReturnType<typeof vi.fn>;
  needsAuthorityRefresh: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
  closeLocallyForBoundary: ReturnType<typeof vi.fn>;
};
const state = vi.hoisted(() => ({
  logWarn: vi.fn(), accountId: 'owner', region: 'global', authenticated: true,
  session: { mode: 'cloud', dataOwnerId: 'owner', generation: 1 }, boundary: false,
  db: { client: { query: vi.fn(), exec: vi.fn() }, clientEpoch: 1 },
  hosts: [] as HostRecord[], dispatch: vi.fn(),
  captureClose: vi.fn(), close: vi.fn(), journalClose: vi.fn(), journalPrepare: vi.fn(), journalRollback: vi.fn(), journalFinalize: vi.fn(),
}));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => state.db }));
vi.mock('../../localDb/sharedTasks.js', () => ({
  createSharedTaskJournal: () => ({}),
  closeSharedTasksInJournalForSession: state.journalClose,
  prepareSharedTasksForSession: state.journalPrepare,
  rollbackPreparedSharedTasks: state.journalRollback,
  finalizePreparedSharedTasks: state.journalFinalize,
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => [state.session.mode, state.session.dataOwnerId, state.session.generation].join(':'),
  getActiveAppSession: () => ({ ...state.session }), isAppSessionBoundaryPending: () => state.boundary,
}));
vi.mock('../../authManager.js', () => ({
  getAuthState: () => ({ isAuthenticated: state.authenticated }), getCurrentUserId: () => state.accountId,
  getDeviceId: () => 'host-device', getActiveAuthRealm: () => state.region,
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ warn: state.logWarn, debug: vi.fn() }) }));
vi.mock('../sharedTaskApi.js', () => ({ sharedTaskApi: {}, captureSharedTaskBoundaryClose: state.captureClose }));
vi.mock('../sharedTaskDispatch.js', () => ({ setSharedTaskDispatchHost: state.dispatch }));
vi.mock('../sharedTaskHost.js', () => ({
  SharedTaskHost: class {
    detail = vi.fn();
    refresh = vi.fn();
    authorize = vi.fn();
    restore = vi.fn(async () => undefined);
    needsAuthorityRefresh = vi.fn(() => false);
    closeLocallyForBoundary = vi.fn(async () => ['sharedTask-a', 'sharedTask-b']);
    // The real Host disposes each existing grant through this callback.
    dispose = vi.fn(async () => { this.options.revoke('sharedTask-a'); });
    constructor(readonly options: HostRecord['options']) { state.hosts.push(this); }
  },
}));

import {
  authorizeSharedTaskTransportRequest,
  closeSharedTaskForTask,
  closeSharedTasksBeforeLogout,
  prepareSharedTaskClosureForTask,
  requireSharedTaskHost,
  requestSharedTaskAuthoritySync,
  rollbackPreparedSharedTaskClosure,
  startSharedTaskRuntime,
  stopSharedTaskRuntime,
} from '../sharedTaskRuntime';

function start() {
  const client = { crossAccountConnection() { return this; }, getConnectionEpoch: () => 1, hasServerCapability: () => true, getStatus: () => 'online', start: vi.fn(), stop: vi.fn(), revoke: vi.fn() };
  startSharedTaskRuntime({ client: client as never, revoke: client.revoke, changed: vi.fn() });
  return client;
}

beforeEach(async () => {
  await stopSharedTaskRuntime();
  vi.useFakeTimers();
  state.accountId = 'owner'; state.region = 'global'; state.authenticated = true; state.boundary = false;
  state.session = { mode: 'cloud', dataOwnerId: 'owner', generation: 1 };
  state.db = { client: { query: vi.fn(), exec: vi.fn() }, clientEpoch: 1 };
  state.hosts.length = 0; state.dispatch.mockClear();
  state.captureClose.mockReset().mockReturnValue(state.close);
  state.close.mockReset().mockResolvedValue({ status: 'closed' });
  state.journalClose.mockReset().mockResolvedValue(['sharedTask-a']);
  state.journalPrepare.mockReset().mockResolvedValue({ sessionId: 'session', marker: 1, rowIds: [7] });
  state.journalRollback.mockReset().mockResolvedValue(undefined);
  state.journalFinalize.mockReset().mockResolvedValue(undefined);
});
afterEach(async () => {
  await stopSharedTaskRuntime();
  vi.useRealTimers();
});

describe('shared runtime stable owner recommit', () => {
  it('preserves the raw task source for shared-task restoration without changing the database', async () => {
    const session = { id: 'session', title: 'Legacy Make', status: 'active', source: 'cindy-make-merge' };
    state.db.client.query.mockResolvedValue([session]);
    start();
    await expect(state.hosts[0].options.readSession('session')).resolves.toEqual(session);
    expect(state.db.client.query).toHaveBeenCalledExactlyOnceWith(
      'SELECT id, title, status, source FROM sessions WHERE id = ? LIMIT 1', ['session']);
    expect(state.db.client.exec).not.toHaveBeenCalled();
  });

  it('prepares and rolls back a terminal journal only in the captured profile database', async () => {
    const db = state.db.client;
    const prepared = await prepareSharedTaskClosureForTask('session', db);
    expect(prepared).toEqual({ sessionId: 'session', marker: 1, rowIds: [7] });
    expect(state.journalPrepare).toHaveBeenCalledWith(db, 'session');
    await rollbackPreparedSharedTaskClosure(db, prepared);
    expect(state.journalRollback).toHaveBeenCalledWith(db, prepared);
    const { finalizePreparedSharedTaskClosure } = await import('../sharedTaskRuntime');
    await finalizePreparedSharedTaskClosure(db, prepared);
    expect(state.journalFinalize).toHaveBeenCalledWith(db, prepared);

    expect(await prepareSharedTaskClosureForTask('session', {})).toBeNull();
    await rollbackPreparedSharedTaskClosure({}, prepared);
    expect(state.journalPrepare).toHaveBeenCalledOnce();
    expect(state.journalRollback).toHaveBeenCalledOnce();
  });

  it('persists terminal changes without a relay binding and closes using captured credentials', async () => {
    const db = state.db.client;
    let finish!: (ids: string[]) => void;
    state.journalClose.mockImplementation(() => new Promise<string[]>((resolve) => { finish = resolve; }));
    const pending = closeSharedTaskForTask('session', db);
    expect(state.journalClose).toHaveBeenCalledWith(db, 'session');
    expect(state.captureClose).toHaveBeenCalledWith('owner', 'global');
    expect(state.close).not.toHaveBeenCalled();
    state.accountId = 'new-owner'; state.region = 'cn';
    state.db = { client: { query: vi.fn(), exec: vi.fn() }, clientEpoch: 2 };
    finish(['sharedTask-a']);
    await pending;
    expect(state.close).toHaveBeenCalledExactlyOnceWith('sharedTask-a');
    expect(state.captureClose).toHaveBeenCalledTimes(1);
  });
  it('does not report a non-owner closure durable on disk failure', async () => {
    state.journalClose.mockRejectedValue(new Error('disk failed'));
    await expect(closeSharedTaskForTask('session', state.db.client)).rejects.toThrow('disk failed');
    expect(state.close).not.toHaveBeenCalled();
  });
  it('retains offline closure intent and ignores a different profile DB', async () => {
    state.close.mockRejectedValue(new Error('offline'));
    await expect(closeSharedTaskForTask('session', state.db.client)).resolves.toBeUndefined();
    expect(state.journalClose).toHaveBeenCalledOnce();
    await closeSharedTaskForTask('session', {});
    expect(state.journalClose).toHaveBeenCalledOnce();
  });
  it('reads the server once per start or reconnect, then only while the host needs authority', async () => {
    const relay = start();
    const host = state.hosts[0];
    const serverReads = () => host.restore.mock.calls.filter(([network]) => network).length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(serverReads()).toBe(1);
    expect(host.restore).toHaveBeenCalledTimes(13);
    host.needsAuthorityRefresh.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(35_000);
    expect(serverReads()).toBe(3);
    host.needsAuthorityRefresh.mockReturnValue(false);
    relay.getConnectionEpoch = () => 2;
    host.restore.mockRejectedValueOnce(new Error('offline'));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(serverReads()).toBe(4);
    expect(relay.start).not.toHaveBeenCalled();
    expect(relay.stop).not.toHaveBeenCalled();
    expect(relay.revoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(serverReads()).toBe(4);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(serverReads()).toBe(5);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(serverReads()).toBe(5);
    host.needsAuthorityRefresh.mockReturnValue(true);
    vi.setSystemTime(Date.now() - 3_600_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(serverReads()).toBe(6);
  });
  it('logs deduplicated sanitized warnings when authority restore fails and triggers immediate resync on demand', async () => {
    start();
    const host = state.hosts[0];
    host.needsAuthorityRefresh.mockReturnValue(true);
    host.restore.mockRejectedValue(new Error('Conflicting sharedTask revision'));
    state.logWarn.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.logWarn).toHaveBeenCalledWith('sharedTask authority refresh failed', {
      code: 'SHARED_TASK_CONFLICTING_REVISION',
    });
    state.logWarn.mockClear();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.logWarn).not.toHaveBeenCalled();
    host.restore.mockResolvedValue(undefined);
    requestSharedTaskAuthoritySync();
    await Promise.resolve();
    expect(host.restore).toHaveBeenLastCalledWith(true);
  });

  it('合并恢复期间到达的多次路由更新，并在旧请求完成后立即再读一次', async () => {
    start();
    const host = state.hosts[0];
    await vi.advanceTimersByTimeAsync(0);
    let release!: () => void;
    host.restore.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
    requestSharedTaskAuthoritySync();
    requestSharedTaskAuthoritySync();
    requestSharedTaskAuthoritySync();
    expect(host.restore).toHaveBeenCalledTimes(2);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.restore).toHaveBeenCalledTimes(3);
    expect(host.restore).toHaveBeenLastCalledWith(true);
  });
  it('reconciles profile-local terminal changes while relay is offline', async () => {
    const relay = start();
    relay.getStatus = () => 'connecting';
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.hosts[0].restore).toHaveBeenLastCalledWith(false);
  });
  it('preserves creation cleanup across same-profile rebind but not database replacement', () => {
    start();
    const original = state.hosts[0].options.creationState;
    state.session.generation++;
    requireSharedTaskHost();
    expect(state.hosts[1].options.creationState).toBe(original);
    state.db = { client: { query: vi.fn(), exec: vi.fn() }, clientEpoch: 2 };
    start();
    expect(state.hosts[2].options.creationState).not.toBe(original);
  });
  it('persists the outgoing journal before closing all shares with captured old identity', async () => {
    start();
    const outgoing = state.hosts[0];
    let finish!: () => void;
    outgoing.closeLocallyForBoundary.mockImplementation(() => new Promise<string[]>((resolve) => {
      finish = () => resolve(['sharedTask-a', 'sharedTask-b']);
    }));
    state.boundary = true;
    const closing = closeSharedTasksBeforeLogout();
    expect(state.captureClose).toHaveBeenCalledExactlyOnceWith('owner', 'global');
    expect(state.close).not.toHaveBeenCalled();
    // Another binding cannot change which host/journal this cleanup stops.
    finish();
    await closing;
    expect(outgoing.dispose).toHaveBeenCalledOnce();
    expect(state.close.mock.calls).toEqual([['sharedTask-a'], ['sharedTask-b']]);
  });
  it('keeps durable cleanup when offline or credentials are already cleared', async () => {
    start();
    state.close.mockRejectedValue(new Error('offline'));
    await expect(closeSharedTasksBeforeLogout()).resolves.toBeUndefined();
    expect(state.hosts[0].closeLocallyForBoundary).toHaveBeenCalledOnce();
    state.captureClose.mockReturnValue(null);
    state.close.mockClear();
    await closeSharedTasksBeforeLogout();
    expect(state.close).not.toHaveBeenCalled();
  });
  it('does not report logout complete or send closure before the journal is durable', async () => {
    start();
    state.hosts[0].closeLocallyForBoundary.mockRejectedValue(new Error('disk failed'));
    await expect(closeSharedTasksBeforeLogout()).rejects.toThrow('disk failed');
    expect(state.close).not.toHaveBeenCalled();
    expect(state.hosts[0].dispose).not.toHaveBeenCalled();
  });
  it('rebinds on the existing refresh tick without restarting relay or reviving old captures', async () => {
    const relay = start();
    const original = state.hosts[0];
    const oldCapture = original.options.isCurrent;
    expect(oldCapture()).toBe(true);
    state.session.generation++;
    expect(oldCapture()).toBe(false);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.hosts).toHaveLength(2);
    expect(original.dispose).toHaveBeenCalledOnce();
    expect(state.hosts[1].restore).toHaveBeenCalledOnce();
    expect(requireSharedTaskHost()).toBe(state.hosts[1]);
    expect(oldCapture()).toBe(false);
    expect(relay.start).not.toHaveBeenCalled();
    expect(relay.stop).not.toHaveBeenCalled();
    expect(relay.revoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.hosts).toHaveLength(2);
  });

  it('rebinds on demand before the next tick and restores authority into a new Host', () => {
    start();
    const original = requireSharedTaskHost();
    state.session.generation++;
    const replacement = requireSharedTaskHost();
    expect(replacement).not.toBe(original);
    expect(replacement).toBe(state.hosts[1]);
    expect(state.hosts[1].restore).toHaveBeenCalledOnce();
  });

  it.each(['boundary', 'account', 'stable-owner', 'region', 'database', 'database-epoch', 'signed-out', 'local'])(
    'never rebinds across an unresolved %s boundary', async (change) => {
      start(); state.session.generation++;
      if (change === 'boundary') state.boundary = true;
      if (change === 'account') state.accountId = 'other';
      if (change === 'stable-owner') state.session.dataOwnerId = 'other';
      if (change === 'region') state.region = 'cn';
      if (change === 'database') state.db = { ...state.db, client: { query: vi.fn(), exec: vi.fn() } };
      if (change === 'database-epoch') state.db = { ...state.db, clientEpoch: state.db.clientEpoch + 1 };
      if (change === 'signed-out') state.authenticated = false;
      if (change === 'local') state.session.mode = 'local';
      expect(() => requireSharedTaskHost()).toThrow('PRECONDITION_FAILED');
      await vi.advanceTimersByTimeAsync(10_000);
      expect(state.hosts).toHaveLength(1);
    },
  );

  it('waits for a stable same-owner boundary to finish, then rebinds', async () => {
    start(); state.session.generation++; state.boundary = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.hosts).toHaveLength(1);
    state.boundary = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(state.hosts).toHaveLength(2);
  });

  it('never reacquires a stopped relay owner on demand or by timer', async () => {
    const relay = start();
    await stopSharedTaskRuntime();
    expect(relay.revoke).toHaveBeenCalledWith('sharedTask-a', undefined);
    state.session.generation++;
    expect(() => requireSharedTaskHost()).toThrow('PRECONDITION_FAILED');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(state.hosts).toHaveLength(1);
  });
});

describe('shared transport authorization', () => {
  it('logs sanitized denial reasons and classifies sharedTask and ServerApiError failures', async () => {
    start();
    const denied = await authorizeSharedTaskTransportRequest({
      id: 'req-1',
      kind: 'shared-task',
      resourceId: 'secret-task-id',
      hostDeviceId: 'host-device',
      networkId: 'account:test',
      guestDeviceId: 'guest-device',
      guestSigningKey: 'k',
      guestTransportKey: 't',
      requestedAt: 1,
      expiresAt: 1000,
      scope: { memberId: 'member-1', guestSubject: 'guest-1', memberVersion: 1 },
    });
    expect(denied).toBe(false);
    expect(state.logWarn).toHaveBeenCalledWith('sharedTask transport authorization denied', expect.objectContaining({
      reason: 'not-admitted',
      memberVersion: 1,
    }));
    expect(JSON.stringify(state.logWarn.mock.calls)).not.toContain('secret-task-id');
    expect(classifyAgentNetSharingError(new Error('Conflicting sharedTask revision'))).toEqual({
      code: 'SHARED_TASK_CONFLICTING_REVISION',
    });
    expect(classifyAgentNetSharingError(Object.assign(new Error('请求失败 (503)'), { code: 'SERVER_ERROR', statusCode: 503 }))).toEqual({
      code: 'SERVER_ERROR',
      status: 503,
    });
    expect(classifyAgentNetSharingError(Object.assign(new Error('Shared task service unreachable'), { code: 'DEVICE_LINK_NOT_CONNECTED' }))).toEqual({
      code: 'DEVICE_LINK_NOT_CONNECTED',
    });
  });

  it('只接受刷新后仍符合会话、成员、代次和设备授权的来宾', async () => {
    start();
    const host = state.hosts[0];
    const req = {
      id: 'request', kind: 'shared-task' as const, resourceId: 'task', hostDeviceId: 'host-device',
      networkId: 'account:test', guestDeviceId: 'guest-device', guestSigningKey: 'k', guestTransportKey: 't',
      requestedAt: 1, expiresAt: 1000, scope: { memberId: 'member', guestSubject: 'guest', memberVersion: 2 },
    };
    host.detail.mockReturnValue({
      hostDeviceId: 'host-device', sessionId: 'session',
      guests: [{ memberId: 'member', accountId: 'guest', version: 2, deviceIds: ['guest-device'] }],
    });
    host.authorize.mockReturnValue({ allowed: true });
    expect(await authorizeSharedTaskTransportRequest(req)).toBe(true);
    expect(host.authorize).toHaveBeenCalledWith('task', { accountId: 'guest', deviceId: 'guest-device' }, 'session', 'history.read');
    expect(await authorizeSharedTaskTransportRequest({ ...req, guestDeviceId: 'other' })).toBe(false);
    expect(await authorizeSharedTaskTransportRequest({ ...req, scope: { ...req.scope, memberVersion: 1 } })).toBe(false);
    host.refresh.mockImplementationOnce(async () => { state.boundary = true; });
    expect(await authorizeSharedTaskTransportRequest(req)).toBe(false);
    expect(host.authorize).toHaveBeenCalledTimes(1);
  });
});
