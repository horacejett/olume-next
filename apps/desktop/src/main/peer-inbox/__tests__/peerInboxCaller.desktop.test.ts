import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDesktopPeerOutbound } from '../peerInboxCaller.desktop.js';

const state = vi.hoisted(() => ({
  db: { userId: 'owner', client: { queryOne: vi.fn() } },
  input: { key: 'input', boundary: 'epoch', guestInput: false },
  send: vi.fn(),
}));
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
  readDesktopPeerInbox: () => ({ snapshot: () => ({ available: true }), act: state.send }),
}));
afterEach(() => {
  state.db.userId = 'owner';
  state.input.guestInput = false;
  vi.resetAllMocks();
});

describe('桌面收件箱发信授权', () => {
  const peer = createDesktopPeerOutbound(() => ({
    sessionId: 'origin', sessionInstanceId: 'inst', agentKind: 'codex', workingDir: '/tmp',
  }));
  const target = { targetId: 'olume:00000000-0000-4000-8000-000000000002', text: '交接' };
  const row = { source: 'desktop', status: 'active', botId: null };

  it('使用宿主提供的会话并传入派发时复核函数', async () => {
    state.db.client.queryOne.mockResolvedValue(row);
    state.send.mockResolvedValue({ id: 'test' });
    await expect(peer.send({ ...target, ...{ sessionId: 'forged' } })).resolves.toMatchObject({ ok: true });
    expect(state.db.client.queryOne).toHaveBeenCalledWith(expect.stringContaining('bot_session_links'), ['origin']);
    expect(state.send).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'origin' }),
      expect.objectContaining({ assertCurrent: expect.any(Function) }));
    state.input.guestInput = true;
    expect(state.send.mock.calls[0]![1].assertCurrent).toThrow('会话或账号已切换');
  });

  it('拒绝账号与数据库不一致、BOT 会话及访客输入', async () => {
    state.db.userId = 'previous';
    await expect(peer.send(target)).rejects.toMatchObject({ code: 'CALLER_UNAVAILABLE' });
    expect(state.db.client.queryOne).not.toHaveBeenCalled();
    state.db.userId = 'owner';
    state.db.client.queryOne.mockResolvedValueOnce({ ...row, botId: 'bot' }).mockResolvedValue(row);
    await expect(peer.send(target)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    state.input.guestInput = true;
    await expect(peer.send(target)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(state.send).not.toHaveBeenCalled();
  });
});
