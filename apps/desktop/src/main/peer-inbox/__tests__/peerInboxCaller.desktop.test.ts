import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { getCodexExtraSpawnConfig, shutdownCodexEnvironment } from '../../mcp-integrations/codexEnvironment.js';
import { getPiExtraSpawnConfig, shutdownPiEnvironment } from '../../mcp-integrations/piEnvironment.js';
import { IM_OUTBOUND_SERVER } from '../../mcp-integrations/imOutboundMcpServer.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { IM_OUTBOUND_TOOL_LIST_TARGETS, IM_OUTBOUND_TOOL_SEND_MESSAGE } from '@cindy/slack-hook-protocol';
import { registerImOutboundBridge, unregisterImOutboundBridge, type OfficialImProvider } from '../../hook-control/imOutboundBridge.js';
import { createDesktopImOutboundAdapter, hasOfficialImOutbound } from '../../mcp-integrations/imOutboundAdapters.js';
import { markSharedGuestTurn } from '../../maker-host/sharedGuestTurnRegistry.js';
import { beginChannelToolScope, type FeishuToolTransport } from '../../im/shared/channelToolScope.js';
import { createDesktopPeerProvider } from '../peerInboxCaller.desktop.js';

vi.mock('electron', () => ({ app: { getPath: () => process.env.TMPDIR } }));
vi.mock('../../mcp-integrations/remoteMcpBridgeToken.js', () => ({ getRemoteMcpBridgeToken: () => null }));
vi.mock('../../maker-host/plugins/index.js', () => ({
  createPluginRegistry: () => ({ isEnabled: () => false, getDisabledRuntimePluginIds: () => [] }),
}));
const state = vi.hoisted(() => {
  const send = vi.fn();
  const targets = vi.fn();
  return {
    db: { userId: 'owner', client: { queryOne: vi.fn() } },
    input: { key: 'input', boundary: 'epoch', guestInput: false },
    owner: 'owner',
    changed: new Set<() => void>(),
    enabled: true,
    inbox: { snapshot: () => ({ available: true, handlesHere: true }), act: send, targets },
    send,
    targets,
  };
});
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => state.owner,
  getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: 'owner' }),
  isAppSessionBoundaryPending: () => false,
}));
// This isolated owner has no custom MCP rows. Exercise the real registry readiness path.
vi.mock('../../maker-host/custom-mcp-store.js', () => ({ listCustomMcpServers: async () => [] }));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => state.db }));
vi.mock('../../maker-ipc/register.js', () => ({
  getTaskActionInputState: () => state.input,
  isActiveInputAccountScoped: () => !state.input.guestInput,
  getTaskActionSession: () => ({ instanceId: 'inst' }),
}));
vi.mock('../peerInbox.desktop.js', () => ({
  readDesktopPeerInbox: () => state.enabled ? state.inbox : null,
  onDesktopPeerInboxChanged: (listener: () => void) => {
    state.changed.add(listener);
    return () => state.changed.delete(listener);
  },
}));

const provider = createDesktopPeerProvider();
const row = { source: 'desktop', status: 'active', botId: null };
const target = { target_id: 'olume:00000000-0000-4000-8000-000000000002', text: '交接' };
const cleanups: Array<() => Promise<void>> = [];

async function harness(source = provider) {
  const context = { sessionId: 'origin', sessionInstanceId: 'inst', agentKind: 'codex' as const, workingDir: '/tmp' };
  let active: typeof context | undefined = context;
  const { instance: server } = source.toClaudeSdkConfig({ ...context, getSessionContext: () => active });
  const client = new Client({ name: 'olume-test', version: '1' });
  const [tx, sx] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sx), client.connect(tx)]);
  cleanups.push(async () => { await client.close(); await server.close(); });
  async function call(name: string, args: Record<string, unknown>) {
    const output = await client.callTool({ name, arguments: args });
    return JSON.parse((output.content as Array<{ text: string }>)[0]!.text);
  }
  return { client, server, call, clearContext: () => { active = undefined; } };
}

afterEach(async () => {
  for (const stop of cleanups.splice(0)) await stop();
  unregisterImOutboundBridge();
  state.enabled = true;
  state.db.userId = 'owner';
  state.owner = 'owner';
  state.input = { key: 'input', boundary: 'epoch', guestInput: false };
  vi.resetAllMocks();
});

