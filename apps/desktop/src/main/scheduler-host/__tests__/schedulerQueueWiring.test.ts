import type { FireContext, Schedule, ScheduleRunner } from '@cindy/maker-scheduler';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MakerScheduleRunnerDeps } from '../runner';
import type { StartSchedulerDeps } from '../index';

const mocks = vi.hoisted(() => ({
  runner: null as ScheduleRunner | null,
  fireAgent: vi.fn(async () => ({ sessionId: 'agent' })),
  fireScript: vi.fn(async () => ({ sessionId: 'script' })),
  lease: vi.fn(),
  notify: vi.fn(),
  restore: vi.fn<(sessionId: string) => Promise<boolean>>(),
  quotaWait: vi.fn<(scheduleId: string) => Promise<string | null>>(),
  runnerDeps: null as MakerScheduleRunnerDeps | null,
}));

// 保留真正的 startScheduler 装配，只隔离 Electron、持久化和后台服务。
vi.mock('electron', () => ({ app: { isPackaged: true } }));
vi.mock('@cindy/maker-scheduler', () => ({ Scheduler: class {
  constructor({ runner }: { runner: ScheduleRunner }) { mocks.runner = runner; }
  isRunAbandoned() { return false; }
  async start() {}
  async stop() {}
} }));
vi.mock('../../localDb/dialogueWorkspace', () => ({ dialogueWorkspaceRoots: () => [] }));
vi.mock('../../localDb/schema.js', () => ({ sessions: {} }));
vi.mock('../../localDb/client/current', () => ({ getDbClient: vi.fn() }));
vi.mock('../../maker-ipc/scheduledModelSelection', () => ({ assertScheduledHarnessSupported: vi.fn() }));
vi.mock('../../device-link/pluginAutomationHost.desktop.js', () => ({ pluginAutomationAccount: () => ({ run: mocks.lease }) }));
vi.mock('../../maker-host/model-route-guard-live.js', () => ({
  resolveDefaultScheduleRoute: vi.fn(), resolveRouteCopyCapabilities: vi.fn(),
  resolveScheduledModelSelectionLive: vi.fn(), verdictForModelRoute: vi.fn(),
}));
vi.mock('../../agent-island/service.js', () => ({ getAgentIslandService: () => null }));
vi.mock('../../notificationService.js', () => ({ getDesktopNotificationsEnabled: () => false }));
vi.mock('../../maker-ipc/register.js', () => ({
  ensureSchedulerQueueRestored: mocks.restore,
  findSchedulerUsageLimitWait: mocks.quotaWait,
  applyPiImModelSelectionUnderLock: vi.fn(), acquirePendingAgentSwitchForDirectSend: vi.fn(),
  preserveScheduledModelPreferencesUnderLock: vi.fn(), recordDispatchedModel: vi.fn(),
  broadcastSessionCreated: vi.fn(), cancelSchedulerAutoResume: vi.fn(),
  enqueueSchedulerPrompt: vi.fn(), hasQueuedSchedulerPrompt: vi.fn(),
  isSchedulerAutoResumePending: vi.fn(), isSchedulerPromptTracked: vi.fn(),
  isSchedulerTargetSessionBusy: vi.fn(), onSchedulerAutoResumeFailed: vi.fn(),
  removeQueuedSchedulerPrompt: vi.fn(),
}));
vi.mock('../storage', () => ({ DrizzleScheduleStorage: class {
  async deleteOrphanRuns() { return 0; }
} }));
vi.mock('../project-automation-loader', () => ({ ProjectAutomationLoader: class {
  async reconcileAll() {}
} }));
vi.mock('../runner', () => ({ MakerScheduleRunner: class {
  fire = mocks.fireAgent;
  constructor(deps: MakerScheduleRunnerDeps) { mocks.runnerDeps = deps; }
  attachScheduler() {}
} }));
vi.mock('../../localDb/ipc/messages.js', () => ({ listMessagesForAgentHandoff: vi.fn() }));
vi.mock('../../messagePersistBroadcaster.js', () => ({ drainPersistQueue: vi.fn() }));
vi.mock('../script-runner', () => ({ ScriptScheduleRunner: class { fire = mocks.fireScript; attachScheduler() {} } }));
vi.mock('../script-capability-broker', () => ({ SchedulerScriptCapabilityBroker: class {} }));
vi.mock('../notifier', () => ({ DesktopNotifier: class { notify = mocks.notify; } }));
vi.mock('../../im/feishu/notificationOrigin', () => ({ sendFeishuSessionNotification: vi.fn() }));
vi.mock('../../wecomGroupNotification', () => ({ wecomGroupNotificationService: {} }));
vi.mock('../../routines/service.js', () => ({ getRoutineEngine: async () => null, stopRoutines: async () => {} }));

