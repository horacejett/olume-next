import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { encodeWecomGroupLane, type IMMessageEvent, type TextChannelIM } from '@cindy/im';
import type { ImRunAgentTurnArgs, ImTurnRunner } from '../turnRunner';
import type { ImSlashHandlers } from '../slashCommands';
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
  fileScopes: new WeakMap<IMMessageEvent, () => boolean>(),
  admits: new Map<string, (chatId: string) => boolean>(),
  incoming: new Map<string, (event: IMMessageEvent) => void>(),
  send: vi.fn(async () => true),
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
vi.mock('../../wechat/compatibilityPolicy', () => ({
  WECHAT_COMPATIBILITY_POLICY_PRODUCTION_CONFIG: {},
  WechatCompatibilityPolicyService: class { subscribe() {} start() {} },
}));
vi.mock('../../wechat/WechatIM', () => ({ WechatIM: class {} }));
vi.mock('@cindy/im', async importOriginal => ({
  ...await importOriginal<typeof import('@cindy/im')>(),
  createIM: () => ({ init: h.imInit, dispose: h.imDispose }),
  createFeishuIM: (_host: unknown, opts: { guests: (chatId: string) => boolean }) => {
    h.admits.set('feishu', opts.guests);
    return {
      onMessage: (cb: (event: IMMessageEvent) => void) => {
        h.incoming.set('feishu', cb);
        return () => h.incoming.delete('feishu');
      },
      sendText: h.send, sendMarkdownText: h.send,
      dispose: h.feishuStop, init: h.feishuStart,
      getBotAppId: () => 'cli_1', getOwnerOpenId: () => 'owner', getService: () => 'feishu',
      captureMessageAccess: (isCurrent: () => boolean) => {
        let valid = true;
        return () => {
          try {
            valid &&= isCurrent();
          } catch {
            valid = false;
          }
          return valid;
        };
      },
      getStatus: () => ({ kind: 'connected', appId: 'cli_1' }),
      callApi: async () => ({ data: { items: [{ chat_id: 'oc_local', name: '群聊' }] } }),
      startReplyFileRecovery: vi.fn(), threadKeyForMessage: vi.fn(),
    };
  },
  createWecomIM: (_host: unknown, opts: { admitMember: (chatId: string) => boolean }) => {
    h.admits.set('wecom', opts.admitMember);
    return {
      getInboundFileSendScope: (event: IMMessageEvent) => h.fileScopes.get(event),
      onMessage: (cb: (event: IMMessageEvent) => void) => {
        h.incoming.set('wecom', cb);
        return () => h.incoming.delete('wecom');
      },
      sendText: h.send, sendMarkdownText: h.send,
      dispose: h.wecomStop, init: h.wecomStart,
      getConfigState: () => ({ botId: 'wc_1' }), getOwnerUserId: () => 'owner',
      getStatus: () => ({ kind: 'connected', appId: 'wc_1' }),
      onTextMessageIntercept: vi.fn(), onStatusChange: vi.fn(),
    };
  },
  createDiscordIM: () => ({}), createTelegramIM: () => ({}), createDingTalkIM: () => ({}),
}));
vi.mock('../../discord', () => ({ wireDiscordOrchestrator: vi.fn() }));
vi.mock('../../telegram', () => ({ wireTelegramOrchestrator: vi.fn() }));
vi.mock('../../dingtalk', () => ({ wireDingTalkOrchestrator: vi.fn() }));
vi.mock('../../wechat', () => ({ wireWechatOrchestrator: vi.fn() }));
vi.mock('../../telegram/groupWindow', () => ({ resetTelegramGroupContextCursors: vi.fn() }));
vi.mock('../../telegram/behaviorStore', () => ({ readTelegramBehavior: vi.fn() }));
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
vi.mock('../cardActionHandler', () => ({ createCardActionHandler: () => vi.fn() }));
vi.mock('../slashCommands', () => ({
  createSlashHandlers: () => ({}), looksLikeSlashCommand: (text: string) => text.startsWith('/'),
}));
vi.mock('../cardBuilders', () => ({ createCardBuilders: () => ({}) }));
vi.mock('../apiKey', () => ({}));

const { registerBotImConnectionIpc, startImOrchestrators, startImConnection, stopImConnection } = await import('../../index');
const { ownerScopedImSecrets } = await import('../../ownerScopedStorage');
const { markAppContentWindow } = await import('../../../windowFocusClassifier');
const { getImOrchestrator } = await import('../orchestrator');
const { createPersonalGroupAdmission } = await import('../personalGroupAdmission');
const { createPersonalGuestGate, imChatMemberSettingsBotId, personalChatMembersAllowed } = await import('../guestGate');
const { revokeImChatMembers, writeImChatSettings } = await import('../chatSettingsStore');
const { createMessageHandler } = await import('../messageHandler');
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
    const lane = channel === 'feishu' ? 'g/oc_local' : encodeWecomGroupLane('oc_local');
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

