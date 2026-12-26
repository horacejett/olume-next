import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  imInit: vi.fn(async () => {}), imDispose: vi.fn(async () => {}),
  startBots: vi.fn(async () => {}), stopBots: vi.fn(async () => {}), preload: vi.fn(async () => {}),
  feishuStop: vi.fn(async () => {}), feishuStart: vi.fn(async () => {}),
  wecomStop: vi.fn(async () => {}), wecomStart: vi.fn(async () => {}),
  fail: vi.fn(),
  ensure: vi.fn(async (botId: string): Promise<
    { ok: true; sessionId: string } | { ok: false; errorCode: string; message: string }
  > => ({ ok: true, sessionId: botId + '-main' })),
  ensureLane: vi.fn(async ({ botId }: { botId: string }) => ({ ok: true, sessionId: botId + '-group', created: false })),
  root: '', owner: 'owner-a', pending: false, hidden: [] as string[],
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  windows: [] as Array<{ webContents: unknown }>,
}));

vi.mock('electron', () => ({
  app: { getPath: () => h.root },
  ipcMain: { on: vi.fn(), handle: (key: string, fn: (...args: unknown[]) => Promise<unknown>) => {
    if (h.handlers.has(key)) throw new Error('duplicate handler: ' + key);
    h.handlers.set(key, fn);
  } },
  BrowserWindow: {
    fromWebContents: (sender: unknown) => h.windows.find(win => win.webContents === sender),
    getAllWindows: () => h.windows,
  },
}));
vi.mock('../../../appSessionState', () => ({
  activeOwnerScopeKey: () => h.owner,
  isAppSessionBoundaryPending: () => h.pending,
  getActiveAppSession: () => ({ dataOwnerId: h.owner }),
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: h.owner, ownerGeneration: 1 }),
  ownerScopedUserDataPath: (...parts: string[]) => path.join(h.root, 'owners', h.owner, ...parts),
}));
vi.mock('../botImConnectionRuntime', () => ({
  findBotImConnectionByIdentity: () => null,
  registerBotImConnectionIpc: vi.fn(), configureBotImConnectionRuntime: vi.fn(),
  broadcastBotImConnectionsChanged: vi.fn(), startBotImConnections: h.startBots, stopBotImConnections: h.stopBots,
}));
vi.mock('../../../sidebarSettingsStore', () => ({
  loadSidebarSettingsSnapshot: () => ({ hiddenProjectKeys: h.hidden }),
}));
vi.mock('../../defaultSessionSettings', () => ({ getImDefaultEffortFor: () => 'high' }));
vi.mock('../../defaultSettingsStore', () => ({ readImDefaultSettings: () => ({ groupPermissionMode: 'auto' }) }));
vi.mock('../../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: h.fail, debug: vi.fn() }),
  maskPath: (p: string) => p,
}));

let client: { drizzle: ReturnType<typeof drizzle> };
vi.mock('../../../localDb/client/current', () => ({
  getDbClient: () => client,
  tryGetDbClient: () => client,
}));

