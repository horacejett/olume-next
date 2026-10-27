import type { RoutineEngine } from '@cindy/maker-scheduler';
import { afterEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => {
  const createRuntime = () => ({
    start: vi.fn(async () => {}),
    stop: vi.fn(),
    ensureBot: vi.fn<(botId: string) => Promise<void>>(async () => {}),
  });
  return {
    scope: 'owner-a',
    boundaryPending: false,
    active: null as { scope: string; engine: RoutineEngine; runtime: ReturnType<typeof createRuntime> } | null,
    createRuntime,
  };
});

vi.mock('electron', () => ({ app: { isPackaged: true }, BrowserWindow: { getAllWindows: () => [] }, ipcMain: { handle: vi.fn() } }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => mock.scope,
  getActiveAppSession: () => ({ dataOwnerId: mock.scope }),
  isAppSessionBoundaryPending: () => mock.boundaryPending,
  ownerScopedUserDataPath: () => '/mock/account/routines',
}));
vi.mock('../../routines/store.js', () => ({
  RoutineFileStore: class {
    async load() { return null; }
    async save() {}
  },
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }) }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: vi.fn() }));
vi.mock('../../utils/ipcValidate.js', () => ({ throwIpcError: vi.fn() }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => null }));
vi.mock('../../device-link/broadcast-tap.js', () => ({ tapWindowBroadcast: vi.fn(), getSafeDataOwnerPushStamp: vi.fn() }));
vi.mock('../../agent-island/service.js', () => ({ getAgentIslandService: () => null }));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseDeviceLink: false }) }));
vi.mock('../../device-link/index.js', () => ({ getMobileNotifyGeneration: vi.fn(), remoteBackgroundInvoke: vi.fn(), sendMobileSessionNotify: vi.fn() }));
vi.mock('../../device-link/ipc.js', () => ({ defaultDeps: vi.fn(), handleListDevices: vi.fn() }));
vi.mock('../../maker-host/bot-autonomy-settings-store.js', () => ({ readBotAutonomySettingsOverride: vi.fn() }));
vi.mock('../../maker-ipc/botWorkbenchAutonomyBridge.js', () => ({ registerBotAutonomyReader: vi.fn() }));
vi.mock('../../notificationService.js', () => ({ getDesktopNotificationsEnabled: () => false, showDesktopSessionEvent: vi.fn() }));
vi.mock('../../usage/peerUsageSync.js', () => ({ mayServeBackgroundRead: vi.fn() }));
vi.mock('../hostData.js', () => ({ readInterruptedSessionMetas: vi.fn(), readLocalSessionMetas: vi.fn(), readTaskOwnership: vi.fn(), toRemoteTargets: vi.fn() }));
vi.mock('../hub.js', () => ({
  configureBotAutonomyHost: vi.fn(),
  currentFollowUpEvents: vi.fn(),
  getActiveBotAutonomy: () => mock.active,
  getBotAutonomyHostDeps: () => ({}),
  scopeIsCurrent: (scope: string) => !mock.boundaryPending && mock.scope === scope,
  setActiveBotAutonomy: (active: typeof mock.active) => { mock.active = active; },
}));
vi.mock('../runtime.js', () => ({ BotAutonomyRuntime: class { constructor() { return mock.createRuntime(); } } }));

import { getRoutineEngine, stopRoutines, updateBotRoutineLifecycle } from '../../routines/service.js';
import { initBotAutonomy } from '../service.js';

initBotAutonomy();

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

afterEach(async () => {
  await stopRoutines();
  vi.restoreAllMocks();
  mock.scope = 'owner-a';
  mock.boundaryPending = false;
});

it('通过实际恢复监听器只通知当前账号的自主跟进运行体', async () => {
  await getRoutineEngine();
  const runtime = mock.active!.runtime;
  await updateBotRoutineLifecycle('shared-bot', 'resume');
  expect(runtime.ensureBot).toHaveBeenCalledExactlyOnceWith('shared-bot');
});

it.each(['切换中', '新账号已就绪'] as const)('旧账号恢复返回时%s，不通知自主跟进运行体', async (stage) => {
  const engine = await getRoutineEngine();
  const oldRuntime = mock.active!.runtime;
  const committed = deferred();
  const returned = deferred();
  const setBotPaused = engine.setBotPaused.bind(engine);
  vi.spyOn(engine, 'setBotPaused').mockImplementationOnce(async (botId, paused) => {
    await setBotPaused(botId, paused);
    committed.resolve();
    // 写入已收口，单独控制调用方收到返回的时点；不替换通知函数或恢复监听器。
    await returned.promise;
  });
  const pending = updateBotRoutineLifecycle('shared-bot', 'resume');
  const rejected = expect(pending).rejects.toThrow('Routine account is no longer active');
  try {
    await committed.promise;
    mock.boundaryPending = true;
    if (stage === '新账号已就绪') {
      await stopRoutines();
      expect(oldRuntime.stop).toHaveBeenCalledOnce();
      expect(mock.active).toBeNull();
      mock.scope = 'owner-b';
      mock.boundaryPending = false;
      const replacement = await getRoutineEngine();
      expect(replacement).not.toBe(engine);
      expect(mock.active).toMatchObject({ scope: 'owner-b', engine: replacement });
    }
    const currentRuntime = mock.active!.runtime;
    returned.resolve();
    await rejected;
    expect(oldRuntime.ensureBot).not.toHaveBeenCalled();
    expect(currentRuntime.ensureBot).not.toHaveBeenCalled();
    if (stage === '新账号已就绪') {
      await updateBotRoutineLifecycle('shared-bot', 'resume');
      expect(currentRuntime.ensureBot).toHaveBeenCalledExactlyOnceWith('shared-bot');
    }
  } finally {
    returned.resolve();
    await pending.catch(() => {});
  }
});