import { resetScheduler, startScheduler } from '../index';

afterEach(async () => {
  await resetScheduler();
  mocks.restore.mockReset();
  mocks.quotaWait.mockReset();
  mocks.runnerDeps = null;
  mocks.runner = null;
  vi.clearAllMocks();
});

describe('scheduler queue wiring', () => {
  it.each([true, false])('passes queue restoration and its %s result through the desktop startup', async (restored) => {
    mocks.restore.mockResolvedValue(restored);
    await startScheduler({
      maker: {} as StartSchedulerDeps['maker'],
      getDb: vi.fn(), getMainWindow: () => null,
      feishuIm: {} as StartSchedulerDeps['feishuIm'], logger: {},
    });

    const restore = mocks.runnerDeps?.schedulerQueue?.ensureQueueRestored;
    expect(restore).toBe(mocks.restore);
    await expect(restore!('restored-session')).resolves.toBe(restored);
    expect(mocks.restore).toHaveBeenCalledExactlyOnceWith('restored-session');
    // Production startup must retain schedule-wide quota deduplication, including fresh-session fires.
    mocks.quotaWait.mockResolvedValue('old-quota-session');
    await expect(mocks.runnerDeps?.findUsageLimitWait?.('schedule')).resolves.toBe('old-quota-session');
    expect(mocks.quotaWait).toHaveBeenCalledExactlyOnceWith('schedule');
  });
});

describe('plugin pre-run checks in the actual scheduler startup', () => {
  const task = { id: 'test-task', name: 'Preview', prompt: 'check',
    preRunPlugin: { pluginId: 'notes', onFailure: 'block' } } as Schedule;
  const context = (signal = new AbortController().signal) => ({
    runId: 'run', firedAt: 1, signal, onRunnerNotified: vi.fn(),
  }) as FireContext;
  async function start(screenControlPoint: StartSchedulerDeps['screenControlPoint']) {
    await startScheduler({
      maker: {} as StartSchedulerDeps['maker'], getDb: vi.fn(), getMainWindow: () => null,
      feishuIm: {} as StartSchedulerDeps['feishuIm'], logger: {}, screenControlPoint,
    });
    if (!mocks.runner) throw new Error('runner not registered');
    return mocks.runner;
  }

  it('checks the host lease before invoking an authorized plugin and releases it on a skip', async () => {
    const screen = vi.fn(async () => ({ action: 'skip' as const, ghostId: 'notes', ghostName: 'Notes',
      reason: 'idle', failure: false }));
    const runner = await start(screen);
    const bound = { ...task, primaryHostKey: 'public/notes' };
    mocks.lease.mockResolvedValueOnce({ granted: false });
    expect(await runner.fire(bound, context())).toMatchObject({ skipped: true });
    expect(screen).not.toHaveBeenCalled();
    mocks.lease.mockResolvedValueOnce({ granted: true, validForMs: 90000 }).mockResolvedValueOnce({});
    expect(await runner.fire(bound, context())).toMatchObject({ skipped: true, preRunCheckSucceeded: true });
    expect(screen).toHaveBeenCalledOnce();
    expect(mocks.lease.mock.calls.map(call => call[0])).toEqual(['acquire', 'acquire', 'release']);
    expect(mocks.fireAgent).not.toHaveBeenCalled();
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it('a block notifies once, a cancellation never notifies, and ordinary or allowed work still runs', async () => {
    const stop = new AbortController();
    const screen = vi.fn<NonNullable<StartSchedulerDeps['screenControlPoint']>>()
      .mockResolvedValueOnce({ action: 'block', ghostId: 'notes', ghostName: 'Notes', reason: 'stopped', failure: false })
      .mockImplementationOnce(async () => { stop.abort(); return { action: 'allow' }; })
      .mockResolvedValueOnce({ action: 'allow' });
    const runner = await start(screen);
    const failed = context();
    await expect(runner.fire(task, failed)).rejects.toThrow('stopped');
    expect(failed.onRunnerNotified).toHaveBeenCalledExactlyOnceWith('failure');
    await expect(runner.fire(task, context(stop.signal))).rejects.toMatchObject({ name: 'AbortError' });
    expect(mocks.notify).toHaveBeenCalledOnce();
    expect(mocks.fireAgent).not.toHaveBeenCalled();
    expect(await runner.fire({ ...task, preRunPlugin: undefined }, context())).toMatchObject({ sessionId: 'agent' });
    expect(await runner.fire({ ...task, executionMode: 'script' }, context())).toMatchObject({ sessionId: 'script' });
    expect(screen).toHaveBeenCalledTimes(3);
    expect(mocks.fireAgent).toHaveBeenCalledOnce();
    expect(mocks.fireScript).toHaveBeenCalledOnce();
  });
});
