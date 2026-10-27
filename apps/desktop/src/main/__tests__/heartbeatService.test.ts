import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface TestAuthState {
  mode: 'signed-out' | 'local' | 'cloud';
  isAuthenticated: boolean;
  user: { id: string } | null;
}

type AuthListener = (state: TestAuthState) => void;

const mocks = vi.hoisted(() => ({
  authState: {
    mode: 'signed-out',
    isAuthenticated: false,
    user: null,
  } as TestAuthState,
  authListener: null as AuthListener | null,
  endpointMissing: false,
  boundaryPending: false,
  authRealm: 'cn' as 'cn' | 'global',
  createHeartbeatClient: vi.fn(),
  heartbeatStop: vi.fn(),
  unsubscribeAuth: vi.fn(),
  onQuitDisposer: null as (() => void) | null,
  rendererSend: vi.fn(),
}));

vi.mock('electron', () => ({
  app: { getVersion: () => '1.2.3-test' },
  BrowserWindow: {
    getAllWindows: () => [
      {
        isDestroyed: () => false,
        webContents: { send: mocks.rendererSend },
      },
    ],
  },
}));

vi.mock('@cindy/heartbeat-client', () => ({
  createHeartbeatClient: mocks.createHeartbeatClient,
}));

vi.mock('../authManager', () => ({
  getAuthState: () => mocks.authState,
  getActiveAuthRealm: () => mocks.authRealm,
  onAuthStateChange: (listener: AuthListener) => {
    mocks.authListener = listener;
    return mocks.unsubscribeAuth;
  },
}));

vi.mock('../clientEndpointsService', () => ({
  getClientEndpoint: () => mocks.endpointMissing ? '' : `https://heartbeat.${mocks.authRealm}.example.test`,
}));

vi.mock('../appSessionState.js', () => ({ isAppSessionBoundaryPending: () => mocks.boundaryPending }));
vi.mock('../maker-host/outbound-fetch', () => ({ outboundFetch: vi.fn() }));

vi.mock('../lifecycle', () => ({
  onQuit: (_name: string, disposer: () => void) => {
    mocks.onQuitDisposer = disposer;
  },
}));

vi.mock('../logger', () => ({
  createLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
  }),
}));

function authState(mode: TestAuthState['mode'], userId: string | null = null): TestAuthState {
  return {
    mode,
    isAuthenticated: mode === 'cloud' && userId !== null,
    user: userId ? { id: userId } : null,
  };
}

function pushAuthState(state: TestAuthState): void {
  mocks.authState = state;
  mocks.authListener?.(state);
}

async function loadService(): Promise<typeof import('../heartbeatService')> {
  return import('../heartbeatService');
}