// Exercise the real desktop bootstrap, personal IPC, adapters, orchestrators,
// turn runner and routing. All network, SDK and model boundaries are fixtures.
vi.mock('../../host', () => ({
  wechatCompatibilityPolicy: { start: vi.fn() },
  im: { init: h.imInit, dispose: h.imDispose },
  feishuIm: {
    dispose: h.feishuStop, init: h.feishuStart,
    getBotAppId: () => 'cli_1', getOwnerOpenId: () => 'owner', getService: () => 'feishu',
    getStatus: () => ({ kind: 'connected', appId: 'cli_1' }),
    callApi: async () => ({ data: { items: [{ chat_id: 'oc_local', name: '群聊' }] } }),
    startReplyFileRecovery: vi.fn(), threadKeyForMessage: vi.fn(),
  },
  wecomIm: {
    dispose: h.wecomStop, init: h.wecomStart,
    getConfigState: () => ({ botId: 'wc_1' }), getOwnerUserId: () => 'owner',
    getStatus: () => ({ kind: 'connected', appId: 'wc_1' }),
    onTextMessageIntercept: vi.fn(), onStatusChange: vi.fn(),
  },
  discordIm: {}, telegramIm: {}, dingtalkIm: {}, wechatIm: {},
}));
vi.mock('../../discord', () => ({ wireDiscordOrchestrator: vi.fn() }));
vi.mock('../../telegram', () => ({ wireTelegramOrchestrator: vi.fn() }));
vi.mock('../../dingtalk', () => ({ wireDingTalkOrchestrator: vi.fn() }));
vi.mock('../../wechat', () => ({ wireWechatOrchestrator: vi.fn() }));
vi.mock('../../telegram/groupWindow', () => ({ resetTelegramGroupContextCursors: vi.fn() }));
vi.mock('../../telegram/behaviorStore', () => ({}));
vi.mock('../../wechat/channelSettings', () => ({}));
vi.mock('../../binding', () => ({ bindingStore: {
  onChange: vi.fn(), get: () => null, preload: h.preload, resetRuntime: vi.fn(),
} }));
vi.mock('../../../cindy-brain/index', () => ({}));
vi.mock('../../../cindy-brain/runtime/electronSandboxAdapter', () => ({}));
vi.mock('../../../cindy-brain/taskCapability', () => ({}));
vi.mock('../../../updateService', () => ({ isUpdateRelaunchImminent: () => false }));
vi.mock('../../../authManager', () => ({}));
vi.mock('../pluginImLaneRuntime', () => ({
  configurePluginImLanes: vi.fn(), pluginImConnectionViews: vi.fn(), pluginImPairingCandidateViews: vi.fn(),
  bindPluginImConnection: vi.fn(), unbindPluginImConnection: vi.fn(), unbindPluginImConnectionsForBot: vi.fn(),
  isActivePluginImConnection: vi.fn(), listPluginImSettingsLanes: vi.fn(), managePluginImSettingsLane: vi.fn(),
}));
vi.mock('../pluginImPairingCandidates', () => ({ clearPluginImPairingCandidates: vi.fn() }));
vi.mock('../../../localDb/ipc/bots', () => ({ ensureBotChannelLaneSession: h.ensureLane }));
vi.mock('../../../maker-ipc/botCanonicalSessionRegistry', () => ({}));
vi.mock('../../../maker-ipc/sessionRuntimeControl', () => ({}));
vi.mock('../../../maker-ipc/register', () => ({
  registerSwitchedSessionVendorOptionsResolver: vi.fn(),
  tryGetBotDelegationService: () => ({ ensureCanonicalSession: h.ensure }),
  onSilentStopSettled: () => vi.fn(), takePendingInteractionsForSession: () => [],
}));
vi.mock('../../../maker-host', () => ({ getMaker: () => ({ getSession: () => null }) }));
vi.mock('../../../maker-host/createDesktopProviderService', () => ({}));
vi.mock('../../messagePersistence', () => ({}));
vi.mock('../sessionRepo', () => ({
  createImSessionRepo: () => ({
    peekSessionById: async (id: string) => ({ id }),
    findActiveSession: async () => ({ id: 'unbound' }),
  }),
}));
vi.mock('../channelDefaultRouteSync', () => ({
  createImChannelDefaultRouteSync: () => ({}), backfillLegacyImDefaultRoutesAtStartup: vi.fn(),
}));
vi.mock('../messageHandler', () => ({ createMessageHandler: () => vi.fn() }));
vi.mock('../cardActionHandler', () => ({ createCardActionHandler: () => vi.fn() }));
vi.mock('../slashCommands', () => ({ createSlashHandlers: () => ({}) }));
vi.mock('../cardBuilders', () => ({ createCardBuilders: () => ({}) }));
vi.mock('../apiKey', () => ({}));

const { registerBotImConnectionIpc, startImOrchestrators, startImConnection, stopImConnection } = await import('../../index');
const { ownerScopedImSecrets } = await import('../../ownerScopedStorage');
const { markAppContentWindow } = await import('../../../windowFocusClassifier');
const { getImOrchestrator } = await import('../orchestrator');
const { imChatSource } = await import('../chatSources');
const { readPersonalChannelChoice } = await import('../personalChannelStore');
const { sessions, recentWorkdirs, projectAliases, hookGroupMessages } = await import('../../../localDb/schema');

const frame = { url: 'https://ui.example.test/', parent: null };
const sender = { mainFrame: frame, isDestroyed: () => false, send: vi.fn() };
const win = { webContents: sender, isDestroyed: () => false };
const call = (key: string, ...args: unknown[]) => h.handlers.get(key)!({ sender, senderFrame: frame }, ...args);
const select = (channel: string, companionBotId: string | null) => call('imPersonalChannel:set-companion', { channel, companionBotId });