function groupEvent(channel: 'feishu' | 'wecom', chatId = 'oc_local', id = 'member'): IMMessageEvent {
  return {
    channelName: channel, senderId: channel === 'feishu' ? 'g/' + chatId : encodeWecomGroupLane(chatId),
    chatId, contextId: channel === 'feishu' ? 'cli_1' : 'wc_1',
    messageId: 'm-' + id, text: 'question', invoked: true, speaker: { id, name: id, isOwner: id === 'owner' },
    attachments: [], unsupported: [], assertCurrent() {},
  };
}

it.each(['feishu', 'wecom'] as const)('keeps %s group commands owner-only, and ignores members of unapproved groups', async channel => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const { turnRunner } = getImOrchestrator(channel)!;
  const stop = vi.spyOn(turnRunner, 'stopActiveTurn').mockResolvedValue({ stopped: false, droppedQueued: 0 });
  const incoming = h.incoming.get(channel)!;
  function group(id: string, owner: boolean): IMMessageEvent {
    return {
      channelName: channel, senderId: channel === 'feishu' ? 'g/oc_local' : encodeWecomGroupLane('oc_local'),
      chatId: 'oc_local', contextId: channel === 'feishu' ? 'cli_1' : 'wc_1',
      messageId: 'm1', text: '!stop', invoked: true, speaker: { id, name: id, isOwner: owner },
      attachments: [], unsupported: [],
    };
  }
  try {
    // Personal groups are owner-only until explicitly enabled.
    const member = groupEvent(channel);
    incoming(member);
    incoming(group('member', false));
    incoming({ ...group('member', false), text: '/new' });
    incoming(group('member', true));
    incoming({ ...group('owner', true), speaker: undefined });
    incoming({ ...group('owner', true), chatId: 'oc_other' });
    incoming({ ...group('owner', true), contextId: 'other' });
    incoming(group('owner', true));
    await vi.waitFor(() => expect(h.send).toHaveBeenCalled());
    expect(stop).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledWith(expect.objectContaining({ botContextId: group('owner', true).contextId }));
    expect(h.send).toHaveBeenCalledTimes(1);
  } finally {
    stop.mockRestore();
  }
});

it('retains the original WeCom owner event for PDF delivery and never lends the lease to a member', async () => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const { adapter, turnRunner } = getImOrchestrator('wecom')!;
  const owner = groupEvent('wecom', 'oc_local', 'owner');
  const member = groupEvent('wecom');
  h.fileScopes.set(owner, () => true);
  h.fileScopes.set(member, () => true);
  const prepare = vi.spyOn(adapter as Required<typeof adapter>, 'prepareAgentTurnText').mockResolvedValue(null);
  const persist = vi.spyOn(turnRunner as Required<typeof turnRunner>, 'persistInboundUserMessageEarly').mockResolvedValue(null);
  const run = vi.spyOn(turnRunner, 'runAgentTurn').mockResolvedValue(undefined);
  try {
    h.incoming.get('wecom')!(owner);
    await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
    const args = run.mock.calls[0]![0];
    const scope = args.channelToolScope;
    if (!scope || !('pdfDelivery' in scope)) throw new Error('missing PDF scope');
    expect(scope.pdfDelivery.isConnectionCurrent()).toBe(true);
    expect(adapter.channelToolScopeFor?.(member)).toBeUndefined();
    expect(args.isInputCurrent?.()).toBe(true);
    await select('wecom', 'bot-a');
    expect(args.isInputCurrent?.()).toBe(false);
    expect(scope.pdfDelivery.isConnectionCurrent()).toBe(false);
    await select('wecom', null);
    expect(scope.pdfDelivery.isConnectionCurrent()).toBe(false);
  } finally {
    run.mockRestore();
    persist.mockRestore();
    prepare.mockRestore();
  }
});

