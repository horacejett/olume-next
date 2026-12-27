import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  adopted: false,
  root: '', owner: 'owner-a', pending: false, hidden: [] as string[],
  handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
  windows: [] as Array<{ webContents: unknown }>,
}));

vi.mock('electron', () => ({
  app: { getPath: () => h.root },
  ipcMain: { handle: (key: string, fn: (...args: unknown[]) => Promise<unknown>) => h.handlers.set(key, fn) },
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
vi.mock('../botImConnectionRuntime', () => ({ findBotImConnectionByIdentity: () => h.adopted }));
vi.mock('../../../sidebarSettingsStore', () => ({
  loadSidebarSettingsSnapshot: () => ({ hiddenProjectKeys: h.hidden }),
}));
vi.mock('../../defaultSessionSettings', () => ({ getImDefaultEffortFor: () => 'high' }));
vi.mock('../../defaultSettingsStore', () => ({ readImDefaultSettings: () => ({ groupPermissionMode: 'auto' }) }));
vi.mock('../../../logger', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  maskPath: (p: string) => p,
}));

let client: { drizzle: ReturnType<typeof drizzle> };
vi.mock('../../../localDb/client/current', () => ({
  getDbClient: () => client,
  tryGetDbClient: () => client,
}));

const { markAppContentWindow } = await import('../../../windowFocusClassifier');
const { setHostClientMode } = await import('../../../host-client-mode');
const { recentWorkdirs, projectAliases, sessions, hookGroupMessages } = await import('../../../localDb/schema');
const { registerImChatSettingsIpc } = await import('../chatSettingsIpc');
const { registerPersonalChannelIpc } = await import('../personalChannelIpc');
const { registerImChatSource } = await import('../chatSources');
const { readPersonalChannelChoice } = await import('../personalChannelStore');
const { createPersonalGuestGate, imChatMemberSettingsBotId } = await import('../guestGate');
const { readImChatSettings } = await import('../chatSettingsStore');
const { projectToken } = await import('../projectToken');
const { encodeWecomGroupLane } = await import('@cindy/im');

const list = 'maker:im-chat-settings:list';
const set = 'maker:im-chat-settings:set';
const resume = 'maker:im-chat-settings:resume-members';
const select = 'imPersonalChannel:set-companion';

function renderer(mark = true) {
  const frame = { url: 'https://ui.example.test/', parent: null };
  const sender = { mainFrame: frame, isDestroyed: () => false, send: vi.fn() };
  const win = { webContents: sender, isDestroyed: () => false };
  if (mark) markAppContentWindow(win as never);
  h.windows.push(win);
  return {
    sender,
    call: (name: string, ...args: unknown[]) => h.handlers.get(name)!({ sender, senderFrame: frame }, ...args),
  };
}

const switchTarget = vi.fn(async (_channel: string, apply: () => void) => apply());

beforeEach(async () => {
  vi.stubGlobal('MAIN_WINDOW_VITE_DEV_SERVER_URL', 'https://ui.example.test');
  vi.stubGlobal('MAIN_WINDOW_VITE_NAME', 'main_window');
  h.owner = 'owner-a';
  h.pending = false;
  h.hidden = [];
  h.adopted = false;
  h.root = await fs.mkdtemp(path.join(os.tmpdir(), 'im-personal-ipc-'));
  const raw = new Database(':memory:');
  for (const table of [sessions, recentWorkdirs, projectAliases, hookGroupMessages]) {
    const config = getTableConfig(table);
    raw.exec(`CREATE TABLE "${config.name}" (${config.columns.map(col => `"${col.name}" ${col.getSQLType()}`).join(', ')})`);
  }
  raw.exec("CREATE TABLE bot_profiles (id TEXT, status TEXT); INSERT INTO bot_profiles VALUES ('bot-a','active'),('bot-b','active'),('bot-c','paused')");
  client = { drizzle: drizzle(raw) };
  for (const channel of ['feishu', 'wecom'] as const) {
    registerImChatSource(channel, {
      botId: () => 'app-1',
      connected: () => true,
      known: async () => [{ chatId: 'oc_1', kind: 'group', name: '项目群', avatarUrl: null }],
    });
  }
  registerPersonalChannelIpc(switchTarget);
  registerImChatSettingsIpc();
});

afterEach(async () => {
  h.handlers.clear();
  h.windows.length = 0;
  switchTarget.mockClear();
  vi.restoreAllMocks();
  setHostClientMode(false);
  vi.unstubAllGlobals();
  client.drizzle.$client.close();
  await fs.rm(h.root, { recursive: true, force: true });
});

describe.each(['feishu', 'wecom'] as const)('%s local settings handlers', channel => {
  it('selects an active BOT, restricts member settings to its listed group, then revokes access', async () => {
    const ui = renderer();
    const foreign = renderer(false);
    const other = renderer();
    await expect(foreign.call(list, channel)).rejects.toThrow('PERMISSION_DENIED');
    await expect(ui.call(select, { channel, companionBotId: 'bot-c' })).rejects.toThrow('BOT_INACTIVE');
    await expect(ui.call(select, { channel, companionBotId: 'bot-a' })).resolves.toMatchObject({ companionBotId: 'bot-a' });
    expect(foreign.sender.send).not.toHaveBeenCalled();
    expect(other.sender.send).toHaveBeenCalledTimes(1);
    const gate = createPersonalGuestGate(channel, () => 'paused');
    const member = {
      channelName: channel, contextId: 'app-1', speaker: { id: 'user', name: '', isOwner: false },
      chatId: 'oc_1', senderId: channel === 'feishu' ? 'g/oc_1' : encodeWecomGroupLane('oc_1'),
    } as Parameters<typeof gate.admit>[0];
    const notify = vi.fn(async () => {});
    expect(await gate.admit(member, notify)).toBe(false);
    await ui.call(list, channel);
    await expect(ui.call(set, channel, 'oc_1', { memberLimit: 0 })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(other.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, channel, 'oc_2', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, channel, 'oc_1', { permissionMode: 'bypassPermissions' })).rejects.toThrow('INVALID_PARAMS');
    client.drizzle.$client.exec("UPDATE bot_profiles SET status='archived' WHERE id='bot-a'");
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('BOT_INACTIVE');
    client.drizzle.$client.exec("UPDATE bot_profiles SET status='active' WHERE id='bot-a'");
    await expect(ui.call(set, channel, 'oc_1', { members: true, permissionMode: 'ask' })).resolves.toMatchObject({ members: true });
    for (let i = 0; i < 10; i++) expect(await gate.admit(member, notify)).toBe(true);
    expect(await gate.admit(member, notify)).toBe(false);
    await expect(ui.call(set, channel, 'oc_1', { memberLimit: 0 })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(resume, channel, 'oc_1')).rejects.toThrow('PRECONDITION_FAILED');
    await ui.call(list, channel);
    await ui.call(resume, channel, 'oc_1');
    await expect(ui.call(resume, channel, 'oc_1')).rejects.toThrow('PRECONDITION_FAILED');
    expect(await gate.admit(member, notify)).toBe(true);
    await other.call(list, channel);
    await expect(ui.call(set, channel, 'oc_1', { memberLimit: 30 })).resolves.toMatchObject({ memberLimit: 30 });
    await expect(other.call(set, channel, 'oc_1', { memberLimit: 0 })).rejects.toThrow('PRECONDITION_FAILED');
    await ui.call(set, channel, 'oc_1', { members: false });
    await expect(other.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    expect(await gate.admit(member, notify)).toBe(false);
    await ui.call(select, { channel, companionBotId: 'bot-b' });
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    expect(readImChatSettings(channel, imChatMemberSettingsBotId(channel, 'app-1'), 'oc_1')).toBeNull();
  });

  it('rejects an old account, an untrusted page, a pending switch and a separate Host', async () => {
    const ui = renderer();
    await ui.call(list, channel);
    h.owner = 'owner-b';
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    h.pending = true;
    await expect(ui.call(list, channel)).rejects.toThrow();
    h.pending = false;
    setHostClientMode(true);
    await expect(ui.call(list, channel)).rejects.toThrow('PRECONDITION_FAILED');
    setHostClientMode(false);
    await ui.call(list, channel);
    ui.sender.mainFrame.url = 'https://elsewhere.example.test/';
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PERMISSION_DENIED');
    expect(readImChatSettings(channel, 'app-1', 'oc_1')).toBeNull();
  });
});

it('resolves all visible sidebar projects, including those past the picker limit, and refuses a removed project', async () => {
  const ui = renderer();
  const dirs = Array.from({ length: 24 }, (_, i) => path.join(h.root, 'p' + i));
  const db = client.drizzle;
  await db.insert(recentWorkdirs).values(dirs.map((dir, i) => ({ path: dir, lastUsedAt: i })));
  await db.insert(projectAliases).values({ projectKey: 'local:' + dirs[0], alias: '项目甲', updatedAt: 1 });
  h.hidden = ['local:' + dirs[5]];
  const data = await ui.call(list, 'feishu') as { projects: Array<{ token: string; name: string }> };
  expect(data.projects).toHaveLength(23);
  expect(data.projects).toContainEqual(expect.objectContaining({ name: '项目甲', token: projectToken(dirs[0]!) }));
  const token = projectToken(dirs[0]!);
  await expect(ui.call(set, 'feishu', 'oc_1', { projectToken: token })).resolves.toMatchObject({ project: { name: '项目甲' } });
  h.hidden.push('local:' + dirs[0]);
  await expect(ui.call(set, 'feishu', 'oc_1', { projectToken: token })).rejects.toThrow('NOT_FOUND');
  await expect(ui.call('imPersonalChannel:set-project', { channel: 'feishu', projectDir: h.root })).rejects.toThrow('NOT_FOUND');
  await expect(ui.call('imPersonalChannel:set-project', { channel: 'feishu', projectDir: dirs[2] })).resolves.toMatchObject({ projectDir: dirs[2] });
});

it('refuses a revoked sender while the connection is switching its reply target', async () => {
  const ui = renderer();
  switchTarget.mockImplementationOnce(async (_, apply) => {
    ui.sender.mainFrame.url = 'https://elsewhere.example.test/';
    apply();
  });
  await expect(ui.call(select, { channel: 'wecom', companionBotId: 'bot-b' })).rejects.toThrow();
  expect(readPersonalChannelChoice('wecom').companionBotId).toBeNull();
  await expect(renderer().call(list, 'telegram')).rejects.toThrow('INVALID_PARAMS');
});

async function installPersonalSources() {
  const { registerPersonalImChatSources, registerPersonalImSettingsIpc } = await import('../../chatSourcesWiring');
  const { routePersonalConnectionCall } = await import('../../personalConnectionLifecycle');
  const { configureBotImPersonalAdoption } = await import('../botImPersonalAdoption');
  const { ownerScopedImSecrets } = await import('../../ownerScopedStorage');
  const saved = new Map([
    ['feishu_bot_app_id', 'cli_1'], ['feishu_bot_app_secret', 'fixture'],
    ['wecom-bot-id', 'wc_1'], ['wecom-bot-secret', 'fixture'],
  ]);
  vi.spyOn(ownerScopedImSecrets, 'read').mockImplementation(key => saved.get(key) ?? null);
  const links = { feishu: 'cli_1' as string | null, wecom: 'wc_1' as string | null };
  const transport = (channel: keyof typeof links) => ({
    identity: () => links[channel], isBusy: vi.fn(() => false),
    stop: vi.fn(async () => { if (channel === 'feishu') links.feishu = null; }),
    start: vi.fn(async () => { links[channel] = saved.get(channel === 'feishu' ? 'feishu_bot_app_id' : 'wecom-bot-id') ?? null; }),
    clear: vi.fn(async () => {}),
  });
  const feishu = transport('feishu');
  const wecom = transport('wecom');
  configureBotImPersonalAdoption({
    isReady: () => true, telegramGroupActivation: () => undefined,
    personal: { feishu, wecom, dingtalk: wecom, discord: wecom, telegram: wecom },
  });
  const groups = (id: string) => ({ data: { items: [{ chat_id: id, name: '项目群' }] } });
  const callApi = vi.fn(async () => groups('oc_1'));
  const attach = () => registerPersonalImChatSources({
    feishuIm: { getBotAppId: () => links.feishu, getStatus: () => ({ kind: 'connected' }), callApi },
    wecomIm: { getConfigState: () => ({ botId: links.wecom }), getStatus: () => ({ kind: 'connected' }) },
  });
  h.handlers.clear();
  registerPersonalImSettingsIpc();
  const release = attach();
  return { attach, release, links, saved, feishu, wecom, groups, callApi, routePersonalConnectionCall };
}

describe.each(['feishu', 'wecom'] as const)('%s personal connection wiring', channel => {
  it('loads real source entries, switches a personal transport, then rejects old grants after removal', async () => {
    const ports = await installPersonalSources();
    const ui = renderer();
    const id = ports.links[channel]!;
    const target = { channel, companionBotId: 'bot-a' };
    const disconnect = channel === 'feishu' ? 'feishuBot:clear' : 'wecomBot:disconnect';
    const idKey = channel === 'feishu' ? 'feishu_bot_app_id' : 'wecom-bot-id';
    for (const [provider, chat] of [['wecom-personal:wc_1', 'oc_1'], ['wecom-personal:wc_2', 'oc_other']]) {
      client.drizzle.$client.prepare('INSERT INTO hook_group_messages (provider, chat_id, chat_name, sent_at) VALUES (?, ?, ?, 1)')
        .run(provider, chat, '项目群');
    }
    try {
      h.adopted = true;
      await expect(ui.call(select, target)).rejects.toThrow('PERSONAL_BOT_CHANGED');
      expect(ports[channel].stop).not.toHaveBeenCalled();
      h.adopted = false;
      await expect(ui.call(select, target)).resolves.toMatchObject(target);
      expect(ports[channel].start).toHaveBeenCalledOnce();
      const result = await ui.call(list, channel) as { chats: { chatId: string }[] };
      expect(result.chats.map(chat => chat.chatId)).toContain('oc_1');
      expect(result.chats.map(chat => chat.chatId)).not.toContain('oc_other');
      if (channel === 'feishu') expect(ports.callApi).toHaveBeenCalledWith(expect.objectContaining({ path: '/open-apis/im/v1/chats' }));
      await ui.call(set, channel, 'oc_1', { members: true });
      const key = imChatMemberSettingsBotId(channel, id);
      expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(true);
      await ui.call(set, channel, 'oc_1', { members: false });
      expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(false);
      await ports.routePersonalConnectionCall(disconnect, async () => {
        ports.links[channel] = null;
        ports.saved.delete(idKey);
        return { ok: true };
      });
      expect(readPersonalChannelChoice(channel).companionBotId).toBeNull();
      await ports.routePersonalConnectionCall(channel === 'feishu' ? 'feishuBot:save' : 'wecomBot:set-config', () => {
        ports.links[channel] = id;
        ports.saved.set(idKey, id);
      });
      await ui.call(select, target);
      await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
      expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(false);
    } finally {
      ports.release();
    }
  });
});

it('does not apply or restart after the same account signs out and signs in while stopping', async () => {
  const ports = await installPersonalSources();
  const { activateImAccountBoundary, deactivateImAccountBoundary } = await import('../../accountBoundary');
  ports.feishu.stop.mockImplementationOnce(async () => {
    deactivateImAccountBoundary();
    activateImAccountBoundary();
  });
  try {
    await expect(renderer().call(select, { channel: 'feishu', companionBotId: 'bot-a' })).rejects.toThrow();
    expect(readPersonalChannelChoice('feishu').companionBotId).toBeNull();
    expect(ports.feishu.start).not.toHaveBeenCalled();
  } finally {
    ports.release();
  }
});

it('does not replace a newer group list or unregister the next same-ID source on late cleanup', async () => {
  const ports = await installPersonalSources();
  const ui = renderer();
  const first = Promise.withResolvers<ReturnType<typeof ports.groups>>();
  ports.callApi.mockReturnValueOnce(first.promise);
  const oldList = ui.call(list, 'feishu');
  await vi.waitFor(() => expect(ports.callApi).toHaveBeenCalledOnce());
  const release = ports.attach();
  ports.release();
  try {
    await ui.call(list, 'feishu');
    first.resolve(ports.groups('oc_retired'));
    await expect(oldList).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, 'feishu', 'oc_retired', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, 'feishu', 'oc_1', { members: true })).resolves.toMatchObject({ members: true });
  } finally {
    release();
  }
});

