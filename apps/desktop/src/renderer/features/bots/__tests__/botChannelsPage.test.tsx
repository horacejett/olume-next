// @vitest-environment jsdom

import { __resetInstalledGhostsStoreForTest } from '@/cindy-brain/useInstalledGhosts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type {
  BotImConnectionListPayload,
  BotImConnectionView,
  BotImPluginConnectionView,
} from '../../../../shared/botImConnection';
import type { BotProfile } from '../botStore';

const mocks = vi.hoisted(() => ({
  confirm: vi.fn(async () => true),
  navigate: vi.fn(),
}));

vi.mock('react-router-dom', async (original) => ({ ...(await original<typeof import('react-router-dom')>()), useNavigate: () => mocks.navigate }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-i18next')>()),
  useTranslation: () => ({
    t: (key: string, opts?: Record<string, unknown>) =>
      opts ? `${key}:${JSON.stringify(opts)}` : key,
  }),
}));
vi.mock('@/components/ui/confirm-dialog-provider', () => ({
  useConfirmDialog: () => ({ confirm: mocks.confirm }),
}));

import { PersonalFeishuReplySection } from '@/components/settings/FeishuReplySettings';
import { BotChannelsPage } from '../BotChannelsPage';

function profile(id: string, name: string): BotProfile {
  return {
    id,
    name,
    description: '',
    avatar: '🧭',
    avatarColor: 'violet',
    enabled: true,
    status: 'active',
    skills: [],
    capabilities: {} as BotProfile['capabilities'],
    createdAt: 1,
    sessions: [],
  } as BotProfile;
}

const mia = profile('bot-1', 'Mia');

function connection(overrides: Partial<BotImConnectionView> = {}): BotImConnectionView {
  return {
    id: 'a1b2c3d4e5f6',
    botId: 'bot-1',
    channel: 'telegram',
    createdAt: 1,
    botContextId: '111',
    status: { kind: 'connected', appId: '111' },
    identity: { username: 'mia_bot', ownerUserId: '42' },
    ...overrides,
  };
}

function installApi(payload: BotImConnectionListPayload) {
  const api = {
    list: vi.fn(async () => payload),
    add: vi.fn(async () => ({
      connections: [...payload.connections, connection({ id: 'ffffffffffff', botContextId: '222' })],
      connection: connection({ id: 'ffffffffffff', botContextId: '222' }),
    })),
    remove: vi.fn(async () => ({ connections: [], archivedSessionIds: ['lane-1'] })),
    onChanged: vi.fn(() => () => undefined),
    ...groupsApi,
    ...lanesApi,
  };
  Object.assign(window, { electronAPI: { botImConnection: api } });
  return api;
}

/** 群聊小节的 IPC(可选: 旧 preload 没有时整节不显示)。 */
let groupsApi: {
  listGroups?: ReturnType<typeof vi.fn>;
  setGroupActivation?: ReturnType<typeof vi.fn>;
  setGroupMembers?: ReturnType<typeof vi.fn>;
} = {};

/** 隐藏任务小节的 IPC(可选: 旧 preload 没有时整节不显示)。 */
let lanesApi: {
  listLanes?: ReturnType<typeof vi.fn>;
  resetLane?: ReturnType<typeof vi.fn>;
} = {};

beforeEach(() => {
  mocks.confirm.mockReset();
  mocks.confirm.mockResolvedValue(true);
  groupsApi = {};
  lanesApi = {};
});
afterEach(() => { cleanup(); __resetInstalledGhostsStoreForTest(); mocks.navigate.mockClear(); });

const pluginId = '_ns__local__acme-chat';
const acmePlugin = {
  instanceKey: pluginId,
  enabled: true,
  manifest: { id: 'acme-chat', name: 'Acme Adapter', imEntrance: true, imEntranceMetadata: { name: 'Acme Chat' }, agent: { tasks: true, targets: true } },
};
const pluginConnection: BotImPluginConnectionView = {
  id: '111111111111', botId: mia.id, pluginId, name: 'Acme Chat', availability: 'enabled', status: { kind: 'connected' },
};