describe('桌面收件箱发信授权', () => {
  it('仅在已授权宿主上列出实际可用的两项工具，撤权后旧工具也不能发送', async () => {
    state.enabled = false;
    expect(provider.isEnabled()).toBe(false);
    expect(provider.isEnabled({ agentKind: 'pi', sessionId: 'origin', workingDir: '' })).toBe(false);
    state.enabled = true;
    expect(provider.isEnabled()).toBe(true);
    const h = await harness();
    expect((await h.client.listTools()).tools.map(tool => tool.name)).toEqual(['list_targets', 'send_message']);
    const changed = vi.fn();
    h.client.setNotificationHandler(ToolListChangedNotificationSchema, changed);
    state.enabled = false;
    for (const notify of state.changed) notify();
    expect((await h.client.listTools()).tools).toEqual([]);
    expect(changed).toHaveBeenCalledOnce();
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    expect(state.send).not.toHaveBeenCalled();
    state.enabled = true;
    for (const notify of state.changed) notify();
    for (const notify of state.changed) notify();
    expect((await h.client.listTools()).tools).toHaveLength(2);
    expect(changed).toHaveBeenCalledTimes(2);
    state.owner = 'other';
    expect((await h.client.listTools()).tools).toEqual([]);
    await h.server.close();
    expect(state.changed.size).toBe(0);
  });

  // v192 的共享桥长期复用。只测 provider.isEnabled() 无法发现先建桥、后授权的冻结清单。
  it.each(['codex', 'pi'])('%s 共享 HTTP 桥先于授权启动，同一连接随授权变化重新列出工具', async kind => {
    const logger = { trace() {}, debug() {}, info() {}, warn() {}, error() {}, fatal() {}, child() { return this; } };
    state.enabled = false;
    let url: string;
    let token: string;
    let dispose: (() => void) | undefined;
    cleanups.push(async () => {
      try { dispose?.(); } finally { await shutdownCodexEnvironment(); await shutdownPiEnvironment(); }
    });
    if (kind === 'codex') {
      const { bridge } = await getCodexExtraSpawnConfig({ mcpProviders: [provider], logger });
      url = bridge!.url(IM_OUTBOUND_SERVER);
      token = bridge!.token;
    } else {
      const config = await getPiExtraSpawnConfig([provider], logger, {
        sessionId: 'origin', sessionInstanceId: 'inst', workingDir: '/fixture', vendorOptions: {},
      });
      dispose = config?.disposeSessionCtx;
      url = config!.mcpBridge!.servers.find(s => s.name === IM_OUTBOUND_SERVER)!.url;
      token = config!.mcpBridge!.token;
    }
    const client = new Client({ name: 'olume-fixture', version: '1' });
    const transport = new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { Authorization: 'Bearer ' + token } },
    });
    cleanups.unshift(async () => { await client.close(); });
    await client.connect(transport);
    expect((await client.listTools()).tools).toEqual([]);
    const connection = transport.sessionId;
    expect(connection).toBeTruthy();
    state.enabled = true;
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['list_targets', 'send_message']);
    state.enabled = false;
    expect((await client.listTools()).tools).toEqual([]);
    const stale = await client.callTool({ name: 'send_message', arguments: target });
    expect(stale.isError).toBe(true);
    expect(state.send).not.toHaveBeenCalled();
    state.enabled = true;
    expect((await client.listTools()).tools.map(tool => tool.name)).toEqual(['list_targets', 'send_message']);
    expect(transport.sessionId).toBe(connection);
  });

  it('使用宿主提供的会话并传入派发时复核函数', async () => {
    state.db.client.queryOne.mockResolvedValue(row);
    state.send.mockResolvedValue({ id: 'test' });
    const h = await harness();
    expect(await h.call('send_message', { ...target, sessionId: 'forged', session_id: 'forged' }))
      .toMatchObject({ ok: true, messageId: 'test', deliveryState: 'sent' });
    expect(state.db.client.queryOne).toHaveBeenCalledWith(expect.stringContaining('bot_session_links'), ['origin']);
    expect(state.send).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'origin' }),
      expect.objectContaining({ assertCurrent: expect.any(Function) }));
    state.input.guestInput = true;
    expect(state.send.mock.calls[0]![1].assertCurrent).toThrow('会话或账号已切换');
    h.clearContext();
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'CALLER_UNAVAILABLE' });
    expect(state.send).toHaveBeenCalledTimes(1);
  });

  // v192（集成）：同一任务保有渠道拥有者的范围时，预约中的访客仍不得借用个人通道。
  it('在渠道拥有者上下文仍存在时也拒绝访客，旧发信租约随访客进入失效', async () => {
    const h = await harness();
    state.db.client.queryOne.mockResolvedValue(row);
    state.send.mockResolvedValue({ id: 'sent' });
    const releaseScope = beginChannelToolScope({
      sessionId: 'origin', sessionInstanceId: 'inst',
      scope: {
        channel: 'feishu', companion: false, requesterIsOwner: true, chatKind: 'direct',
        im: {} as FeishuToolTransport, botId: 'test', chatId: 'chat', threadId: '', laneUserId: 'id', triggerMessageId: 'msg',
      },
    });
    cleanups.push(async () => { releaseScope(); });
    await h.call('send_message', target);
    const releaseGuest = markSharedGuestTurn({ id: 'origin', instanceId: 'inst' });
    try {
      expect(state.send.mock.calls[0]![1].assertCurrent).toThrow('会话或账号已切换');
      expect(await h.call('list_targets', {})).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
      expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
      expect(state.send).toHaveBeenCalledTimes(1);
    } finally {
      releaseGuest();
    }
  });

  it('拒绝账号与数据库不一致、BOT 会话及访客输入', async () => {
    const h = await harness();
    state.db.userId = 'previous';
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'CALLER_UNAVAILABLE' });
    expect(state.db.client.queryOne).not.toHaveBeenCalled();
    state.db.userId = 'owner';
    state.db.client.queryOne.mockResolvedValueOnce({ ...row, botId: 'bot' }).mockResolvedValue(row);
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    state.input.guestInput = true;
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    expect(state.send).not.toHaveBeenCalled();
  });

  it('未装外部通道时不代发 IM 消息，入参和数据库异常不会被误报为发送成功', async () => {
    const h = await harness();
    state.db.client.queryOne.mockResolvedValue(row);
    expect(await h.call('send_message', { ...target, target_id: 'official:telegram:b1:group:-100888' }))
      .toMatchObject({ ok: false, errorCode: 'INVALID_TARGET_ID' });
    expect(await h.call('send_message', { ...target, text: '   ' })).toMatchObject({ errorCode: 'INVALID_ARGS' });
    state.db.client.queryOne.mockRejectedValueOnce(new Error('private database path'));
    const failed = await h.call('send_message', target);
    expect(failed).toMatchObject({ ok: false, errorCode: 'IM_OUTBOUND_FAILED' });
    expect(failed.error).not.toContain('private database path');
    expect(state.send).not.toHaveBeenCalled();
  });

  it('排队期间输入代次改变不得发出，查询时替换宿主不得泄露联系人', async () => {
    const h = await harness();
    state.db.client.queryOne.mockImplementationOnce(async () => {
      state.input.boundary = 'next';
      return row;
    }).mockResolvedValue(row);
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'CALLER_CHANGED' });
    expect(state.send).not.toHaveBeenCalled();
    state.targets.mockImplementationOnce(async () => {
      state.inbox = { ...state.inbox };
      return [{ id: 'old', name: '上个账号', receiving: true }];
    });
    const result = await h.call('list_targets', {});
    expect(result).toMatchObject({ errorCode: 'CALLER_CHANGED' });
    expect(result).not.toHaveProperty('targets');
  });
});

