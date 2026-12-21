import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopPeerProvider } from '../peerInboxCaller.desktop.js';

const state = vi.hoisted(() => {
  const send = vi.fn();
  const targets = vi.fn();
  return {
    db: { userId: 'owner', client: { queryOne: vi.fn() } },
    input: { key: 'input', boundary: 'epoch', guestInput: false },
    enabled: true,
    inbox: { snapshot: () => ({ available: true, handlesHere: true }), act: send, targets },
    send,
    targets,
  };
});
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => 'owner',
  getActiveAppSession: () => ({ mode: 'cloud', dataOwnerId: 'owner' }),
  isAppSessionBoundaryPending: () => false,
}));
vi.mock('../../localDb/client/current.js', () => ({ getCurrentDbClientSnapshot: () => state.db }));
vi.mock('../../maker-ipc/register.js', () => ({
  getTaskActionInputState: () => state.input,
  isActiveInputAccountScoped: () => !state.input.guestInput,
  getTaskActionSession: () => ({ instanceId: 'inst' }),
}));
vi.mock('../peerInbox.desktop.js', () => ({
  readDesktopPeerInbox: () => state.enabled ? state.inbox : null,
}));

const provider = createDesktopPeerProvider();
const row = { source: 'desktop', status: 'active', botId: null };
const target = { target_id: 'olume:00000000-0000-4000-8000-000000000002', text: '交接' };
const cleanups: Array<() => Promise<void>> = [];

async function harness() {
  const context = { sessionId: 'origin', sessionInstanceId: 'inst', agentKind: 'codex' as const, workingDir: '/tmp' };
  let active: typeof context | undefined = context;
  const { instance: server } = provider.toClaudeSdkConfig({ ...context, getSessionContext: () => active });
  const client = new Client({ name: 'olume-test', version: '1' });
  const [tx, sx] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(sx), client.connect(tx)]);
  cleanups.push(async () => { await client.close(); await server.close(); });
  async function call(name: string, args: Record<string, unknown>) {
    const output = await client.callTool({ name, arguments: args });
    return JSON.parse((output.content as Array<{ text: string }>)[0]!.text);
  }
  return { client, call, clearContext: () => { active = undefined; } };
}

afterEach(async () => {
  for (const stop of cleanups.splice(0)) await stop();
  state.enabled = true;
  state.db.userId = 'owner';
  state.input = { key: 'input', boundary: 'epoch', guestInput: false };
  vi.resetAllMocks();
});

describe('桌面收件箱发信授权', () => {
  it('仅在已授权宿主上列出实际可用的两项工具，撤权后旧工具也不能发送', async () => {
    state.enabled = false;
    expect(provider.isEnabled()).toBe(false);
    state.enabled = true;
    expect(provider.isEnabled()).toBe(true);
    const h = await harness();
    expect((await h.client.listTools()).tools.map(tool => tool.name)).toEqual(['list_targets', 'send_message']);
    state.enabled = false;
    expect(await h.call('send_message', target)).toMatchObject({ errorCode: 'CHANNEL_UNAVAILABLE' });
    expect(state.send).not.toHaveBeenCalled();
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