beforeAll(async () => {
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', 'https://ui.example.test');
  vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main_window');
  h.root = await fs.mkdtemp(path.join(os.tmpdir(), 'im-bootstrap-'));
  markAppContentWindow(win as never);
  h.windows.push(win);
  const raw = new Database(':memory:');
  for (const table of [sessions, recentWorkdirs, projectAliases, hookGroupMessages]) {
    const config = getTableConfig(table);
    raw.exec(`CREATE TABLE "${config.name}" (${config.columns.map(col => `"${col.name}" ${col.getSQLType()}`).join(', ')})`);
  }
  raw.exec("CREATE TABLE bot_profiles (id TEXT, status TEXT); INSERT INTO bot_profiles VALUES ('bot-a','active'),('bot-b','active')");
  client = { drizzle: drizzle(raw) };
  const secrets = new Map([
    ['feishu_bot_app_id', 'cli_1'], ['feishu_bot_app_secret', 'fixture'],
    ['wecom-bot-id', 'wc_1'], ['wecom-bot-secret', 'fixture'],
  ]);
  vi.spyOn(ownerScopedImSecrets, 'read').mockImplementation(key => secrets.get(key) ?? null);
  registerBotImConnectionIpc();
  startImOrchestrators();
});

let account = 0;
beforeEach(() => {
  vi.clearAllMocks();
  h.owner = 'account-' + (++account);
});

afterEach(async () => {
  await stopImConnection('test');
});

afterAll(async () => {
  client.drizzle.$client.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await fs.rm(h.root, { recursive: true, force: true });
});

it('registers before login, switches the actual personal runner and fences old IPC on logout', async () => {
  expect(h.handlers.has('imPersonalChannel:set-companion')).toBe(true);
  expect(h.handlers.has('maker:im-chat-settings:list')).toBe(true);
  expect(imChatSource('feishu')).toBeNull();
  await expect(select('feishu', 'bot-a')).rejects.toThrow();
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  for (const channel of ['feishu', 'wecom'] as const) {
    const runner = getImOrchestrator(channel)!.turnRunner;
    const id = channel === 'feishu' ? 'cli_1' : 'wc_1';
    expect(imChatSource(channel)?.botId()).toBe(id);
    expect(runner.companionBotIdFor?.(id)).toBeNull();
    await expect(runner.resolveRouteTarget(id, 'owner')).resolves.toMatchObject({ row: { id: 'unbound' } });
    const probe = runner.hasActiveWork!;
    delete runner.hasActiveWork;
    try {
      await expect(select(channel, 'bot-a')).rejects.toThrow('IM_NOT_READY');
    } finally {
      runner.hasActiveWork = probe;
    }
    await expect(select(channel, 'bot-a')).resolves.toMatchObject({ companionBotId: 'bot-a' });
    expect(runner.companionBotIdFor?.(id)).toBe('bot-a');
    await expect(runner.resolveRouteTarget('retired', 'owner')).rejects.toMatchObject({ code: 'IM_ACCOUNT_SCOPE_CLOSED' });
    await expect(runner.resolveRouteTarget(id, 'owner')).resolves.toMatchObject({ row: { id: 'bot-a-main' } });
    const lane = channel === 'feishu' ? 'g/oc_local' : 'group/oc_local';
    await expect(runner.resolveRouteTarget(id, lane)).resolves.toMatchObject({ row: { id: 'bot-a-group' } });
    await expect(select(channel, 'bot-b')).resolves.toMatchObject({ companionBotId: 'bot-b' });
    await expect(runner.resolveRouteTarget(id, 'owner')).resolves.toMatchObject({ row: { id: 'bot-b-main' } });
  }
  await call('maker:im-chat-settings:list', 'feishu');
  const stop = stopImConnection('logout');
  expect(imChatSource('feishu')).toBeNull();
  expect(imChatSource('wecom')).toBeNull();
  await stop;
  h.owner = 'owner-b';
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledTimes(2));
  expect(readPersonalChannelChoice('feishu').companionBotId).toBeNull();
  await expect(call('maker:im-chat-settings:set', 'feishu', 'oc_local', { members: true })).rejects.toThrow();
  await expect(select('feishu', 'bot-a')).resolves.toMatchObject({ companionBotId: 'bot-a' });
  expect(h.fail).not.toHaveBeenCalled();
});

it.each(['feishu', 'wecom'] as const)('blocks %s changes during a real pending dispatch and releases on rejection', async channel => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  await select(channel, 'bot-a');
  const runner = getImOrchestrator(channel)!.turnRunner;
  const lookup = Promise.withResolvers<Awaited<ReturnType<typeof h.ensure>>>();
  h.ensure.mockReturnValueOnce(lookup.promise);
  const turn = runner.runAgentTurn({
    botContextId: channel === 'feishu' ? 'cli_1' : 'wc_1',
    userId: 'owner', userMessageId: 'pending', requesterIsOwner: true, text: 'test', attachments: [],
    onEarlyReject: async () => true,
  });
  try {
    await vi.waitFor(() => expect(h.ensure).toHaveBeenCalledOnce());
    expect(runner.hasActiveWork?.()).toBe(true);
    await expect(select(channel, 'bot-b')).rejects.toThrow('PERSONAL_BOT_BUSY');
    expect(readPersonalChannelChoice(channel).companionBotId).toBe('bot-a');
    expect(channel === 'feishu' ? h.feishuStop : h.wecomStop).toHaveBeenCalledOnce();
  } finally {
    lookup.resolve({ ok: false, errorCode: 'TARGET_BOT_INACTIVE', message: 'paused' });
    await turn;
  }
  expect(runner.hasActiveWork?.()).toBe(false);
  await expect(select(channel, null)).resolves.toMatchObject({ companionBotId: null });
  expect(runner.companionBotIdFor?.(channel === 'feishu' ? 'cli_1' : 'wc_1')).toBeNull();
});