function installPluginRoster(ghosts: unknown[]) {
  const listeners = new Set<(payload: { ghosts: unknown[] }) => void>();
  Object.assign(window.electronAPI, {
    ghosts: {
      listSync: () => ({ ghosts }),
      onChanged: (listener: (payload: { ghosts: unknown[] }) => void) => {
        listeners.add(listener);
        return () => { listeners.delete(listener); };
      },
    },
  });
  return (next: unknown[]) => {
    ghosts = next;
    for (const listener of listeners) listener({ ghosts: next });
  };
}

async function choosePluginPlatform() {
  fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.add.button' }));
  const picker = within(screen.getByRole('dialog'));
  expect(picker.getByRole('heading', { name: 'bots.channels.plugin.platforms' })).toBeTruthy();
  fireEvent.click(picker.getByRole('button', { name: 'Acme Chat' }));
  return within(screen.getByRole('dialog'));
}

describe('BotChannelsPage', () => {
  it('offers plugin platforms in Add platform and requires an explicit connection', async () => {
    const api = installApi({ connections: [] });
    const bindPlugin = vi.fn(async () => ({ connections: [], pluginConnections: [pluginConnection] }));
    Object.assign(api, { bindPlugin });
    installPluginRoster([
      acmePlugin,
      { ...acmePlugin, instanceKey: 'disabled', enabled: false, manifest: { ...acmePlugin.manifest, name: 'Disabled' } },
      { ...acmePlugin, instanceKey: 'unapproved', manifest: { ...acmePlugin.manifest, agent: { tasks: true } } },
    ]);
    render(<BotChannelsPage bot={mia} />);
    expect(await screen.findByText('bots.channels.empty:{"name":"Mia"}')).toBeTruthy();
    expect(screen.queryByText('Acme Chat')).toBeNull();
    const dialog = await choosePluginPlatform();
    expect(bindPlugin).not.toHaveBeenCalled();
    const submit = dialog.getByRole('button', { name: 'bots.channels.plugin.bind.action' }) as HTMLButtonElement;
    expect(dialog.getByText('bots.channels.plugin.bind.privateAccess:{"name":"Mia"}')).toBeTruthy();
    fireEvent.change(dialog.getByLabelText('bots.channels.plugin.bind.senderLabel'), { target: { value: 'sender-42' } });
    expect(submit.disabled).toBe(true);
    expect(dialog.getByRole('alert').textContent).toBe('bots.channels.plugin.bind.pairRequired');
    fireEvent.change(dialog.getByLabelText('bots.channels.plugin.bind.routeLabel'), { target: { value: 'account:direct:42' } });
    fireEvent.click(submit);
    await screen.findByText('bots.channels.status.connected');
    expect(bindPlugin).toHaveBeenCalledWith({
      channel: 'plugin', botId: mia.id, pluginId, ownerSenderId: 'sender-42', ownerRouteKey: 'account:direct:42',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'bots.channels.add.button' })));
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Acme Chat' })).toBeNull();
  });

  it('offers one-click pairing candidates in the plugin bind dialog with collapsible manual fallback', async () => {
    const api = installApi({
      connections: [],
      pluginPairingCandidates: {
        [pluginId]: [
          { label: 'Alice (10001)', senderId: '10001', routeKey: 'acme:dm:10001' },
        ],
      },
    });
    const bindPlugin = vi.fn(async () => ({
      connections: [],
      pluginConnections: [{ ...pluginConnection, ownerSenderId: '10001', ownerRouteKey: 'acme:dm:10001' }],
    }));
    Object.assign(api, { bindPlugin });
    installPluginRoster([acmePlugin]);
    render(<BotChannelsPage bot={mia} />);
    await screen.findByText('bots.channels.empty:{"name":"Mia"}');
    const dialog = await choosePluginPlatform();
    expect(dialog.queryByLabelText('bots.channels.plugin.bind.senderLabel')).toBeNull();
    fireEvent.click(dialog.getByRole('radio', { name: /Alice \(10001\)/ }));
    fireEvent.click(dialog.getByRole('button', { name: 'bots.channels.plugin.bind.manualToggle' }));
    expect(dialog.getByLabelText<HTMLInputElement>('bots.channels.plugin.bind.senderLabel').value).toBe('10001');
    expect(dialog.getByLabelText<HTMLInputElement>('bots.channels.plugin.bind.routeLabel').value).toBe('acme:dm:10001');
    fireEvent.click(dialog.getByRole('button', { name: 'bots.channels.plugin.bind.action' }));
    await waitFor(() => expect(bindPlugin).toHaveBeenCalledWith({
      channel: 'plugin',
      botId: mia.id,
      pluginId,
      ownerSenderId: '10001',
      ownerRouteKey: 'acme:dm:10001',
    }));
  });

  it('prefills, saves and clears private chat access on the same connection', async () => {
    const paired = { ...pluginConnection, ownerSenderId: 'a'.repeat(129), ownerRouteKey: 'r'.repeat(256) };
    const api = installApi({ connections: [], pluginConnections: [paired] });
    const bindPlugin = vi.fn(async (input: { ownerSenderId?: string; ownerRouteKey?: string }) => ({
      connections: [], pluginConnections: [{ ...pluginConnection, ownerSenderId: input.ownerSenderId, ownerRouteKey: input.ownerRouteKey }],
    }));
    Object.assign(api, { bindPlugin });
    installPluginRoster([acmePlugin]);
    render(<BotChannelsPage bot={mia} />);
    await screen.findByText('bots.channels.plugin.privateChatConfigured');
    const openEdit = () => {
      fireEvent.click(screen.getByRole('button', { name: /^bots\.channels\.plugin\.edit\.title:/ }));
      const dialog = within(screen.getByRole('dialog'));
      return {
        sender: dialog.getByLabelText<HTMLInputElement>('bots.channels.plugin.bind.senderLabel'),
        route: dialog.getByLabelText<HTMLInputElement>('bots.channels.plugin.bind.routeLabel'),
        save: dialog.getByRole<HTMLButtonElement>('button', { name: 'bots.channels.plugin.edit.action' }),
      };
    };
    let { sender, route, save } = openEdit();
    expect(sender.value).toBe(paired.ownerSenderId);
    expect(route.value).toBe(paired.ownerRouteKey);
    expect(save.disabled).toBe(true);
    const validSender = 'b'.repeat(128);
    fireEvent.change(sender, { target: { value: validSender } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const target = { channel: 'plugin', botId: mia.id, pluginId, connectionId: pluginConnection.id };
    expect(bindPlugin).toHaveBeenLastCalledWith({ ...target, ownerSenderId: validSender, ownerRouteKey: paired.ownerRouteKey });

    ({ sender, route, save } = openEdit());
    expect(sender.value).toBe(validSender);
    expect(route.value).toBe(paired.ownerRouteKey);
    fireEvent.change(sender, { target: { value: '' } });
    expect(save.disabled).toBe(true);
    fireEvent.change(route, { target: { value: '' } });
    fireEvent.click(save);
    await screen.findByText('bots.channels.plugin.privateChatUnconfigured');
    expect(bindPlugin).toHaveBeenLastCalledWith(target);
    expect(api.remove).not.toHaveBeenCalled();
    expect(screen.getByText('bots.channels.status.connected')).toBeTruthy();
  });

  it('opens plugin settings from the connection dialog without saving', async () => {
    const api = installApi({ connections: [] });
    const bindPlugin = vi.fn();
    Object.assign(api, { bindPlugin });
    installPluginRoster([acmePlugin]);
    render(<BotChannelsPage bot={mia} />);
    const dialog = await choosePluginPlatform();
    fireEvent.click(dialog.getByRole('button', { name: 'bots.channels.plugin.bind.openSettings' }));
    expect(mocks.navigate).toHaveBeenCalledWith('/plugins?ghost=' + encodeURIComponent(pluginId));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bindPlugin).not.toHaveBeenCalled();
  });

  it('keeps recovery actions available through disable, uninstall and re-enable', async () => {
    const api = installApi({ connections: [], pluginConnections: [pluginConnection] });
    Object.assign(api, { bindPlugin: vi.fn() });
    const publishRoster = installPluginRoster([acmePlugin]);
    render(<BotChannelsPage bot={mia} />);
    function publish(availability: BotImPluginConnectionView['availability']) {
      api.list.mockResolvedValue({ connections: [], pluginConnections: [{ ...pluginConnection, availability }] });
      act(() => publishRoster(availability === 'uninstalled' ? [] : [{ ...acmePlugin, enabled: availability === 'enabled' }]));
    }
    publish('disabled');
    expect(await screen.findByText('bots.channels.plugin.disabled')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'bots.channels.plugin.settings' }));
    expect(mocks.navigate).toHaveBeenLastCalledWith(`/plugins?ghost=${encodeURIComponent(pluginId)}`);
    publish('uninstalled');
    expect(await screen.findByText('bots.channels.plugin.uninstalled')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'bots.channels.plugin.find' }));
    expect(mocks.navigate).toHaveBeenLastCalledWith('/plugins');
    publish('enabled');
    expect(await screen.findByText('bots.channels.status.connected')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^bots\.channels\.removeAria:/ }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith({ id: pluginConnection.id }));
    expect(await screen.findByText('bots.channels.empty:{"name":"Mia"}')).toBeTruthy();
    expect(screen.queryByText('bots.channels.status.connected')).toBeNull();
  });


  it('keeps both Feishu switches on by default and saves only this connection', async () => {
    const item = connection({ channel: 'feishu', service: 'lark' });
    const api = installApi({ connections: [item, connection({ id: 'bbbbbbbbbbbb' })] });
    const setFeishuReplySetting = vi.fn(async () => ({
      connections: [{ ...item, feishuReply: { progressCard: false } }],
    }));
    Object.assign(api, { setFeishuReplySetting });
    render(<BotChannelsPage bot={mia} />);
    const progress = await screen.findByRole('switch', { name: 'bots.channels.feishuReply.progressCard' });
    const reactions = screen.getByRole('switch', { name: 'bots.channels.feishuReply.reactions' });
    expect(progress.getAttribute('aria-checked')).toBe('true');
    expect(reactions.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(progress);
    await waitFor(() => expect(progress.getAttribute('aria-checked')).toBe('false'));
    expect(setFeishuReplySetting).toHaveBeenCalledExactlyOnceWith({ id: item.id, setting: 'progressCard', enabled: false });
    expect(reactions.getAttribute('aria-checked')).toBe('true');
  });

  it('reads and saves personal Feishu settings independently of BOT connections', async () => {
    const api = installApi({ connections: [], personalFeishuReply: { reactions: false } });
    const setFeishuReplySetting = vi.fn(async () => ({ connections: [] }));
    Object.assign(api, { setFeishuReplySetting });
    render(<PersonalFeishuReplySection />);
    const reactions = screen.getByRole('switch', { name: 'bots.channels.feishuReply.reactions' });
    await waitFor(() => expect(reactions.getAttribute('aria-checked')).toBe('false'));
    fireEvent.click(reactions);
    await waitFor(() => expect(reactions.getAttribute('aria-checked')).toBe('true'));
    expect(setFeishuReplySetting).toHaveBeenCalledExactlyOnceWith({ id: 'personal', setting: 'reactions', enabled: true });
  });

  it('omits Feishu switches when a previous preload cannot persist them', async () => {
    installApi({ connections: [connection({ channel: 'feishu' })] });
    render(<BotChannelsPage bot={mia} />);
    await screen.findByText('bots.channels.remove');
    expect(screen.queryByRole('switch', { name: 'bots.channels.feishuReply.progressCard' })).toBeNull();
  });

  it('offers Discord member admission only on the selected BOT connection and can revoke it', async () => {
    const discord = connection({ channel: 'discord' });
    const api = installApi({ connections: [discord, connection({ id: 'bbbbbbbbbbbb' })] });
    const listing = { connectionId: discord.id, accessVersion: 2, online: true,
      guilds: [{ id: '11', name: 'Guild', channels: [] }],
      access: { channels: [], guilds: [{ guildId: '11', enabled: true, mode: 'all' }] } };
    const listDiscordChannels = vi.fn(async () => listing);
    const setDiscordChannelAccess = vi.fn(async ({ access }: { access: unknown }) => ({ ...listing, access }));
    Object.assign(api, { listDiscordChannels, setDiscordChannelAccess });
    render(<BotChannelsPage bot={mia} />);
    const open = await screen.findByRole('button', { name: /discordBot.channels.title/ });
    expect(open.id).toBe('');
    expect(open.getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(open);
    expect(await screen.findByText(/discordBot.channels.members.notice.*Mia/)).toBeTruthy();
    expect(listDiscordChannels).toHaveBeenCalledWith({ id: discord.id });
    expect(listDiscordChannels).toHaveBeenCalledTimes(1);
    fireEvent.click(await screen.findByRole('button', { name: /discordBot.channels.guild.more/ }));
    const members = await screen.findByRole('switch', { name: /members.guildAria/ });
    expect(members.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(members);
    await waitFor(() => expect(setDiscordChannelAccess).toHaveBeenLastCalledWith({ id: discord.id, access: {
      channels: [], guilds: [{ guildId: '11', enabled: true, mode: 'all', allowMembers: true }],
    } }));
    fireEvent.click(members);
    await waitFor(() => expect(setDiscordChannelAccess).toHaveBeenLastCalledWith({ id: discord.id, access: listing.access }));
  });

  it('hides Discord editing on older preloads without both connection methods', async () => {
    const api = installApi({ connections: [connection({ channel: 'discord' })] });
    const listDiscordChannels = vi.fn();
    Object.assign(api, { listDiscordChannels });
    render(<BotChannelsPage bot={mia} />);
    await screen.findByText('bots.channels.remove');
    expect(screen.queryByText('settings.discordBot.channels.title')).toBeNull();
    expect(listDiscordChannels).not.toHaveBeenCalled();
  });

  // Upstream group member checkbox via the actual BOT settings card.
  it('saves pending Telegram approvals and revokes them separately from always-on', async () => {
    const save = vi.fn()
      .mockResolvedValueOnce({ status: 'approved', revision: 'second' })
      .mockResolvedValueOnce({ status: 'denied', revision: 'third' });
    groupsApi = {
      listGroups: vi.fn(async () => ({ connectionId: 'a1b2c3d4e5f6', groups: [{
        chatId: '-1001', chatName: 'Ops', activation: 'always', approval: { status: 'pending', revision: 'first' },
      }] })),
      setGroupActivation: vi.fn(),
      setGroupMembers: save,
    };
    installApi({ connections: [connection()] });
    render(<BotChannelsPage bot={mia} />);
    const check = () => screen.getByRole('checkbox', { name: /members.label/ }) as HTMLInputElement;
    await screen.findByText('settings.telegramBot.groups.members.pending');
    expect(check().checked).toBe(false);
    fireEvent.click(check());
    await waitFor(() => expect(check().checked).toBe(true));
    expect(save).toHaveBeenCalledWith({ id: 'a1b2c3d4e5f6', chatId: '-1001', members: true, revision: 'first' });
    fireEvent.click(check());
    await waitFor(() => expect(check().checked).toBe(false));
    expect(save).toHaveBeenCalledWith({ id: 'a1b2c3d4e5f6', chatId: '-1001', members: false, revision: 'second' });
    expect(groupsApi.setGroupActivation).not.toHaveBeenCalled();
  });

  it('lets the owner switch a known group to always-on per connection, and hides the section without groups', async () => {
    let activation: 'mention' | 'always' = 'mention';
    const groups = () => ({
      connectionId: 'a1b2c3d4e5f6',
      groups: [{ chatId: '-1001', chatName: 'Hulu Report', activation }],
    });
    groupsApi = {
      listGroups: vi.fn(async () => groups()),
      setGroupActivation: vi.fn(async (payload: { mode: 'mention' | 'always' }) => {
        activation = payload.mode;
        return groups();
      }),
    };
    installApi({ connections: [connection()] });
    render(<BotChannelsPage bot={mia} />);

    expect(await screen.findByText('Hulu Report')).toBeTruthy();
    expect(screen.getByText('bots.channels.groups.hint:{"name":"Mia"}')).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: 'bots.channels.groups.mode.always' }));
    await waitFor(() =>
      expect(groupsApi.setGroupActivation).toHaveBeenCalledWith({
        id: 'a1b2c3d4e5f6',
        chatId: '-1001',
        mode: 'always',
      }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole('radio', { name: 'bots.channels.groups.mode.always' }).getAttribute('aria-checked'),
      ).toBe('true'),
    );
  });

  it('shows plugin conversations but never offers a reset of the canonical task', async () => {
    const lanes = [
      { sessionId: 's-main', kind: 'owner-dm', chatId: null, threadId: null, name: null, state: 'idle', lastActivityAt: null, contextMessageCount: 0 },
      { sessionId: 's-group', kind: 'group', chatId: '-1001', threadId: null, name: 'Hulu Report', state: 'failed', lastActivityAt: null, contextMessageCount: 0 },
    ];
    lanesApi = {
      listLanes: vi.fn(async () => ({ connectionId: pluginConnection.id, lanes })),
      resetLane: vi.fn(async () => ({ connectionId: pluginConnection.id, lanes })),
    };
    installApi({ connections: [], pluginConnections: [pluginConnection] });
    render(<BotChannelsPage bot={{ ...mia, canonicalSessionId: 's-main' }} />);
    const reset = await screen.findByRole('button', { name: 'bots.channels.lanes.resetAria:{"lane":"Hulu Report"}' });
    expect(screen.getAllByRole('button', { name: /bots.channels.lanes.resetAria/ })).toHaveLength(1);
    fireEvent.click(reset);
    await waitFor(() => expect(lanesApi.resetLane).toHaveBeenCalledWith({ id: pluginConnection.id, sessionId: 's-group' }));
  });

  it('starts one hidden task over through the connection it belongs to', async () => {
    const lanes = [
      { sessionId: 's-main', kind: 'owner-dm', chatId: null, threadId: null, name: null, state: 'idle', lastActivityAt: null, contextMessageCount: 0 },
      { sessionId: 's-group', kind: 'group', chatId: '-1001', threadId: null, name: 'Hulu Report', state: 'failed', lastActivityAt: null, contextMessageCount: 0 },
    ];
    lanesApi = {
      listLanes: vi.fn(async () => ({ connectionId: 'a1b2c3d4e5f6', lanes })),
      resetLane: vi.fn(async () => ({ connectionId: 'a1b2c3d4e5f6', lanes })),
    };
    installApi({ connections: [connection()] });
    render(<BotChannelsPage bot={mia} />);

    fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.lanes.resetAria:{"lane":"Hulu Report"}' }));
    await waitFor(() =>
      expect(lanesApi.resetLane).toHaveBeenCalledWith({ id: 'a1b2c3d4e5f6', sessionId: 's-group' }),
    );
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'bots.channels.lanes.resetConfirm.description:{"name":"Mia"}' }),
    );
    expect(await screen.findByRole('status')).toBeTruthy();
    expect(lanesApi.resetLane).toHaveBeenCalledTimes(1);
  });

  it('does not start a hidden task over when the owner cancels', async () => {
    mocks.confirm.mockResolvedValue(false);
    lanesApi = {
      listLanes: vi.fn(async () => ({
        connectionId: 'a1b2c3d4e5f6',
        lanes: [{ sessionId: 's-main', kind: 'owner-dm', chatId: null, threadId: null, name: null, state: 'running', lastActivityAt: null, contextMessageCount: 0 }],
      })),
      resetLane: vi.fn(),
    };
    installApi({ connections: [connection()] });
    render(<BotChannelsPage bot={mia} />);

    fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.lanes.resetAria:{"lane":"bots.channels.lanes.ownerName"}' }));
    await waitFor(() =>
      expect(mocks.confirm).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'bots.channels.lanes.resetConfirm.ownerDescription:{"name":"Mia"}' }),
      ),
    );
    expect(lanesApi.resetLane).not.toHaveBeenCalled();
    expect(screen.getByText('bots.channels.lanes.empty:{"name":"Mia"}')).toBeTruthy();
  });

  it('does not render the groups section when the bot has not seen any group yet', async () => {
    groupsApi = {
      listGroups: vi.fn(async () => ({ connectionId: 'a1b2c3d4e5f6', groups: [] })),
      setGroupActivation: vi.fn(),
    };
    installApi({ connections: [connection()] });
    render(<BotChannelsPage bot={mia} />);
    await screen.findByText('@mia_bot');
    await waitFor(() => expect(groupsApi.listGroups).toHaveBeenCalled());
    expect(screen.queryByText('bots.channels.groups.title')).toBeNull();
  });

  it('shows the empty state and the external / shared-memory notes', async () => {
    installApi({ connections: [] });
    render(<BotChannelsPage bot={mia} />);

    expect(await screen.findByText('bots.channels.empty:{"name":"Mia"}')).toBeTruthy();
    expect(screen.getByText('bots.channels.externalNote:{"name":"Mia"}')).toBeTruthy();
    expect(screen.getByText('bots.channels.sharedMemoryNote:{"name":"Mia"}')).toBeTruthy();
  });

  it('lists only this teammate’s connections with identity and status, and removes after confirmation', async () => {
    const api = installApi({
      connections: [
        connection(),
        connection({
          id: 'b2c3d4e5f6a1',
          botId: 'bot-2',
          channel: 'feishu',
          service: 'lark',
          botContextId: 'cli_other',
          status: { kind: 'idle' },
          identity: { username: null, ownerUserId: null },
        }),
        connection({
          id: 'c3d4e5f6a1b2',
          channel: 'feishu',
          service: 'lark',
          botContextId: 'cli_a1b2c3d4e5f6',
          status: { kind: 'error', reason: 'app secret rejected' },
          identity: { username: null, ownerUserId: null },
        }),
      ],
    });
    render(<BotChannelsPage bot={mia} />);

    const list = await screen.findByRole('list');
    const rows = within(list).getAllByRole('listitem');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('bots.channels.platform.telegram')).toBeTruthy();
    expect(within(rows[0]!).getByText('@mia_bot')).toBeTruthy();
    expect(within(rows[0]!).getByText(/bots\.channels\.status\.connected/)).toBeTruthy();
    expect(within(rows[1]!).getByText('bots.channels.platform.lark')).toBeTruthy();
    expect(within(rows[1]!).getByText('cli_a1b2••••e5f6')).toBeTruthy();
    expect(within(rows[1]!).getByText(/bots\.channels\.status\.error · app secret rejected/)).toBeTruthy();

    fireEvent.click(within(rows[0]!).getByRole('button', { name: /bots\.channels\.removeAria/ }));
    await waitFor(() => expect(api.remove).toHaveBeenCalledWith({ id: 'a1b2c3d4e5f6' }));
    expect(mocks.confirm).toHaveBeenCalledWith(
      expect.objectContaining({ description: 'bots.channels.removeConfirm.description:{"name":"Mia"}' }),
    );
    expect(await screen.findByText('bots.channels.empty:{"name":"Mia"}')).toBeTruthy();
  });

  it('adds a Telegram bot from its token and owner id', async () => {
    const api = installApi({ connections: [] });
    render(<BotChannelsPage bot={mia} />);

    fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.add.button' }));
    const dialog = await screen.findByRole('dialog');
    const submit = within(dialog).getByRole('button', { name: 'bots.channels.add.confirm' });
    expect((submit as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.telegram.tokenLabel'), {
      target: { value: 'not a token' },
    });
    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.telegram.ownerLabel'), {
      target: { value: '4242' },
    });
    fireEvent.click(submit);
    expect(await within(dialog).findByRole('alert')).toHaveProperty(
      'textContent',
      'bots.channels.add.errors.invalidToken',
    );
    expect(api.add).not.toHaveBeenCalled();

    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.telegram.tokenLabel'), {
      target: { value: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    });
    fireEvent.click(submit);
    await waitFor(() =>
      expect(api.add).toHaveBeenCalledWith({
        botId: 'bot-1',
        channel: 'telegram',
        token: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        ownerUserId: '4242',
      }),
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(within(await screen.findByRole('list')).getAllByRole('listitem')).toHaveLength(1);
  });

  it('offers the bot already set up in Cindy first, and moves it without asking for credentials', async () => {
    const api = Object.assign(installApi({ connections: [] }), {
      listAdoptable: vi.fn(async () => ({ bots: [{ channel: 'telegram', identity: '@mia_bot' }] })),
      adopt: vi.fn(async () => ({ connections: [connection()], connection: connection() })),
    });
    render(<BotChannelsPage bot={mia} />);

    fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.add.button' }));
    const dialog = await screen.findByRole('dialog');
    const existing = await within(dialog).findByRole('radio', { name: /bots\.channels\.add\.source\.existing/ });
    expect(existing.getAttribute('aria-checked')).toBe('true');
    expect(existing.textContent).toContain('@mia_bot');
    expect(within(dialog).queryByLabelText('bots.channels.add.telegram.tokenLabel')).toBeNull();

    // Entering new credentials stays one click away.
    fireEvent.click(within(dialog).getByRole('radio', { name: 'bots.channels.add.source.manual' }));
    expect(within(dialog).getByLabelText('bots.channels.add.telegram.tokenLabel')).toBeTruthy();
    fireEvent.click(existing);
    fireEvent.click(within(dialog).getByRole('button', { name: 'bots.channels.add.confirm' }));
    await waitFor(() => expect(api.adopt).toHaveBeenCalledWith({ botId: 'bot-1', channel: 'telegram' }));
    expect(api.add).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('switches to the Feishu form and explains a connect failure in place', async () => {
    const api = installApi({ connections: [] });
    api.add.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'botImConnection:add': Error: [PRECONDITION_FAILED] CONNECT_FAILED: invalid app secret",
      ),
    );
    render(<BotChannelsPage bot={mia} />);

    fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.add.button' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('radio', { name: /bots\.channels\.platform\.feishu/ }));
    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.feishu.appIdLabel'), {
      target: { value: 'cli_abc' },
    });
    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.feishu.appSecretLabel'), {
      target: { value: 'secret' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'bots.channels.add.confirm' }));

    await waitFor(() =>
      expect(api.add).toHaveBeenCalledWith({
        botId: 'bot-1',
        channel: 'feishu',
        appId: 'cli_abc',
        appSecret: 'secret',
        service: 'feishu',
      }),
    );
    expect(await within(dialog).findByRole('alert')).toHaveProperty(
      'textContent',
      'bots.channels.add.errors.connectFailed:{"reason":"invalid app secret"}',
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('tells the user when the same bot is already connected on this computer', async () => {
    const api = installApi({ connections: [] });
    api.add.mockRejectedValueOnce(
      new Error(
        "Error invoking remote method 'botImConnection:add': Error: [PRECONDITION_FAILED] TOKEN_IN_USE: already connected",
      ),
    );
    render(<BotChannelsPage bot={mia} />);

    fireEvent.click(await screen.findByRole('button', { name: 'bots.channels.add.button' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.telegram.tokenLabel'), {
      target: { value: '123456:ABCDEFGHIJKLMNOPQRSTUVWXYZ' },
    });
    fireEvent.change(within(dialog).getByLabelText('bots.channels.add.telegram.ownerLabel'), {
      target: { value: '4242' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'bots.channels.add.confirm' }));
    expect(await within(dialog).findByRole('alert')).toHaveProperty(
      'textContent',
      'bots.channels.add.errors.conflict',
    );
  });
});