it('rejects a slow group list when a second read in the same window has replaced it', async () => {
  const ui = renderer();
  const entry = (chatId: string) => [{ chatId, kind: 'group' as const, name: null, avatarUrl: null }];
  const late = Promise.withResolvers<ReturnType<typeof entry>>();
  const remote = vi.fn(async () => entry('oc_new')).mockReturnValueOnce(late.promise);
  registerImChatSource('feishu', { botId: () => 'app-1', connected: () => true, remote });
  const first = ui.call(list, 'feishu');
  await vi.waitFor(() => expect(remote).toHaveBeenCalledOnce());
  await ui.call(list, 'feishu');
  late.resolve(entry('oc_old'));
  await expect(first).rejects.toThrow('PRECONDITION_FAILED');
  await expect(ui.call(set, 'feishu', 'oc_old', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
  await expect(ui.call(set, 'feishu', 'oc_new', { members: true })).resolves.toMatchObject({ members: true });
});

it('rejects old windows even when the reply target is changed back to the same BOT', async () => {
  const ports = await installPersonalSources();
  const ui = renderer();
  const channel = 'feishu';
  try {
    await ui.call(select, { channel, companionBotId: 'bot-a' });
    await ui.call(list, channel);
    await ui.call(select, { channel, companionBotId: 'bot-b' });
    await ui.call(select, { channel, companionBotId: 'bot-a' });
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
  } finally {
    ports.release();
  }
});

it('revokes grants for the removed identity only, preserving same-ID reconnects and approval settings', async () => {
  const ports = await installPersonalSources();
  const { writeImChatSettings } = await import('../chatSettingsStore');
  const ui = renderer();
  const channel = 'feishu';
  try {
    writeImChatSettings(channel, 'cli_1', 'oc_1', { members: true, permissionMode: 'ask' }, null);
    writeImChatSettings(channel, 'cli_2', 'oc_1', { members: true }, null);
    const keys = ['cli_1'];
    for (const companionBotId of ['bot-a', 'bot-b']) {
      await ui.call(select, { channel, companionBotId });
      await ui.call(list, channel);
      await ui.call(set, channel, 'oc_1', { members: true });
      keys.push(imChatMemberSettingsBotId(channel, 'cli_1'));
    }
    await ports.routePersonalConnectionCall('feishuBot:save', async () => ({ ok: true }));
    expect(readPersonalChannelChoice(channel).companionBotId).toBe('bot-b');
    for (const key of keys) expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(true);
    await ports.routePersonalConnectionCall('feishuBot:save', async () => {
      ports.saved.set('feishu_bot_app_id', 'cli_new');
      ports.links.feishu = 'cli_new';
    });
    expect(readPersonalChannelChoice(channel).companionBotId).toBeNull();
    for (const key of keys) expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(false);
    expect(readImChatSettings(channel, 'cli_1', 'oc_1')?.permissionMode).toBe('ask');
    expect(readImChatSettings(channel, 'cli_2', 'oc_1')?.members).toBe(true);
  } finally {
    ports.release();
  }
});

it('does not clear a newer connection when a disconnect completes after the account boundary', async () => {
  const ports = await installPersonalSources();
  const { activateImAccountBoundary, deactivateImAccountBoundary } = await import('../../accountBoundary');
  const ui = renderer();
  const channel = 'wecom';
  let release = () => {};
  try {
    await ui.call(select, { channel, companionBotId: 'bot-a' });
    const old = ports.routePersonalConnectionCall('wecomBot:disconnect', async () => {
      deactivateImAccountBoundary();
      h.owner = 'owner-b';
      activateImAccountBoundary();
      release = ports.attach();
      await ui.call(select, { channel, companionBotId: 'bot-b' });
    });
    await expect(old).rejects.toThrow('PERSONAL_BOT_CHANGED');
    expect(readPersonalChannelChoice(channel).companionBotId).toBe('bot-b');
  } finally {
    release();
    ports.release();
  }
});

it('will not grant access using an unconfirmed replacement, then cleans up only on successful registration', async () => {
  const ports = await installPersonalSources();
  const { personalConnectionRegistered } = await import('../../personalConnectionLifecycle');
  const channel = 'feishu';
  const ui = renderer();
  try {
    await ui.call(select, { channel, companionBotId: 'bot-a' });
    await ui.call(list, channel);
    await ui.call(set, channel, 'oc_1', { members: true });
    const key = imChatMemberSettingsBotId(channel, 'cli_1');
    ports.saved.set('feishu_bot_app_id', 'cli_2');
    ports.links.feishu = 'cli_2';
    await personalConnectionRegistered('feishuBot:registration-status', { status: 'pending' });
    expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(true);
    await expect(ui.call(list, channel)).resolves.toMatchObject({ connected: false, chats: [] });
    await personalConnectionRegistered('feishuBot:registration-status', { status: 'success' });
    expect(readImChatSettings(channel, key, 'oc_1')?.members).toBe(false);
    expect(readPersonalChannelChoice(channel).companionBotId).toBeNull();
    await expect(ui.call(list, channel)).resolves.toMatchObject({ connected: true });
  } finally {
    ports.release();
  }
});

it('rejects switching to a busy reply target after stop, restoring only the old transport', async () => {
  const ports = await installPersonalSources();
  ports.wecom.stop.mockImplementationOnce(async () => { ports.wecom.isBusy.mockReturnValue(true); });
  try {
    await expect(renderer().call(select, { channel: 'wecom', companionBotId: 'bot-a' })).rejects.toThrow('PERSONAL_BOT_BUSY');
    expect(readPersonalChannelChoice('wecom').companionBotId).toBeNull();
    expect(ports.wecom.start).toHaveBeenCalledOnce();
  } finally {
    ports.release();
  }
});

it('discards an in-flight credential replacement when a new source has already attached', async () => {
  const ports = await installPersonalSources();
  const ui = renderer();
  const channel = 'feishu';
  const retire = Promise.withResolvers<void>();
  try {
    await ui.call(select, { channel, companionBotId: 'bot-a' });
    await ui.call(list, channel);
    const changing = ports.routePersonalConnectionCall('feishuBot:save', () => retire.promise);
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow();
    const release = ports.attach();
    try {
      retire.resolve();
      await expect(changing).rejects.toThrow('PERSONAL_BOT_CHANGED');
      expect(readPersonalChannelChoice(channel).companionBotId).toBe('bot-a');
      await expect(ui.call(list, channel)).resolves.toMatchObject({ connected: true });
    } finally {
      release();
    }
  } finally {
    ports.release();
  }
});

it('retires the personal grant after BOT adoption and leaves other channels untouched', async () => {
  const ports = await installPersonalSources();
  const { personalConnectionAdopted } = await import('../../personalConnectionLifecycle');
  const { writeImChatSettings } = await import('../chatSettingsStore');
  try {
    const ui = renderer();
    for (const channel of ['wecom', 'feishu'] as const) {
      await ui.call(select, { channel, companionBotId: 'bot-a' });
      const key = imChatMemberSettingsBotId(channel, ports.links[channel]!);
      writeImChatSettings(channel, key, 'oc_1', { members: true }, null);
    }
    const key = imChatMemberSettingsBotId('wecom', 'wc_1');
    ports.saved.delete('wecom-bot-id');
    ports.links.wecom = null;
    await personalConnectionAdopted('wecom');
    expect(readImChatSettings('wecom', key, 'oc_1')?.members).toBe(false);
    expect(readPersonalChannelChoice('wecom').companionBotId).toBeNull();
    expect(readPersonalChannelChoice('feishu').companionBotId).toBe('bot-a');
    expect(readImChatSettings('feishu', imChatMemberSettingsBotId('feishu', 'cli_1'), 'oc_1')?.members).toBe(true);
  } finally {
    ports.release();
  }
});

it('requires a fresh read to overwrite the Feishu video setting changed in another window', async () => {
  const a = renderer();
  const b = renderer();
  const update = (ui: ReturnType<typeof renderer>, receiveTopicVideos: boolean) =>
    ui.call(set, 'feishu', 'oc_1', { receiveTopicVideos }, '项目群');
  await expect(update(b, true)).rejects.toThrow('PRECONDITION_FAILED');
  await a.call(list, 'feishu');
  await b.call(list, 'feishu');
  await expect(update(a, true)).resolves.toMatchObject({ receiveTopicVideos: true });
  await expect(update(b, false)).rejects.toThrow('PRECONDITION_FAILED');
  expect(readImChatSettings('feishu', 'app-1', 'oc_1')?.receiveTopicVideos).toBe(true);
  await b.call(list, 'feishu');
  await expect(update(b, false)).resolves.toMatchObject({ receiveTopicVideos: false });
  await expect(update(b, true)).resolves.toMatchObject({ receiveTopicVideos: true });
});