// Unit regression. The isolated handler tests below bypass personal startup.
// A registered group must reach the real orchestrator only after a grant from
// this window, stop at the group limit, and resume only with that grant.
it.each(['feishu', 'wecom'] as const)('enforces a %s group grant from desktop settings through turn dispatch', async channel => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const { adapter, turnRunner } = getImOrchestrator(channel)!;
  const member = groupEvent(channel);
  // WeCom only lists locally known groups.
  writeImChatSettings(channel, member.contextId, member.chatId, { members: false }, null);
  const list = () => call('maker:im-chat-settings:list', channel, { summary: true });
  const grant = (members: boolean) => call('maker:im-chat-settings:set', channel, member.chatId, { members });
  const resume = () => call('maker:im-chat-settings:resume-members', channel, member.chatId);
  const incoming = h.incoming.get(channel)!;
  const actualRun = turnRunner.runAgentTurn;
  const prepare = vi.spyOn(adapter as Required<typeof adapter>, 'prepareAgentTurnText').mockResolvedValue(null);
  const run = vi.spyOn(turnRunner, 'runAgentTurn').mockResolvedValue(undefined);
  try {
    const admitted = () => h.admits.get(channel)!(member.chatId);
    await list();
    expect(admitted()).toBe(false);
    await expect(resume()).rejects.toThrow('PRECONDITION_FAILED');
    await grant(true);
    expect(admitted()).toBe(true);
    expect(personalChatMembersAllowed(channel, 'other', member.chatId)).toBe(false);
    expect(personalChatMembersAllowed(channel, member.contextId, 'oc_other')).toBe(false);
    member.assertCurrent = () => { if (!admitted()) throw new Error('revoked'); };
    incoming({ ...member, text: '/new' });
    incoming({ ...member, assertCurrent: undefined });
    incoming(groupEvent(channel, 'oc_other'));
    for (let i = 0; i < 11; i++) incoming({ ...member, messageId: 'm' + i });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(10));
    expect(h.send).toHaveBeenCalledOnce();
    const args = run.mock.calls[9]![0];
    expect(args).toMatchObject({
      personalGroupMember: true, requesterIsOwner: false,
      turnPermissionPolicy: { autoReviewContext: { source: 'group', requesterAuthority: 'guest' } },
    });
    expect(args.isInputCurrent?.()).toBe(true);
    await list();
    await resume();
    incoming({ ...member, messageId: 'resumed' });
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(11));
    await grant(false);
    expect(admitted()).toBe(false);
    expect(args.isInputCurrent?.()).toBe(false);
    await expect(resume()).rejects.toThrow('PRECONDITION_FAILED');
    await grant(true);
    expect(args.isInputCurrent?.()).toBe(false);
    await select(channel, 'bot-a');
    expect(admitted()).toBe(false);
    incoming({ ...member, messageId: 'new-bot' });
    await list();
    expect(run).toHaveBeenCalledTimes(11);
    // Exercise the real runner too. An admitted question must reach this BOT's
    // group lane and must be cancellable while the lane is being resolved.
    await grant(true);
    expect(admitted()).toBe(true);
    const lane = Promise.withResolvers<Awaited<ReturnType<typeof h.ensureLane>>>();
    h.ensureLane.mockReturnValueOnce(lane.promise);
    run.mockImplementationOnce(actualRun);
    try {
      incoming({ ...member, messageId: 'approved-bot' });
      await vi.waitFor(() => expect(h.ensureLane).toHaveBeenCalledWith(expect.objectContaining({ botId: 'bot-a' })));
      expect(h.ensure).not.toHaveBeenCalled();
      await grant(false);
    } finally {
      lane.resolve({ ok: true, sessionId: 'bot-a-group', created: false });
    }
    await run.mock.results.at(-1)!.value;
    expect(run.mock.calls.at(-1)![0].isInputCurrent?.()).toBe(false);
    expect(h.fail).not.toHaveBeenCalled();
  } finally {
    run.mockRestore();
    prepare.mockRestore();
  }
});

function syntheticMemberHandler(channel: 'feishu' | 'wecom') {
  const { adapter } = getImOrchestrator(channel)!;
  const prepare = vi.fn<(event: IMMessageEvent) => Promise<null>>().mockResolvedValue(null);
  const run = vi.fn<(args: ImRunAgentTurnArgs) => Promise<void>>().mockResolvedValue(undefined);
  const persist = vi.fn();
  const stop = vi.fn();
  const slash = vi.fn();
  const admission = createPersonalGroupAdmission(channel, () => 'owner', createPersonalGuestGate(channel, () => 'paused'));
  let deliver!: (event: IMMessageEvent) => void;
  const localIm = {
    onMessage: (cb: typeof deliver) => { deliver = cb; return () => {}; },
    sendMarkdownText: h.send, sendText: h.send,
  } as unknown as TextChannelIM;
  createMessageHandler({
    ...adapter,
    prepareAgentTurnText: prepare,
    channelNoteSourceFor: () => null,
  }, { handleSlashCommand: slash } as unknown as ImSlashHandlers, {
    runAgentTurn: run, stopActiveTurn: stop, persistInboundUserMessageEarly: persist,
    companionBotIdFor: getImOrchestrator(channel)!.turnRunner.companionBotIdFor,
  } as unknown as ImTurnRunner, admission)(localIm);
  return { deliver, run, stop, persist, prepare, slash, admission };
}