describe('heartbeat service app-mode isolation', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2026, 6, 22, 23, 59, 0));
    mocks.authState = authState('signed-out');
    mocks.authRealm = 'cn';
    mocks.endpointMissing = false;
    mocks.boundaryPending = false;
    mocks.authListener = null;
    mocks.onQuitDisposer = null;
    mocks.createHeartbeatClient.mockReset().mockReturnValue({
      stop: mocks.heartbeatStop,
      running: true,
    });
    mocks.heartbeatStop.mockReset();
    mocks.unsubscribeAuth.mockReset();
    mocks.rendererSend.mockReset();
  });

  afterEach(() => {
    mocks.onQuitDisposer?.();
    vi.useRealTimers();
  });

  it('未部署区域登录不创建客户端，切入已部署区域才启动，切回后停止', async () => {
    mocks.endpointMissing = true;
    mocks.authState = authState('cloud', 'user-1');
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();
    expect(mocks.createHeartbeatClient).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    mocks.endpointMissing = false;
    mocks.authRealm = 'global';
    pushAuthState(authState('cloud', 'user-1'));
    expect(mocks.createHeartbeatClient).toHaveBeenCalledTimes(1);
    mocks.endpointMissing = true;
    mocks.authRealm = 'cn';
    pushAuthState(authState('cloud', 'user-1'));
    expect(mocks.heartbeatStop).toHaveBeenCalledTimes(1);
  });

  it('切换边界期间不启动；旧客户端不能将新 owner 的身份发往旧区域', async () => {
    mocks.authState = authState('cloud', 'user-1');
    mocks.boundaryPending = true;
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();
    expect(mocks.createHeartbeatClient).not.toHaveBeenCalled();
    mocks.boundaryPending = false;
    pushAuthState(authState('cloud', 'user-1'));
    const options = mocks.createHeartbeatClient.mock.calls[0][0];
    mocks.authRealm = 'global';
    mocks.authState = authState('cloud', 'user-2');
    expect(options.host.getUid()).toBeNull();
  });

  it('starts Cindy heartbeat only for a verified cloud session and stops on local mode', async () => {
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();

    expect(mocks.createHeartbeatClient).not.toHaveBeenCalled();

    pushAuthState(authState('local'));
    expect(mocks.createHeartbeatClient).not.toHaveBeenCalled();

    pushAuthState(authState('cloud', 'cloud-user-1'));
    expect(mocks.createHeartbeatClient).toHaveBeenCalledTimes(1);

    const options = mocks.createHeartbeatClient.mock.calls[0][0];
    expect(options.endpoint).toBe('https://heartbeat.cn.example.test');
    expect(options.host.getUid()).toBe('cloud-user-1');

    pushAuthState(authState('local'));
    expect(mocks.heartbeatStop).toHaveBeenCalledTimes(1);
    expect(options.host.getUid()).toBeNull();
  });

  it('restarts Cindy heartbeat when the verified cloud owner changes', async () => {
    mocks.authState = authState('cloud', 'cloud-user-1');
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();

    pushAuthState(authState('cloud', 'cloud-user-2'));

    expect(mocks.heartbeatStop).toHaveBeenCalledTimes(1);
    expect(mocks.createHeartbeatClient).toHaveBeenCalledTimes(2);
    expect(mocks.createHeartbeatClient.mock.calls[1][0].host.getUid()).toBe('cloud-user-2');
  });

  it('restarts Cindy heartbeat when the same authenticated owner moves to another realm', async () => {
    mocks.authState = authState('cloud', 'cloud-user-1');
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();

    mocks.authRealm = 'global';
    pushAuthState(authState('cloud', 'cloud-user-1'));

    expect(mocks.heartbeatStop).toHaveBeenCalledTimes(1);
    expect(mocks.createHeartbeatClient).toHaveBeenCalledTimes(2);
    expect(mocks.createHeartbeatClient.mock.calls[1][0].endpoint).toBe(
      'https://heartbeat.global.example.test',
    );
  });

  it('never broadcasts to renderers, even across local-midnight boundaries', async () => {
    // 回归钉子:TapDB 的 0 点跨天续报(tapdb:daily-active)已删——它曾把所有过夜
    // 挂机设备的活跃压在 00:00-00:01,在 TapDB 小时趋势上制造 0 点尖峰。活跃现在
    // 由 renderer 侧交互驱动,main 的心跳服务不得再有任何面向 renderer 的广播。
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();

    // 连跨三个本地日,期间任意切换 app-mode,都不允许出现广播或多余定时器行为。
    vi.setSystemTime(new Date(2026, 6, 23, 0, 0, 0));
    await vi.advanceTimersByTimeAsync(60_000);
    pushAuthState(authState('local'));
    vi.setSystemTime(new Date(2026, 6, 24, 0, 0, 0));
    await vi.advanceTimersByTimeAsync(60_000);
    pushAuthState(authState('cloud', 'cloud-user-1'));
    vi.setSystemTime(new Date(2026, 6, 25, 0, 0, 0));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.rendererSend).not.toHaveBeenCalled();
    expect(mocks.createHeartbeatClient).toHaveBeenCalledTimes(1);
  });

  it('cleans up the heartbeat and the auth subscription on quit', async () => {
    mocks.authState = authState('cloud', 'cloud-user-1');
    const { initHeartbeatService } = await loadService();
    initHeartbeatService();

    mocks.onQuitDisposer?.();
    mocks.onQuitDisposer = null;
    vi.setSystemTime(new Date(2026, 6, 23, 0, 0, 0));
    await vi.advanceTimersByTimeAsync(60_000);

    expect(mocks.heartbeatStop).toHaveBeenCalledTimes(1);
    expect(mocks.unsubscribeAuth).toHaveBeenCalledTimes(1);
    expect(mocks.rendererSend).not.toHaveBeenCalled();
  });
});

// 共享包无独立 Vitest runner；在相同 Node tier 调用真实实现，网络仅用内存 fake。
import { createHeartbeatClient as createRealHeartbeatClient } from '../../../../../packages/heartbeat-client/src/client';

describe('真实 heartbeat-client 未部署边界', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it.each(['', '   '])('空地址 %j 返回停止态，不发送也不保留定时器', async (endpoint) => {
    const fetchImpl = vi.fn();
    const onTick = vi.fn();
    const handle = createRealHeartbeatClient({
      endpoint, intervalMs: 1000, fetchImpl, onTick, host: { getUid: () => 'fixture-user' },
    });
    try {
      expect(handle.running).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(3000);
      expect(fetchImpl).not.toHaveBeenCalled();
      expect(onTick).not.toHaveBeenCalled();
    } finally { handle.stop(); }
  });

  it('已配置服务立即上报，缺 uid 跳过，stop 后不再上报', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 204 }));
    let uid: string | null = 'fixture-user';
    const handle = createRealHeartbeatClient({
      endpoint: 'https://heartbeat.test.invalid/', intervalMs: 1000, fetchImpl,
      host: { getUid: () => uid, getPlatform: () => 'test', getVersion: () => 'fixture' },
    });
    try {
      expect(fetchImpl).toHaveBeenCalledWith('https://heartbeat.test.invalid/heartbeat', expect.objectContaining({
        method: 'POST', body: JSON.stringify({ uid, platform: 'test', version: 'fixture' }),
      }));
      uid = null;
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      uid = 'next-user';
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      handle.stop();
      handle.stop();
      await vi.advanceTimersByTimeAsync(1000);
      expect(fetchImpl).toHaveBeenCalledTimes(2);
      expect(handle.running).toBe(false);
    } finally { handle.stop(); }
  });
});
