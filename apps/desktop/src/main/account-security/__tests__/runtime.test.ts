import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IpcMainInvokeEvent } from 'electron';
import { createAccountSecurityBridge } from '../../../preload/accountSecurity';

const runtime = vi.hoisted(() => ({
  handlers: new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>(),
  state: {
    isAuthenticated: true,
    mode: 'cloud',
    user: { id: 'alice', membershipKind: 'personal' },
  },
  owner: 'cn:alice:1',
  token: 'SYNTHETIC_TOKEN',
  baseUrl: 'https://account.test.invalid',
  passive: false,
  pending: false,
  listener: () => {},
  fetch: vi.fn(),
  logout: vi.fn(),
  trusted: vi.fn(),
  endpoint: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (
      channel: string,
      handler: (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown,
    ) => runtime.handlers.set(channel, handler),
  },
  net: { fetch: runtime.fetch },
}));
vi.mock('../../authManager', () => ({
  getAuthState: () => runtime.state,
  getAccessToken: () => runtime.token,
  getActiveAuthRealm: () => 'cn',
  isPassiveSharedUserDataInstance: () => runtime.passive,
  logout: runtime.logout,
  onAuthStateChange: (listener: () => void) => {
    runtime.listener = listener;
  },
}));
vi.mock('../../appSessionState', () => ({
  activeOwnerScopeKey: () => runtime.owner,
  isAppSessionBoundaryPending: () => runtime.pending,
}));
vi.mock('../../clientEndpointsService', () => ({ getClientEndpointForRealm: runtime.endpoint }));
vi.mock('../../security/trustedAppRenderer', () => ({
  assertTrustedAppRendererEvent: runtime.trusted,
}));
import { initAccountSecurity } from '../index';

// 测试价值：真实Main适配器读取当前realm/owner/token并调用原logout，不能只证明可注入service。
// 依据：Electron边界与本人身份；最小失败输入是组织/本地/只读实例或请求中换号。
// unit；Electron和认证存储用合成宿主代替，不启动桌面或读取实际凭据。
function bridge() {
  const event = { sender: { id: 1 } } as IpcMainInvokeEvent;
  return createAccountSecurityBridge(async (channel, ...args) =>
    runtime.handlers.get(channel)!(event, ...args),
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  runtime.state = {
    isAuthenticated: true,
    mode: 'cloud',
    user: { id: 'alice', membershipKind: 'personal' },
  };
  runtime.owner = 'cn:alice:1';
  runtime.token = 'SYNTHETIC_TOKEN';
  runtime.baseUrl = 'https://account.test.invalid';
  runtime.pending = false;
  runtime.passive = false;
  runtime.endpoint.mockImplementation(() => runtime.baseUrl);
  runtime.fetch.mockResolvedValue(Response.json({ status: 'ok', reauthenticationRequired: true }));
  runtime.logout.mockResolvedValue(undefined);
  initAccountSecurity();
});

describe('账户安全Main认证与原退出边界', () => {
  it.each(['local', 'org', 'unauthenticated', 'passive', 'pending', 'no-endpoint'])(
    '%s在联网前拒绝',
    async (state) => {
      if (state === 'local') runtime.state.mode = 'local';
      if (state === 'org') runtime.state.user.membershipKind = 'org';
      if (state === 'unauthenticated') runtime.state.isAuthenticated = false;
      if (state === 'passive') runtime.passive = true;
      if (state === 'pending') runtime.pending = true;
      if (state === 'no-endpoint') runtime.baseUrl = '';
      await expect(bridge().prepare()).rejects.toMatchObject({
        code:
          state === 'passive'
            ? 'PASSIVE_AUTH_MUTATION_BLOCKED'
            : state === 'org' || state === 'no-endpoint'
              ? 'ACCOUNT_SECURITY_UNAVAILABLE'
              : 'ACCOUNT_SECURITY_UNAUTHENTICATED',
      });
      expect(runtime.fetch).not.toHaveBeenCalled();
      expect(runtime.logout).not.toHaveBeenCalled();
    },
  );

  it('同owner正常刷新后用最新token，服务确认后调用原logout一次', async () => {
    const api = bridge(),
      view = await api.prepare();
    runtime.token = 'SYNTHETIC_REFRESHED';
    runtime.listener();
    await api.submit({
      viewId: view.viewId,
      intent: 'sessions',
      currentPassword: 'SYNTHETIC password',
    });
    expect(runtime.endpoint).toHaveBeenCalledWith('cn', 'authApiBaseUrl');
    expect(runtime.fetch).toHaveBeenCalledWith(
      'https://account.test.invalid/api/olume/account/sessions/revoke',
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer SYNTHETIC_REFRESHED' }),
      }),
    );
    expect(runtime.logout).toHaveBeenCalledTimes(1);
    expect(runtime.trusted).toHaveBeenCalledTimes(2);
  });

  it('认证通知换号后中止旧请求，迟到成功不能退出新owner', async () => {
    const api = bridge(),
      view = await api.prepare();
    let finish!: (response: Response) => void;
    runtime.fetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const running = api.submit({
      viewId: view.viewId,
      intent: 'sessions',
      currentPassword: 'SYNTHETIC password',
    });
    const rejected = expect(running).rejects.toMatchObject({ code: 'AUTH_FLOW_SUPERSEDED' });
    runtime.owner = 'cn:bob:2';
    runtime.listener();
    finish(Response.json({ status: 'ok', reauthenticationRequired: true }));
    await rejected;
    expect(runtime.fetch.mock.calls[0]![1].signal.aborted).toBe(true);
    expect(runtime.logout).not.toHaveBeenCalled();
  });
});