it.each(['feishu', 'wecom'] as const)('requires %s sender proof, exact target and group before a member request', async channel => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const { deliver, stop, slash, prepare, run, persist } = syntheticMemberHandler(channel);
  const event = groupEvent(channel);
  writeImChatSettings(channel, event.contextId, event.chatId, { members: true }, null);
  await select(channel, 'bot-a');
  deliver(event); // only the original target is approved
  const botKey = imChatMemberSettingsBotId(channel, event.contextId);
  expect(botKey).not.toBe(event.contextId);
  writeImChatSettings(channel, botKey, event.chatId, { members: true, permissionMode: 'ask' }, null);
  deliver({ ...event, assertCurrent: undefined });
  deliver({ ...event, invoked: false });
  deliver({ ...event, groupContextLane: { chatId: 'oc_other', threadId: '' } });
  deliver({ ...event, text: '!stop' });
  deliver({ ...event, text: '/new' });
  deliver({ ...event, text: '/ctr' });
  deliver(groupEvent(channel, 'oc_other'));
  deliver(event);
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  expect(stop).not.toHaveBeenCalled();
  expect(slash).not.toHaveBeenCalled();
  expect(h.send).not.toHaveBeenCalled();
  expect(persist).not.toHaveBeenCalled();
  expect(prepare).toHaveBeenCalledOnce();
  const args = run.mock.calls[0]![0];
  expect(args).toMatchObject({
    personalGroupMember: true, memberMode: 'ask', requesterIsOwner: false, userId: event.senderId,
    turnPermissionPolicy: { autoReviewContext: { source: 'group', requesterAuthority: 'guest' } },
  });
  if (channel === 'feishu') expect(args.groupHistoryAccess?.isCurrent?.()).toBe(true);
  expect(args.channelToolScope?.requesterIsOwner).toBe(false);
  await expect(args.beforeProviderStart!()).resolves.toBeUndefined();
  writeImChatSettings(channel, botKey, event.chatId, { permissionMode: 'auto' }, null);
  expect(args.isInputCurrent?.()).toBe(false);
  writeImChatSettings(channel, botKey, event.chatId, { permissionMode: 'ask' }, null);
  expect(args.isInputCurrent?.()).toBe(false);
  await select(channel, 'bot-b');
  deliver(event);
  await select(channel, 'bot-a');
  if (channel === 'feishu') expect(args.groupHistoryAccess?.isCurrent?.()).toBe(false);
  expect(args.isInputCurrent?.()).toBe(false);
  await expect(args.beforeProviderStart!()).rejects.toThrow();
  expect(run).toHaveBeenCalledOnce();
});

it.each(['feishu', 'wecom'] as const)('rechecks %s authorization during preparation and before queued work starts', async channel => {
  startImConnection();
  await vi.waitFor(() => expect(h.startBots).toHaveBeenCalledOnce());
  const { deliver, run, prepare, admission } = syntheticMemberHandler(channel);
  const one = groupEvent(channel);
  const two = groupEvent(channel, 'oc_other');
  for (const event of [one, two]) {
    writeImChatSettings(channel, event.contextId, event.chatId, { members: true }, null);
  }
  const pending = Promise.withResolvers<null>();
  prepare.mockReturnValueOnce(pending.promise);
  deliver(one);
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  const duringRead = prepare.mock.calls[0]![0];
  writeImChatSettings(channel, one.contextId, one.chatId, { members: false }, null);
  if (channel === 'feishu') expect(() => duringRead.assertCurrent!()).toThrow();
  pending.resolve(null);
  let live = true;
  deliver({ ...two, assertCurrent() { if (!live) throw new Error('expired'); } });
  await vi.waitFor(() => expect(run).toHaveBeenCalledOnce());
  const args = run.mock.calls[0]![0];
  expect(args.userId).toBe(two.senderId);
  expect(args.isInputCurrent?.()).toBe(true);
  live = false;
  await expect(args.beforeProviderStart!()).rejects.toThrow();
  expect(args.isInputCurrent?.()).toBe(false);
  const stillQueued = admission.capture(two)!;
  writeImChatSettings(channel, two.contextId, two.chatId, { members: false }, null);
  expect(() => stillQueued.assertCurrent!()).toThrow();
  writeImChatSettings(channel, two.contextId, two.chatId, { members: true }, null);
  expect(() => stillQueued.assertCurrent!()).toThrow();
  const restored = admission.capture(two)!;
  writeImChatSettings(channel, one.contextId, one.chatId, { members: true }, null);
  expect(() => restored.assertCurrent!()).not.toThrow();
  revokeImChatMembers(channel, new Set([two.contextId]), () => {});
  writeImChatSettings(channel, two.contextId, two.chatId, { members: true }, null);
  expect(() => restored.assertCurrent!()).toThrow();
  const owner = admission.capture(groupEvent(channel, two.chatId, 'owner'))!;
  h.owner = 'other-account';
  expect(() => owner.assertCurrent!()).toThrow();
  expect(run).toHaveBeenCalledOnce();
});
