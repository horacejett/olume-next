import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { getTableConfig } from 'drizzle-orm/sqlite-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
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
const { recentWorkdirs, projectAliases, sessions } = await import('../../../localDb/schema');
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
  h.root = await fs.mkdtemp(path.join(os.tmpdir(), 'im-personal-ipc-'));
  const raw = new Database(':memory:');
  for (const table of [sessions, recentWorkdirs, projectAliases]) {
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
    await expect(other.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, channel, 'oc_2', { members: true })).rejects.toThrow('PRECONDITION_FAILED');
    await expect(ui.call(set, channel, 'oc_1', { permissionMode: 'bypassPermissions' })).rejects.toThrow('INVALID_PARAMS');
    client.drizzle.$client.exec("UPDATE bot_profiles SET status='archived' WHERE id='bot-a'");
    await expect(ui.call(set, channel, 'oc_1', { members: true })).rejects.toThrow('BOT_INACTIVE');
    client.drizzle.$client.exec("UPDATE bot_profiles SET status='active' WHERE id='bot-a'");
    await expect(ui.call(set, channel, 'oc_1', { members: true, permissionMode: 'ask' })).resolves.toMatchObject({ members: true });
    for (let i = 0; i < 10; i++) expect(await gate.admit(member, notify)).toBe(true);
    expect(await gate.admit(member, notify)).toBe(false);
    await ui.call(resume, channel, 'oc_1');
    expect(await gate.admit(member, notify)).toBe(true);
    await other.call(list, channel);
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
