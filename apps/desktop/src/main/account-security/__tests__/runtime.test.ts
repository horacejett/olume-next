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
  runtime.trusted.mockReset();
  runtime.fetch.mockImplementation(async (url: string) =>
    url.endsWith('/api/me')
      ? Response.json({})
      : Response.json({ status: 'ok', reauthenticationRequired: true }),
  );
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
    expect(runtime.fetch.mock.calls.find(([url]) => url.endsWith('/sessions/revoke'))?.[1].signal.aborted).toBe(true);
    expect(runtime.logout).not.toHaveBeenCalled();
  });

  // 恢复码走真实 Main IPC / preload。旧云或字符串 true 均不得接收当前密码。
  it.each([{}, { olumeAccountRecovery: 'true' }])('未明确声明可用时不会发送恢复码写请求', async (profile) => {
    runtime.fetch.mockResolvedValueOnce(Response.json(profile));
    const api = bridge();
    const view = await api.prepare();
    expect(view.recoveryAvailable).toBeUndefined();
    await expect(api.submit({ viewId: view.viewId, intent: 'recovery-issue', currentPassword: 'SYNTHETIC' }))
      .rejects.toMatchObject({ code: 'ACCOUNT_SECURITY_UNAVAILABLE' });
    expect(runtime.fetch.mock.calls.map(([url]) => url)).toEqual(['https://account.test.invalid/api/me']);
  });

  it('仅在一次成功响应返回明文，撤销不退出当前账号', async () => {
    const recoveryCode = 'R'.repeat(43);
    runtime.fetch.mockImplementation(async (url: string, init: RequestInit) => {
      if (url.endsWith('/api/me')) return Response.json({ olumeAccountRecovery: true });
      return Response.json(init.method === 'PUT' ? { status: 'ok', recoveryCode } : { status: 'ok' });
    });
    const api = bridge();
    const first = await api.prepare();
    expect(first.recoveryAvailable).toBe(true);
    const input = { viewId: first.viewId, intent: 'recovery-issue' as const, currentPassword: 'SYNTHETIC' };
    expect(await api.submit(input)).toBe(recoveryCode);
    await expect(api.submit(input)).rejects.toMatchObject({ code: 'AUTH_FLOW_SUPERSEDED' });
    const second = await api.prepare();
    expect(second).not.toHaveProperty('recoveryCode');
    expect(await api.submit({ ...input, viewId: second.viewId, intent: 'recovery-revoke' })).toBeUndefined();
    expect(runtime.fetch.mock.calls.filter(([url]) => url.endsWith('/recovery-code')).map(([url, init]) => ({
      url,
      method: init.method,
      body: JSON.parse(init.body),
    }))).toEqual(['PUT', 'DELETE'].map(method => ({
      url: 'https://account.test.invalid/api/olume/account/recovery-code', method, body: { currentPassword: 'SYNTHETIC' },
    })));
    expect(runtime.logout).not.toHaveBeenCalled();
  });

  it('迟到的能力声明不能授权新账户', async () => {
    let finish!: (response: Response) => void;
    runtime.fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const preparing = bridge().prepare();
    const rejected = expect(preparing).rejects.toMatchObject({ code: 'AUTH_FLOW_SUPERSEDED' });
    runtime.owner = 'cn:bob:2';
    runtime.listener();
    finish(Response.json({ olumeAccountRecovery: true }));
    await rejected;
    expect((await bridge().prepare()).recoveryAvailable).toBeUndefined();
  });

  it('关闭后的迟到签发结果不向窗口返回明文', async () => {
    runtime.fetch.mockResolvedValueOnce(Response.json({ olumeAccountRecovery: true }));
    const api = bridge();
    const view = await api.prepare();
    let finish!: (response: Response) => void;
    runtime.fetch.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    const running = api.submit({ viewId: view.viewId, intent: 'recovery-issue', currentPassword: 'SYNTHETIC' });
    const rejected = expect(running).rejects.toMatchObject({ code: 'ACCOUNT_SECURITY_RECOVERY_RESULT_UNKNOWN' });
    await api.cancel();
    finish(Response.json({ status: 'ok', recoveryCode: 'R'.repeat(43) }));
    await rejected;
    expect(runtime.fetch).toHaveBeenCalledTimes(2);
    expect(runtime.logout).not.toHaveBeenCalled();
  });

  it('签发期间窗口丧失信任时拒绝返回恢复码', async () => {
    runtime.fetch.mockResolvedValueOnce(Response.json({ olumeAccountRecovery: true }));
    const api = bridge();
    const view = await api.prepare();
    runtime.fetch.mockImplementationOnce(async () => {
      runtime.trusted.mockImplementation(() => { throw new Error('synthetic navigation'); });
      return Response.json({ status: 'ok', recoveryCode: 'R'.repeat(43) });
    });
    await expect(api.submit({ viewId: view.viewId, intent: 'recovery-issue', currentPassword: 'SYNTHETIC' }))
      .rejects.toThrow('synthetic navigation');
    expect(runtime.logout).not.toHaveBeenCalled();
  });
});
