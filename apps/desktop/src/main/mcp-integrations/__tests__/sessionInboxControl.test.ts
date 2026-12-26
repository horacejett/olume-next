/**
 * 集成测试。本地工具原测只替换回调，无法发现 Host 漏接线、授权变更或写错账号。
 * 最小输入为一条调用任务、一个置顶任务和一个普通任务。用真实 MCP 内存传输与 SQLite，
 * 只替换桌面窗口、设备目录、运行时状态和外部副作用。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AsyncLocalStorage } from 'node:async_hooks';
import * as current from '../../localDb/client/current.js';
import { DispatchTestRelay, makeDispatchTestClient } from '../../device-link/__tests__/dispatchTestRelay.js';
import { registerSessionIpc } from '../../localDb/ipc/sessions.js';
import { completeRemoteInboxOnDesktop } from '../../localDb/completeSessions.desktop.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createTaskInboxFixture } from '../../localDb/__tests__/taskInboxFixture.js';
import { createDbClientForHandle } from '../../localDb/client/createDbClientForHandle.js';
import { clearCurrentDbClient, getDbClient, setCurrentDbClient } from '../../localDb/client/current.js';
import { setSessionWorktreeRecycle } from '../../localDb/ipc/sessions.js';
import { setSessionRouteLockImplementation } from '../../localDb/sessionRouteLock.js';
import { DrizzleScheduleStorage } from '../../scheduler-host/storage.js';
import { createDesktopMcpProviders } from '../mcp-providers.js';

const state = vi.hoisted(() => ({
  self: 'self', epoch: 0, stale: false, partial: false, enabled: true, online: true,
  permission: true, root: '', owner: 'user', input: 'request-1', busy: '', instance: 'live', guest: false, ready: true, canUse: true,
  open: vi.fn((id: string, guard: () => void): boolean => { guard(); return id !== '' && state.ready; }),
  shared: '', send: vi.fn(), scheduleChanged: vi.fn(), waitForError: vi.fn(async () => undefined),
  list: vi.fn(async () => ({
    devices: [
      { deviceId: 'mac', name: '工作电脑', platform: 'darwin', appVersion: null, lastSeenAt: null,
        online: state.online, busy: false, remoteControlEnabled: state.enabled, controlEnabled: true, isSelf: false },
    ],
    partial: state.partial, stale: state.stale,
  })),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
  powerSaveBlocker: { start: () => 0, stop: vi.fn(), isStarted: () => false },
  app: { getPath: () => state.root, getVersion: () => '1.0.0', getAppPath: () => state.root }, BrowserWindow: { getAllWindows: () => [] },
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => state.owner, isAppSessionBoundaryPending: () => false,
  getActiveAppSession: () => ({ mode: 'local', dataOwnerId: state.owner, generation: 1 }),
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: state.owner, ownerGeneration: 1 }),
  ownerScopedUserDataPath: () => state.root,
}));
vi.mock('../../appCapabilities.js', () => ({ getAppCapabilities: () => ({ canUseDeviceLink: state.canUse }) }));
vi.mock('../../maker-ipc/register.js', () => ({
  tryGetOrcaCollabService: () => null, isSessionInTurn: (id: string) => state.busy === id,
  isSessionTurnPendingCompletion: () => false, isActiveInputAccountScoped: () => !state.guest,
  getSessionInputProvenance: () => ({ executing: true, input: { clientId: state.input } }),
  getTaskActionInputState: () => ({
    key: state.input, ownerInput: true, boundary: state.instance, guestInput: state.guest,
    permission: state.permission ? { permissionMode: 'ask', planModeEnabled: false, isCurrent: () => state.permission } : null,
  }),
  getTaskActionSession: (id: string) => id === 'caller'
    ? { instanceId: state.instance, getCurrentTurnOrigin: () => null, listBackgroundTasks: () => [], isTurnRunning: () => true }
    : undefined,
  confirmTaskAction: vi.fn(async () => false),
}));
vi.mock('../../maker-host/plugins/builtin-plugins.js', () => ({
  BUILTIN_LIZI_MCP_IDS: ['cindy_helper'], pluginIdForProviderName: (name: string) => name,
}));
vi.mock('../../maker-host/index.js', () => ({
  getPluginRegistry: () => ({ isEnabled: () => true }), getMakerIfReady: () => null,
}));
vi.mock('../../device-link/sharedTaskDispatch.js', async original => ({
  ...await original<typeof import('../../device-link/sharedTaskDispatch.js')>(),
  isSessionSharedTaskActive: (id: string) => id === state.shared,
}));
const settings = vi.hoisted(() => ({ remoteControlEnabled: true, revokedControllers: [] as string[] }));
vi.mock('../../device-link/settings-store.js', () => ({ readDeviceLinkSettings: () => settings }));
vi.mock('../../device-link/sharedTaskRuntime.js', () => ({ closeSharedTaskForTask: vi.fn() }));
vi.mock('../../im/index.js', () => ({ feishuIm: {} }));
vi.mock('../../scheduler-host/index.js', () => ({ getScheduler: () => null, getScheduleStorageIfInitialized: () => storage }));
vi.mock('../../maker-ipc/schedule.js', () => ({ broadcastSchedulerChanged: state.scheduleChanged }));
vi.mock('../../appBadgeService.js', () => ({ clearSessionAttention: vi.fn() }));
vi.mock('../../localDb/ipc/messages.js', () => ({ broadcastMessageRow: state.send }));
vi.mock('../../messagePersistBroadcaster.js', () => ({ whenTurnErrorPersisted: state.waitForError }));
vi.mock('../../localDb/agentIslandSessionPatch.js', () => ({ notifyAgentIslandSessionPatch: vi.fn() }));
vi.mock('../../localDb/toolResultCompaction.js', () => ({ compactSessionToolResultsBestEffort: vi.fn() }));
vi.mock('../../localDb/provisionalSessions.js', () => ({ isProvisionalSession: () => false, configureProvisionalSessions: vi.fn() }));
vi.mock('../../cindy-brain/index.js', () => ({ notifyGhostSessionEvent: vi.fn(), isGhostAvailableForActiveSession: () => false }));
vi.mock('../../deepLink.js', async original => ({
  ...await original<typeof import('../../deepLink.js')>(), openReadyMainWindowSession: state.open,
}));
vi.mock('../../authManager.js', () => ({ getDeviceId: () => 'self', getAccessToken: vi.fn(), refresh: vi.fn() }));
vi.mock('../../peer-inbox/peerInboxCaller.desktop.js', () => ({ createDesktopPeerProvider: () => ({ name: 'peer' }) }));
vi.mock('../ghost.js', () => ({ authorizeDesktopSessionPath: vi.fn(), getCindyGhostsMcpDeps: vi.fn() }));
vi.mock('../cindyProxyMedia.js', () => ({ getCindyProxyMediaService: () => ({ mcp: {} }) }));
vi.mock('../../maker-host/lsp-mode-store.js', () => ({ readLspModeSettings: () => ({ enabled: true }) }));

vi.mock('@cindy/maker-core', () => ({ parseBotMemoryScopeKey: () => null }));
vi.mock('../../localDb/sessionOpening.js', () => ({}));
vi.mock('../../localDb/index.js', () => ({}));
vi.mock('../../localDb/chatHistoryReader.js', () => ({ getMessagesForHistory: vi.fn() }));
vi.mock('../../localDb/chatHistorySearch.js', () => ({}));
vi.mock('../../agent-island/service.js', () => ({ getAgentIslandService: () => null }));

// 隔离真实设备控制端、BOT 管理及 IM 出站依赖。收件箱使用真实 provider、鉴权、IPC 写入和 SQLite。
vi.mock('../../im/shared/botImConnectionRuntime.js', () => ({ getBotFeishuTransport: vi.fn() }));
vi.mock('../imOutboundAdapters.js', () => ({}));
vi.mock('../imOutboundPersonal.desktop.js', () => ({}));
vi.mock('../../../../../../packages/lizi-mcps/src/browser/index.js', () => ({}));
vi.mock('../../im/wecom/pdfDelivery.js', () => ({ captureWecomPdfSender: () => undefined }));
const guardedOutboundFetch = vi.hoisted(() => vi.fn());
vi.mock('../../maker-host/outbound-fetch.js', () => ({ outboundFetch: vi.fn(), guardedOutboundFetch }));
vi.mock('../../cindy-make/manager.js', () => ({}));
vi.mock('../../cindy-make/taskManagement.js', () => ({}));
vi.mock('../../maker-ipc/botTodoAccess.js', () => ({}));
vi.mock('../taskDigestHost.js', () => ({
  createDesktopTaskDigestDeps: () => ({}), createRemoteWorkbenchMessageReader: vi.fn(),
}));
vi.mock('../groupHistoryMcpServer.js', () => ({}));
vi.mock('../telegramBotMcpServer.js', () => ({}));
vi.mock('cindy-tools', () => ({}));
vi.mock('../computer.js', () => ({ getComputerMcpDeps: () => ({}) }));
vi.mock('../../im/shared/inboundFileStaging.js', () => ({}));
vi.mock('../../plugin-market/service.js', () => ({}));
vi.mock('../../localDb/ipc/sessionSourceGuard.js', () => ({}));
vi.mock('../../localDb/ipc/subagentRuns.js', () => ({}));
vi.mock('../browser.js', () => ({ getBrowserMcpDeps: () => ({}) }));
vi.mock('../../localDb/ipc/bots.js', () => ({}));
vi.mock('../../agent-app-update/index.js', () => ({ createAgentAppUpdateCallbacks: () => undefined }));
vi.mock('../../github-issue/index.js', () => ({}));
vi.mock('../../maker-host/session-model-interface.js', () => ({}));
vi.mock('../../maker-host/grok-device-login-service.js', () => ({}));
vi.mock('../../learn-host/index.js', () => ({}));
vi.mock('../../skillhub/agentTools.js', () => ({ createSkillhubAgentTools: () => undefined }));

let storage: DrizzleScheduleStorage | null;
let raw: ReturnType<typeof createTaskInboxFixture>;
let client: Client;
let server: McpServer;
const invokeRemote = vi.fn();
const ensureRemoteInboxLink = vi.fn(async (_dst: string, preSend: () => void) => { preSend(); });
const recycle = vi.fn(async () => undefined);

beforeEach(async () => {
  vi.clearAllMocks();
  invokeRemote.mockReset();
  ensureRemoteInboxLink.mockReset();
  Object.assign(state, {
    self: 'self', epoch: 0, stale: false, partial: false, enabled: true, online: true,
    root: mkdtempSync(path.join(tmpdir(), 'olume-inbox-')), owner: 'user', input: 'request-1',
    permission: true, busy: '', instance: 'live', guest: false, ready: true, canUse: true, shared: '',
  });
  storage = null;
  raw = createTaskInboxFixture();
  raw.exec(`
    CREATE UNIQUE INDEX shared_task_events_revision_idx ON shared_task_events (shared_task_id, kind, revision);
    INSERT INTO sessions (id, title, source, status, created_at, updated_at, last_activity_at, pinned_at)
    VALUES ('caller', '调用者', 'desktop', 'active', 1, 1, 1, NULL),
           ('target', '  核对清单  ', 'desktop', 'active', 2, 2, 2, NULL),
           ('pin', '置顶', 'desktop', 'active', 3, 3, 3, 3),
           ('rest', '待处理', 'desktop', 'active', 4, 4, 4, NULL);
  `);
  setCurrentDbClient(createDbClientForHandle({ db: raw }), state.owner);
  setSessionWorktreeRecycle(recycle);
  const providers = createDesktopMcpProviders({
    botCapabilities: { list: vi.fn(), select: vi.fn() },
    getMakerMemoryManager: vi.fn(), lspPool: {} as never,
    pluginRegistry: { isEnabled: () => true, getPlugins: () => [] } as never,
    machineDirectory: { listDeviceDirectory: state.list }, invokeRemote, ensureRemoteInboxLink,
    historyRemote: {
      getLocalDeviceId: () => state.self, listDevices: vi.fn(), query: vi.fn(),
      captureAccess: () => {
        const owner = state.owner;
        return () => { if (owner !== state.owner) throw new Error('Account changed'); };
      },
    },
    captureRemoteControlTargetAccess: () => {
      const epoch = state.epoch;
      return () => { if (epoch !== state.epoch) throw new Error('Device changed'); };
    },
    isCurrentLocalSessionInstance: (id, instance) => id === 'caller' && instance === state.instance,
  });
  const config = providers.find(p => p.name === 'cindy_helper')?.toClaudeSdkConfig({
    sessionId: 'caller', sessionInstanceId: 'live', agentKind: 'claude-code', workingDir: '/repo',
  });
  if (!config || typeof config !== 'object' || !('instance' in config) || !(config.instance instanceof McpServer)) {
    throw new Error('未挂载 cindy_helper');
  }
  server = config.instance;
  const [ct, st] = InMemoryTransport.createLinkedPair();
  client = new Client({ name: 'inbox-desktop', version: '1' });
  await Promise.all([server.connect(st), client.connect(ct)]);
});
afterEach(async () => {
  await client?.close();
  await server?.close();
  setSessionRouteLockImplementation(null);
  setSessionWorktreeRecycle(null);
  clearCurrentDbClient();
  if (raw?.open) raw.close();
  if (state.root) rmSync(state.root, { recursive: true, force: true });
  expect(guardedOutboundFetch).not.toHaveBeenCalled();
});

async function call(name: string, args: Record<string, unknown> = {}) {
  const result = await client.callTool({ name: 'call_tool', arguments: { name, args } });
  if (!Array.isArray(result.content) || typeof result.content[0]?.text !== 'string') throw new Error('未返回结果');
  return JSON.parse(result.content[0].text) as Record<string, unknown>;
}
const complete = (...ids: string[]) => call('complete_sessions', { session_ids: ids });
const open = (session_id: string) => call('open_session', { session_id });
const status = (id: string) => raw.prepare('SELECT status, inbox_handled_at FROM sessions WHERE id = ?').get(id);

describe('桌面收件箱实际入口', () => {
  it('只读设备目录保留来源和降级状态，关闭跨机能力时只显示本机', async () => {
    state.partial = state.stale = true;
    expect(await call('host_devices')).toMatchObject({
      ok: true, partial: true, stale: true, crossDeviceAvailable: true,
      devices: [{ deviceId: 'local' }, { deviceId: 'mac', online: true, available: true }],
    });
    state.canUse = false;
    expect(await call('host_devices')).toMatchObject({ crossDeviceAvailable: false, devices: [{ deviceId: 'local' }] });
    expect(state.list).toHaveBeenCalledTimes(1);
  });

  it('本机打开不改状态，窗口未就绪不宣称成功', async () => {
    expect(await open('local::target')).toMatchObject({ ok: true, opened: true, session_id: 'target', title: '核对清单' });
    expect(state.open).toHaveBeenCalledWith('target', expect.any(Function));
    state.ready = false;
    expect(await open('target')).toMatchObject({ errorCode: 'HOST_NOT_READY' });
    expect(status('target')).toEqual({ status: 'active', inbox_handled_at: null });
  });

  it('设备目录或授权不可用时拒绝远端同名目标，不回退本机', async () => {
    state.canUse = false;
    expect(await open('mac::target')).toMatchObject({ errorCode: 'REMOTE_UNSUPPORTED' });
    expect(await complete('mac::target', 'mac::rest')).toMatchObject({
      errorCode: 'REMOTE_UNSUPPORTED', data: { changed: [], failed_session_id: 'mac::target', remaining_session_ids: ['mac::rest'] },
    });
    expect(state.open).not.toHaveBeenCalled();
    expect(invokeRemote).not.toHaveBeenCalled();
    expect(recycle).not.toHaveBeenCalled();
    expect(status('target')).toMatchObject({ status: 'active' });
  });

  it.each([
    { stale: true }, { partial: true }, { enabled: false }, { online: false },
    { self: 'mac' }, { self: '' }, { guest: true },
  ])('禁止通过不可用设备或调用来源操作任务 %j', async patch => {
    Object.assign(state, patch);
    expect(await open('mac::target')).toMatchObject({ ok: false });
    expect(await complete('mac::target')).toMatchObject({ ok: false });
    expect(ensureRemoteInboxLink).not.toHaveBeenCalled();
    expect(invokeRemote).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
    expect(status('target')).toMatchObject({ status: 'active' });
  });

  it('禁止未知设备、跨设备混批及嵌套范围', async () => {
    for (const id of ['all::target', 'other::target', 'mac::local::target']) {
      expect(await open(id)).toMatchObject({ ok: false });
    }
    expect(await complete('mac::target', 'rest')).toMatchObject({ ok: false });
    expect(invokeRemote).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
    expect(status('rest')).toMatchObject({ status: 'active' });
  });

  const remoteRow = { id: 'target', deviceId: 'mac', status: 'active', source: 'desktop', title: '远端' };
  it('同账号按来源设备打开、完成，远端任务身份与本机同名任务隔离', async () => {
    state.shared = 'target';
    invokeRemote.mockResolvedValueOnce({ ok: true, result: remoteRow });
    expect(await open('mac::target')).toMatchObject({
      ok: true, opened: true, session_id: 'mac::target', title: '远端', sessionUrl: 'olume-next://session/target?device=mac',
    });
    expect(invokeRemote).toHaveBeenCalledWith('mac', 'local-db:sessions:get', ['target', { openInbox: true }], expect.any(Object));
    expect(state.open).toHaveBeenCalledWith('target', expect.any(Function), 'mac');
    invokeRemote.mockResolvedValueOnce({ ok: true, result: { ok: true, changed: [{ sessionId: 'target', mode: 'archived' }] } });
    expect(await complete('mac::target')).toMatchObject({
      ok: true, changed: [{ session_id: 'mac::target', mode: 'archived' }],
    });
    expect(invokeRemote).toHaveBeenLastCalledWith('mac', 'local-db:sessions:patch-meta',
      ['target', { completeInbox: true }], expect.any(Object));
    expect(status('target')).toMatchObject({ status: 'active' });
    expect(recycle).not.toHaveBeenCalled();
  });

  it.each([
    { id: 'elsewhere' }, { deviceId: undefined }, { deviceId: 'other' }, { hiddenAt: 1 }, { source: 'shared' },
    { source: 'review' }, { agentKind: 'acp' }, { orcaRole: 'worker' }, { agentDeviceId: 'another' }, { status: 'deleted' },
  ])('打开前拒绝不可见或来源不符的回执 %j', async patch => {
    invokeRemote.mockResolvedValueOnce({ ok: true, result: { ...remoteRow, ...patch } });
    expect(await open('mac::target')).toMatchObject({ ok: false });
    expect(state.open).not.toHaveBeenCalled();
  });

  it.each([{ epoch: 1 }, { input: 'next' }, { owner: 'other' }, { instance: 'replaced' }, { canUse: false }])(
    '打开等待期间复验调用来源和设备 %j', async patch => {
      invokeRemote.mockImplementationOnce(async () => {
        Object.assign(state, patch);
        return { ok: true, result: remoteRow };
      });
      expect(await open('mac::target')).toMatchObject({ ok: false });
      expect(invokeRemote).toHaveBeenCalledOnce();
      expect(state.open).not.toHaveBeenCalled();
    },
  );

  it('远端拒绝读取不泄露错误原文，也不提示写入可能生效', async () => {
    invokeRemote.mockResolvedValueOnce({ ok: false, error: { code: 'IPC_ERROR', message: '内部任务信息' } });
    const result = await open('mac::target');
    expect(result).toMatchObject({ ok: false, errorCode: 'REMOTE_UNAVAILABLE' });
    expect(JSON.stringify(result)).not.toContain('内部任务信息');
    expect(state.open).not.toHaveBeenCalled();
  });

  it('外层设备与任务来源矛盾时，不能按内层结果导航', async () => {
    invokeRemote.mockResolvedValueOnce({ ok: true, deviceId: 'different', result: remoteRow });
    expect(await open('mac::target')).toMatchObject({ ok: false });
    expect(state.open).not.toHaveBeenCalled();
  });

  it('远端写入后撤销连接，拒绝回执并停止余项', async () => {
    invokeRemote.mockImplementationOnce(async (_id, _channel, _args, options) => {
      options.preSend();
      options.onRequestWritten();
      state.epoch++;
      return { ok: true, result: { ok: true, changed: [{ sessionId: 'target', title: '远端', mode: 'archived' }] } };
    });
    const result = await complete('mac::target', 'mac::rest');
    expect(result).toMatchObject({
      ok: false, errorCode: 'REMOTE_RESULT_UNKNOWN', data: { changed: [], remaining_session_ids: ['mac::rest'] },
    });
    expect(JSON.stringify(result)).not.toContain('远端');
    expect(invokeRemote).toHaveBeenCalledOnce();
    expect(status('target')).toMatchObject({ status: 'active' });
  });

  it('双端回环通过真实注册表读写目标库，重复完成只生效一次，撤权后不操作任一端', async () => {
    const dispatch = await import('../../device-link/dispatch.js');
    const registry = await import('../../device-link/invoke-registry.js');
    const side = new AsyncLocalStorage<string>();
    const relay = new DispatchTestRelay((dst, deliver) => queueMicrotask(() => side.run(dst, deliver)));
    const controller = makeDispatchTestClient(relay, 'self');
    const target = makeDispatchTestClient(relay, 'mac');
    const remote = createTaskInboxFixture();
    remote.exec(`
      CREATE UNIQUE INDEX shared_task_events_revision_idx ON shared_task_events (shared_task_id, kind, revision);
      INSERT INTO sessions (id, title, source, status, created_at, updated_at, last_activity_at)
      VALUES ('target', '远端', 'desktop', 'active', 2, 2, 2), ('rest', '另一个', 'desktop', 'active', 3, 3, 3);
    `);
    const local = current.getCurrentDbClientSnapshot()!;
    const host = { ...local, client: createDbClientForHandle({ db: remote }) };
    const snapshot = () => side.getStore() === 'mac' ? host : local;
    const db = vi.spyOn(current, 'getDbClient').mockImplementation(() => snapshot().client);
    const get = vi.spyOn(current, 'getCurrentDbClientSnapshot').mockImplementation(snapshot);
    const remoteStatus = (id: string) => remote.prepare('SELECT status FROM sessions WHERE id = ?').pluck().get(id);
    try {
      registry.installInvokeCapture();
      registerSessionIpc(undefined, {
        completeInbox: (id, check) => completeRemoteInboxOnDesktop(id, check, {
          isBusyForArchive: () => false, isShared: () => false,
        }),
      });
      dispatch.wireInboundDispatch(target);
      dispatch.__testing.setActiveClient(target);
      controller.start();
      target.start();
      await vi.waitFor(() => {
        expect(controller.getStatus()).toBe('online');
        expect(target.getStatus()).toBe('online');
      });
      ensureRemoteInboxLink.mockImplementation(async (dst, preSend) => {
        preSend();
        if (!controller.isLinkReady(dst)) {
          await controller.openLink(dst, { controllerName: 'controller', protocolVersion: 1, appVersion: '1.0.0' });
        }
        preSend();
      });
      invokeRemote.mockImplementation((dst, channel, args, options) =>
        controller.invoke(dst, { channel, args }, undefined, options));
      relay.holdNext((src, frame) => src === 'mac' && frame.dst === 'self' && frame.kind === 'invoke-result');
      const opened = open('mac::target');
      await vi.waitFor(() => expect(relay.heldCount()).toBe(1));
      relay.replyForHeldRequest('other', { ok: true, result: { ...remoteRow, title: '错误来源' } });
      relay.releaseHeld();
      expect(await opened).toMatchObject({
        ok: true, title: '远端', session_id: 'mac::target', sessionUrl: 'olume-next://session/target?device=mac',
      });
      expect(state.open).toHaveBeenCalledWith('target', expect.any(Function), 'mac');
      for (let attempt = 0; attempt < 2; attempt++) {
        expect(await complete('mac::target')).toMatchObject({ ok: true, changed: [{ session_id: 'mac::target', mode: 'archived' }] });
      }
      expect(remoteStatus('target')).toBe('archived');
      expect(recycle).toHaveBeenCalledTimes(1);
      expect(status('target')).toMatchObject({ status: 'active' });
      setSessionRouteLockImplementation(async (id, task) => {
        if (id === 'rest') settings.revokedControllers.push('self');
        return task();
      });
      expect(await complete('mac::rest')).toMatchObject({ ok: false });
      expect(settings.revokedControllers).toEqual(['self']);
      expect(await complete('mac::rest')).toMatchObject({ ok: false });
      expect(await open('mac::rest')).toMatchObject({ ok: false });
      expect(state.open).toHaveBeenCalledOnce();
      expect(remoteStatus('rest')).toBe('active');
      expect(status('rest')).toMatchObject({ status: 'active' });
    } finally {
      settings.revokedControllers.length = 0;
      controller.stop();
      target.stop();
      dispatch.__testing.reset();
      registry.__testing.reset();
      get.mockRestore();
      db.mockRestore();
      remote.close();
    }
  }, 30_000);

  it('置顶保留任务并清理已观察到的错误，普通任务归档且可幂等重试', async () => {
    raw.exec(`INSERT INTO messages (id, client_id, session_id, role, created_at, content)
      VALUES ('msg', 'old', 'pin', 'error', 3, '{"message":"旧错误"}')`);
    const result = await complete('pin', 'target');
    expect(result).toMatchObject({
      ok: true, changed: [{ session_id: 'pin', mode: 'handled' }, { session_id: 'target', mode: 'archived' }],
    });
    expect(status('pin')).toEqual({ status: 'active', inbox_handled_at: expect.any(Number) });
    expect(status('target')).toMatchObject({ status: 'archived' });
    expect(state.send).toHaveBeenCalledOnce();
    expect(raw.prepare("SELECT json_extract(content, '$.dismissed') FROM messages").pluck().get()).toBe(1);
    expect(await complete('target')).toMatchObject({ ok: true });
    expect(recycle).toHaveBeenCalledTimes(1);
  });

  it('预检发现不可见任务时整批不写，返回未执行的前后两项', async () => {
    raw.exec("UPDATE sessions SET hidden_at = 5 WHERE id = 'pin'");
    expect(await complete('target', 'pin', 'rest')).toMatchObject({
      errorCode: 'NOT_FOUND', data: { changed: [], failed_session_id: 'pin', remaining_session_ids: ['target', 'rest'] },
    });
    expect(status('target')).toMatchObject({ status: 'active' });
    expect(recycle).not.toHaveBeenCalled();
  });

  it('第二项繁忙时保留首项结果，解除繁忙后只需重试未完成部分', async () => {
    state.busy = 'target';
    expect(await complete('pin', 'target', 'rest')).toMatchObject({
      errorCode: 'PRECONDITION_FAILED',
      data: { partial: true, changed: [{ session_id: 'pin' }], failed_session_id: 'target', remaining_session_ids: ['rest'] },
    });
    expect(status('pin')).toMatchObject({ inbox_handled_at: expect.any(Number) });
    expect(status('rest')).toMatchObject({ status: 'active' });
    state.busy = '';
    expect(await complete('target', 'rest')).toMatchObject({ ok: true, count: 2 });
  });

  it.each([
    ['撤销权限', () => { state.permission = false; }],
    ['原始输入被替换', () => { state.input = 'replacement'; }],
    ['切换账号', () => { state.owner = 'another'; }],
    ['同一账号重新挂载', () => setCurrentDbClient(getDbClient(), state.owner)],
    ['接入共享', () => { state.shared = 'pin'; }],
    ['新消息到达', () => raw.exec("UPDATE sessions SET last_activity_at = 7 WHERE id = 'pin'")],
  ] as const)('等待路由锁时发生%s，不能再落库', async (_, change) => {
    setSessionRouteLockImplementation(async (id, task) => {
      if (id === 'pin') change();
      return task();
    });
    expect(await complete('pin')).toMatchObject({ ok: false, data: { changed: [], failed_session_id: 'pin' } });
    expect(status('pin')).toEqual({ status: 'active', inbox_handled_at: null });
  });

  it.each(['访客输入', '旧实例', '运行中共享', '重启后共享日志'] as const)('%s不能读取目录、导航或归档', async mode => {
    if (mode === '访客输入') state.guest = true;
    if (mode === '旧实例') state.instance = 'new';
    if (mode === '运行中共享') state.shared = 'caller';
    if (mode === '重启后共享日志') {
      raw.exec("INSERT INTO shared_task_events (session_id, shared_task_id, terminal) VALUES ('caller', 'shared', 0)");
    }
    expect(await call('host_devices')).toMatchObject({ ok: false });
    expect(await open('target')).toMatchObject({ ok: false });
    expect(await complete('target')).toMatchObject({ ok: false });
    expect(state.list).not.toHaveBeenCalled();
    expect(state.open).not.toHaveBeenCalled();
    expect(status('target')).toMatchObject({ status: 'active' });
  });

  it('尚无稳定权限快照时，保留设备查询但不能导航或执行完成', async () => {
    state.permission = false;
    expect(await call('host_devices')).toMatchObject({ ok: true });
    expect(await open('target')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(await complete('target')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(state.open).not.toHaveBeenCalled();
    expect(status('target')).toMatchObject({ status: 'active' });
  });

  it('当前数据库所属账号与桌面不符时不访问目录、导航或写入', async () => {
    setCurrentDbClient(getDbClient(), 'other');
    expect(await call('host_devices')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(await open('target')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(await complete('target')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(state.list).not.toHaveBeenCalled();
    expect(status('target')).toMatchObject({ status: 'active' });
  });

  it('读取目录期间切换输入时丢弃旧结果', async () => {
    state.list.mockImplementationOnce(async () => {
      state.input = 'next';
      return { devices: [], partial: true, stale: true };
    });
    expect(await call('host_devices')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
  });

  it('成功写入后切换账号，保留提交结果但不交付旧标题和目录', async () => {
    raw.exec(`INSERT INTO messages (id, client_id, session_id, role, created_at, content)
      VALUES ('msg', 'old', 'pin', 'error', 3, '{"message":"旧错误"}')`);
    state.waitForError.mockImplementationOnce(async () => { state.owner = 'other'; });
    expect(await complete('pin')).toMatchObject({
      ok: true, changed: [{ session_id: 'pin', title: null, working_dir: null, mode: 'handled' }],
    });
    expect(state.send).not.toHaveBeenCalled();
    expect(status('pin')).toMatchObject({ inbox_handled_at: expect.any(Number) });
  });

  it('错误落库期间同一消息更新时保留新内容，不广播旧消息', async () => {
    raw.exec(`INSERT INTO messages (id, client_id, session_id, role, created_at, content)
      VALUES ('msg', 'old', 'pin', 'error', 3, '{"message":"旧错误"}')`);
    state.waitForError.mockImplementationOnce(async () => {
      raw.exec(`UPDATE messages SET content = '{"message":"新错误"}' WHERE id = 'msg'`);
    });
    expect(await complete('pin')).toMatchObject({ ok: true });
    expect(raw.prepare("SELECT content FROM messages WHERE id = 'msg'").pluck().get()).toBe('{"message":"新错误"}');
    expect(state.send).not.toHaveBeenCalled();
  });

  it('只消除本次观察到的中断和本任务的终态运行提醒', async () => {
    storage = new DrizzleScheduleStorage(() => getDbClient().drizzle);
    raw.exec(`
      UPDATE sessions SET active_turn_started_at = 1 WHERE id = 'pin';
      INSERT INTO schedules (id, name, source, status) VALUES ('s', '检查', 'desktop', 'active');
      INSERT INTO schedule_runs (id, schedule_id, session_id, fired_at, status) VALUES
        ('old', 's', 'pin', 1, 'success'), ('other', 's', 'rest', 2, 'failed'), ('live', 's', 'pin', 3, 'running');
    `);
    expect(await complete('pin')).toMatchObject({ ok: true });
    expect(raw.prepare("SELECT last_turn_ended_at FROM sessions WHERE id = 'pin'").pluck().get()).toBeGreaterThan(1);
    expect(raw.prepare('SELECT id FROM schedule_runs WHERE read_at IS NOT NULL').pluck().all()).toEqual(['old']);
    expect(state.scheduleChanged).toHaveBeenCalledWith('s');
  });
});