it('keeps a late DB preload from activating sources or starting a transport after logout', async () => {
  const pending = Promise.withResolvers<void>();
  h.preload.mockReturnValueOnce(pending.promise);
  startImConnection();
  await vi.waitFor(() => expect(h.preload).toHaveBeenCalledOnce());
  const stop = stopImConnection('logout-during-start');
  pending.resolve();
  await stop;
  expect(imChatSource('feishu')).toBeNull();
  expect(h.imInit).not.toHaveBeenCalled();
  expect(h.startBots).not.toHaveBeenCalled();
});

it('does not report a successful switch during transport startup or revive sources after failed init', async () => {
  const pending = Promise.withResolvers<void>();
  h.imInit.mockReturnValueOnce(pending.promise);
  startImConnection();
  await vi.waitFor(() => expect(h.imInit).toHaveBeenCalledOnce());
  try {
    await expect(select('wecom', 'bot-a')).rejects.toThrow('IM_NOT_READY');
    expect(h.wecomStop).not.toHaveBeenCalled();
  } finally {
    pending.reject(new Error('fixture failed init'));
  }
  await vi.waitFor(() => expect(h.fail).toHaveBeenCalledOnce());
  expect(imChatSource('wecom')).toBeNull();
  expect(imChatSource('feishu')).toBeNull();
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  await expect(select('wecom', 'bot-a')).resolves.toMatchObject({ companionBotId: 'bot-a' });
});

it('drains a paused switch on logout without committing or restarting its transport', async () => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const paused = Promise.withResolvers<void>();
  h.feishuStop.mockReturnValueOnce(paused.promise);
  const switched = select('feishu', 'bot-a');
  await vi.waitFor(() => expect(h.feishuStop).toHaveBeenCalledOnce());
  const stop = stopImConnection('logout-during-switch');
  const rejected = expect(switched).rejects.toThrow();
  paused.resolve();
  await Promise.all([rejected, stop]);
  expect(h.feishuStart).not.toHaveBeenCalled();
  expect(readPersonalChannelChoice('feishu').companionBotId).toBeNull();
  expect(imChatSource('feishu')).toBeNull();
});

it('does not substitute a default session when a saved target cannot be read', async () => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  await select('wecom', 'bot-a');
  const runner = getImOrchestrator('wecom')!.turnRunner;
  await fs.writeFile(path.join(h.root, 'owners', h.owner, 'im-personal-channels.json'), '{invalid');
  await expect(runner.resolveRouteTarget('wc_1', 'owner')).rejects.toMatchObject({ code: 'IM_ACCOUNT_SCOPE_CLOSED' });
  expect(h.ensure).not.toHaveBeenCalled();
});

it('drops late initialization if the data owner changes before stop is signalled, then allows a retry', async () => {
  const pending = Promise.withResolvers<void>();
  h.imInit.mockReturnValueOnce(pending.promise);
  startImConnection();
  await vi.waitFor(() => expect(h.imInit).toHaveBeenCalledOnce());
  h.owner = 'changed-during-init';
  pending.resolve();
  await vi.waitFor(() => expect(imChatSource('wecom')).toBeNull());
  expect(h.startBots).not.toHaveBeenCalled();
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  expect(imChatSource('wecom')?.botId()).toBe('wc_1');
});

it.each(['feishu', 'wecom'] as const)('rejects stale %s requests even if the next owner has no saved BOT', async channel => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const runner = getImOrchestrator(channel)!.turnRunner;
  const id = channel === 'feishu' ? 'cli_1' : 'wc_1';
  await expect(runner.resolveRouteTarget('retired', 'owner')).rejects.toMatchObject({ code: 'IM_ACCOUNT_SCOPE_CLOSED' });
  await select(channel, 'bot-a');
  h.owner = 'fresh-owner';
  expect(readPersonalChannelChoice(channel).companionBotId).toBeNull();
  await expect(runner.resolveRouteTarget(id, 'owner')).rejects.toMatchObject({ code: 'IM_ACCOUNT_SCOPE_CLOSED' });
});
