import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createDesktopImOutboundAdapter } from '../imOutboundAdapters.js';
import { createImOutboundMcpServer } from '../imOutboundMcpServer.js';
import { createPersonalImOutbound, hasPersonalImOutbound } from '../imOutboundPersonal.desktop.js';

const state = vi.hoisted(() => ({
  connected: true, owner: 'owner', bot: 'bot',
  text: vi.fn(async () => ({ messageId: 'text-1', messageIds: ['text-1'], renderedMode: 'plain_text' })),
  file: vi.fn(async (_id: string, file: string, _name: string, opts: { deliveryCurrent(): boolean }) => {
    expect(opts.deliveryCurrent()).toBe(true);
    expect(await fs.readFile(file, 'utf8')).toBe('%PDF-synthetic');
    return { ok: true, messageId: 'file-1' };
  }),
}));
vi.mock('../../im/host.js', () => {
  const channel = {
    getStatus: () => ({ kind: state.connected ? 'connected' : 'disconnected' }),
    getOwnerUserId: () => state.owner,
    sendText: state.text, sendMarkdownText: state.text,
  };
  return {
    discordIm: { getStatus: () => ({ kind: 'disconnected' }) },
    telegramIm: {
      ...channel, get botContextId() { return state.bot; },
      getBotUsername: () => 'test', sendOutboundMarkdown: state.text,
    },
    wechatIm: { ...channel, getMostRecentPeerId: async () => state.owner },
    feishuIm: {
      ...channel, getBotAppId: () => state.bot, getOwnerOpenId: () => state.owner, sendProactiveText: state.text,
      callApi: async () => ({ data: { items: [{ chat_id: 'oc_group', name: '巡检' }] } }),
      fetchChatHistoryPage: async () => ({ messages: [{ messageId: 'r', text: '巡检完成', attachments: [] }] }),
      getMessage: async () => ({ chat_id: 'oc_other' }),
    },
    wecomIm: { ...channel, getConfigState: () => ({ botId: state.bot }), sendFile: state.file },
    dingtalkIm: { ...channel, getPublicState: () => ({ appKey: state.bot }) },
  };
});
vi.mock('../../im/telegram/groupWindow.js', () => ({
  listTelegramKnownGroups: async () => [{ chatId: '-1001', chatName: '巡检' }],
  readTelegramLocalMessages: async () => [{ messageId: 'r', author: 'test', fileNames: [], text: '巡检完成' }],
}));
vi.mock('../../localDb/client/current.js', () => ({
  getDbClient: () => ({ drizzle: { select: () => ({ from: () => ({ where: async () => [] }) }) } }),
}));
vi.mock('../../im/shared/channelGroupWindow.js', () => {
  const window = {
    listKnownGroups: async () => [{ chatId: 'group-1', chatName: '巡检' }],
    readRecentMessages: async () => [{ messageId: 'r', author: 'test', fileNames: [], text: '巡检完成' }],
  };
  return { DINGTALK_PERSONAL_GROUP_WINDOW: window, WECOM_PERSONAL_GROUP_WINDOW: window };
});

afterEach(() => {
  vi.clearAllMocks();
  Object.assign(state, { connected: true, owner: 'owner', bot: 'bot' });
});

it.each(['wecom', 'dingtalk', 'telegram', 'wechat', 'feishu'])('%s 个人通道通过 MCP 查找本人、发送与读取群历史，换绑后拒绝旧目标', async channel => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-send-test-'));
  const server = createImOutboundMcpServer({
    getSessionContext: () => ({ agentKind: 'claude', sessionId: 's', sessionInstanceId: 'i', workingDir: root }),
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
    await Promise.all([server.connect(sx), client.connect(tx)]);
    expect(hasPersonalImOutbound()).toBe(true);
    const { targets } = await call('list_targets', { channel, transport: 'personal' });
    expect(targets).toHaveLength(channel === 'wechat' ? 1 : 2);
    const [owner, group] = targets;
    const send = { target_id: owner.target_id, text: '巡检', idempotency_key: 'example-001' };
    expect(await call('send_message', send)).toMatchObject({ ok: true, messageId: 'text-1' });
    expect(await call('send_message', send)).toMatchObject({ ok: true });
    expect(state.text).toHaveBeenCalledOnce();
    expect(state.text).toHaveBeenCalledWith('owner', '巡检', expect.objectContaining({ assertCurrent: expect.any(Function) }));
    if (group) expect(await call('read_messages', { target_id: group.target_id })).toMatchObject({
      ok: true, source: channel === 'feishu' ? 'live_api' : 'local_cache', messages: [{ text: '巡检完成' }],
    });
    expect(owner.can_send_file).toBe(channel !== 'dingtalk');
    if (channel === 'feishu') {
      expect(await call('send_message', {
        ...send, target_id: group.target_id, reply_to_message_id: 'wrong', idempotency_key: 'example-cross',
      })).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    }
    if (channel === 'wecom') {
      const file = path.join(root, '报告.pdf');
      await fs.writeFile(file, '%PDF-synthetic');
      expect(await call('send_file', { target_id: owner.target_id, path: file })).toMatchObject({ ok: true, messageId: 'file-1' });
      expect(state.file.mock.calls[0]![3]).toMatchObject({ usePendingFrame: false });
      await expect(fs.stat(state.file.mock.calls[0]![1])).rejects.toMatchObject({ code: 'ENOENT' });
    }
    state.owner = 'other';
    expect(await call('send_message', { ...send, idempotency_key: 'example-002' })).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    state.bot = 'other';
    if (channel === 'wechat') state.connected = false;
    expect(await call('send_message', { ...send, idempotency_key: 'example-003' })).toMatchObject({ errorCode: 'BOT_NOT_CONNECTED' });
    expect(state.text).toHaveBeenCalledOnce();
    state.connected = false;
    expect(hasPersonalImOutbound()).toBe(false);
  } finally {
    await client.close();
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