describe('官方消息通道与收件箱共用桌面 MCP', () => {
  it('适配器未连接时，收件箱拒绝旧通道筛选且不回传内部错误', async () => {
    const h = await harness(createDesktopPeerProvider({
      available: () => false,
      createAdapter: () => createDesktopImOutboundAdapter(vi.fn()),
      authorizeFile: async () => false,
    }));
    state.db.client.queryOne.mockRejectedValueOnce(new Error('private database path')).mockResolvedValue(row);
    const failed = await h.call('send_message', target);
    expect(failed).toMatchObject({ ok: false, errorCode: 'IM_OUTBOUND_FAILED' });
    expect(failed.error).not.toContain('private database path');
    expect(await h.call('list_targets', { channel: 'feishu' })).toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    expect(await h.call('list_targets', { transport: 'official' })).toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    expect(state.targets).not.toHaveBeenCalled();
  });

  it('按协商能力启用，真实 MCP 查询与发送复核当前绑定、账号和来访者', async () => {
    state.enabled = false;
    state.db.client.queryOne.mockResolvedValue(row);
    const source = createDesktopPeerProvider({
      available: hasOfficialImOutbound,
      createAdapter: () => createDesktopImOutboundAdapter(vi.fn()),
      authorizeFile: async () => false,
    });
    expect(source.isEnabled()).toBe(false);
    let bindingId = 'fs-b1';
    let supported = false;
    const lane = (provider: OfficialImProvider) => ({
      provider, enabled: true, connected: true, bound: true,
      serverSupportsOutbound: provider === 'feishu' && supported,
      serverSupportsOutboundV2: false,
      bindings: [{ bindingId, principalId: 'ou_owner', principalName: null, scopeId: null, scopeName: null }],
    });
    const chat = { chatId: 'oc_group', name: '巡检组', kind: 'group', canSendText: true, canSendFile: true };
    const callTool = vi.fn(async (_provider: OfficialImProvider, tool: string) => ({
      ok: true as const,
      result: tool === IM_OUTBOUND_TOOL_LIST_TARGETS
        ? { targets: [{ ...chat, bindingId }, { ...chat, bindingId: 'stale' }] }
        : { messageId: 'om_1' },
    }));
    registerImOutboundBridge({
      availability: () => ({
        telegram: lane('telegram'), discord: lane('discord'), feishu: lane('feishu'), wecom: lane('wecom'),
      }),
      callTool,
      listOfficialTelegramLocalGroups: async () => [],
      readOfficialTelegramLocalMessages: async () => [],
    });
    expect(source.isEnabled()).toBe(false);
    supported = true;
    expect(source.isEnabled()).toBe(true);
    const h = await harness(source);
    const imOnly = (await h.client.listTools()).tools;
    expect(imOnly).toHaveLength(9);
    expect(JSON.stringify(imOnly[0]?.inputSchema)).not.toContain('olume');
    state.enabled = true;
    expect(JSON.stringify((await h.client.listTools()).tools[0]?.inputSchema)).toContain('olume');
    supported = false;
    expect((await h.client.listTools()).tools.map(tool => tool.name)).toEqual(['list_targets', 'send_message']);
    expect(await h.call('send_file', { target_id: 'official:feishu:fs-b1:group:id', path: '/fixture' }))
      .toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    supported = true;
    state.enabled = false;
    expect((await h.client.listTools()).tools).toEqual(imOnly);
    expect(await h.call('list_targets', { channel: 'olume' })).toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    const listed = await h.call('list_targets', { channel: 'feishu', transport: 'official' });
    expect(listed.targets).toHaveLength(1);
    expect(listed.targets[0]).toMatchObject({ name: chat.name, scope_id: 'fs-b1', can_send_text: true });
    const message = { target_id: listed.targets[0].target_id, text: '收到', idempotency_key: 'sample-001' };
    expect(await h.call('send_message', message)).toMatchObject({ ok: true, messageId: 'om_1' });
    expect(callTool).toHaveBeenLastCalledWith('feishu', IM_OUTBOUND_TOOL_SEND_MESSAGE,
      expect.objectContaining({ bindingId, chatId: chat.chatId, text: message.text, idempotencyKey: 'sample-001' }));
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    expect(state.send).not.toHaveBeenCalled();
    bindingId = 'fs-b2';
    expect(await h.call('send_message', message)).toMatchObject({ errorCode: 'NOT_BOUND' });
    state.input.guestInput = true;
    expect(await h.call('list_targets', {})).toMatchObject({ errorCode: 'PERMISSION_DENIED' });
    state.input.guestInput = false;
    state.db.userId = 'former-owner';
    expect(await h.call('send_message', message)).toMatchObject({ errorCode: 'CALLER_UNAVAILABLE' });
    state.owner = 'new-owner';
    expect(await h.call('list_targets', {})).toMatchObject({ errorCode: 'CALLER_CHANGED' });
    unregisterImOutboundBridge();
    expect(source.isEnabled()).toBe(false);
    expect(callTool).toHaveBeenCalledTimes(2);
  });
});
