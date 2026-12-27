import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { DiscordIM, type IMHost } from '@cindy/im';
import { expect, it, vi } from 'vitest';
import { discordChannelAccessStore as access } from '../../im/discord/channelAccessStore.js';
import { discordFinalTextStorage } from '../../im/discord/finalTextStorage.js';
import { createDesktopImOutboundAdapter } from '../imOutboundAdapters.js';
import { createImOutboundMcpServer } from '../imOutboundMcpServer.js';
import { createPersonalImOutbound } from '../imOutboundPersonal.desktop.js';

const state = vi.hoisted(() => ({ root: '', owner: 'owner-a', revision: 'first', im: null as DiscordIM | null }));
vi.mock('../../im/host.js', () => ({ get discordIm() { return state.im; } }));
vi.mock('../../im/shared/channelGroupWindow.js', () => ({}));
vi.mock('../../im/telegram/groupWindow.js', () => ({}));
vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => state.owner, isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../im/ownerScopedStorage', () => ({
  ownerScopedImUserDataPath: (...parts: string[]) => path.join(state.root, state.owner, ...parts),
  ownerScopedImSecretRevision: () => state.revision,
}));
vi.mock('../../localDb/client/current.js', () => ({}));
vi.mock('electron', () => ({ app: { getPath: () => state.root } }));

// 使用上游 guildChannels 和 operations 的模拟传输层，保留真实 SDK、授权存储和 MCP 路由。
it('个人 Discord 通过 MCP 只向已授权目标发送，换号、换绑及撤权后重新授权都使在途请求失效', async () => {
  state.root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-discord-'));
  const host: IMHost = {
    paths: { feishuMediaDir: state.root },
    secrets: {
      write: () => true, read: key => key === 'discord-owner-user-id' ? '1' : null,
      remove: vi.fn(), isAvailable: () => true,
    },
    ipc: { throwIpcError: (_code, message) => { throw new Error(message); }, handle: vi.fn(), broadcast: vi.fn() },
    httpPostForm: async () => ({ status: 200, body: {} }),
    accountScope: {
      capture: () => state.owner, isCurrent: token => token === state.owner,
      run: async (_token, operation) => operation(),
    },
  };
  const parent = {
    id: '20', guildId: '10', type: 0, name: '巡检', isTextBased: () => true, isSendable: () => true,
    messages: {}, permissionsFor: () => ({ has: () => true }), send: vi.fn(async () => ({ id: '91' })),
  };
  const thread = { ...parent, id: '30', type: 11, parentId: '20', name: '一班' };
  const hidden = { ...parent, id: '40', name: '其他' };
  const channels = {
    cache: new Map([['20', parent], ['30', thread], ['40', hidden]]),
    fetch: vi.fn(async (id: string) => id === '30' ? thread : parent),
  };
  const users = { createDM: vi.fn(async () => ({ id: '11', recipientId: '1', isTextBased: () => true, messages: {} })) };
  const rest = { post: vi.fn(async () => ({ id: '90' })) };
  const granted = { channels: [{ guildId: '10', channelId: '20' }] };
  let online!: () => void;
  const im = state.im = new DiscordIM(host, {
    channelAccess: access, finalTextStorage: () => discordFinalTextStorage('personal', true), lifecycleAnnouncementDefault: false,
    gatewayFactory: events => {
      online = () => events.onStatus({ kind: 'connected', appId: '2' });
      return {
        connect: vi.fn(), destroy: vi.fn(), appId: '2', botTag: 'test',
        client: { user: { id: '2' }, rest, channels, users } as never,
      };
    },
  });
  const server = createImOutboundMcpServer({
    getSessionContext: () => ({ agentKind: 'claude', sessionId: 's', sessionInstanceId: 'i', workingDir: state.root }),
    authorizeCaller: async () => ({ assertCurrent: () => undefined }),
    authorizeFile: async () => false,
    adapter: createDesktopImOutboundAdapter(vi.fn(), createPersonalImOutbound()),
  });
  const client = new Client({ name: 'olume-test', version: '1' });
  const [tx, sx] = InMemoryTransport.createLinkedPair();
  const call = async (name: string, args: Record<string, unknown>) => {
    const output = await client.callTool({ name, arguments: args });
    return JSON.parse((output.content as Array<{ text: string }>)[0]!.text);
  };
  try {
    await im.init();
    online();
    await Promise.all([server.connect(sx), client.connect(tx)]);
    const list = () => call('list_targets', { channel: 'discord', transport: 'personal' });
    expect((await list()).targets).toHaveLength(1);
    access.write(granted);
    const { targets } = await list();
    expect(targets).toHaveLength(3);
    const send = (id: string, key: string) => call('send_message', {
      target_id: id, text: '巡检', idempotency_key: key,
    });
    const dmId: string = targets[0].target_id;
    expect(await send(dmId.replace(/:1$/, ':8'), 'example-forged')).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(users.createDM).not.toHaveBeenCalled();
    expect(await send(dmId, 'example-dm')).toMatchObject({ ok: true, messageId: '90' });
    expect(users.createDM).toHaveBeenCalledWith('1');
    expect(rest.post).toHaveBeenCalledWith('/channels/11/messages', expect.anything());
    rest.post.mockClear();
    const id = targets[2].target_id;
    expect(await send(id, 'example-1')).toMatchObject({ ok: true, messageId: '90' });
    expect(await send(id, 'example-1')).toMatchObject({ ok: true });
    expect(rest.post).toHaveBeenCalledWith('/channels/30/messages', expect.objectContaining({
      body: { content: '巡检', allowed_mentions: { parse: [] } },
    }));
    const file = path.join(state.root, '报告.pdf');
    await fs.writeFile(file, '%PDF-synthetic');
    expect(await call('send_file', { target_id: id, path: file })).toMatchObject({ ok: true, messageId: '91' });
    expect(parent.send).toHaveBeenCalledOnce();
    channels.fetch.mockImplementationOnce(async () => {
      access.write({ channels: [] });
      access.write(granted);
      return thread;
    });
    expect(await send(id, 'example-2')).toMatchObject({ ok: false });
    expect(channels.fetch).toHaveBeenCalledTimes(3);
    channels.fetch.mockImplementationOnce(async () => { state.revision = 'next'; return thread; });
    expect(await send(id, 'example-3')).toMatchObject({ ok: false });
    channels.fetch.mockImplementationOnce(async () => { state.owner = 'owner-b'; return thread; });
    expect(await send(id, 'example-4')).toMatchObject({ ok: false });
    expect(channels.fetch).toHaveBeenCalledTimes(5);
    expect(rest.post).toHaveBeenCalledOnce();
  } finally {
    await client.close();
    await server.close();
    await im.dispose();
    await fs.rm(state.root, { recursive: true, force: true });
  }
});
