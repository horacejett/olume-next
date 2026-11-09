import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAccountSecurityService, type AccountSecuritySession } from '../service';
import { createAccountSecurityBridge } from '../../../preload/accountSecurity';
import { registerAccountSecurityIpc } from '../ipc';
import type { IpcMainInvokeEvent } from 'electron';

// 测试价值：真实生产service/IPC/bridge的本人写入、退出、迟到响应和结果不明。
// 规则：凭据不进Renderer、可信sender、owner代次隔离；相邻绑定测试不覆盖新密码端点。
// 最小失败输入：Alice提交后切到Bob、超时后再次提交、伪造viewId；unit，假fetch无外网/磁盘。
afterEach(() => vi.useRealTimers());
const password = 'SYNTHETIC current password';
const success = () => Response.json({ status: 'ok', reauthenticationRequired: true });
function fixture() {
  let session: AccountSecuritySession = {
    owner: 'cn:alice:1',
    baseUrl: 'https://account.test.invalid',
    token: 'SYNTHETIC_TOKEN',
  };
  let signedOut: string[] = [];
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => success());
  const service = createAccountSecurityService({
    session: () => session,
    fetch,
    async signOut(expected) {
      if (session.owner !== expected.owner) throw new Error('合成换号');
      signedOut = [...signedOut, expected.owner];
    },
    timeoutMs: 1000,
  });
  return {
    service,
    fetch,
    signedOut: () => signedOut,
    switchOwner() {
      session = { ...session, owner: 'cn:bob:2', token: 'SYNTHETIC_BOB_TOKEN' };
    },
  };
}
async function submission(h: ReturnType<typeof fixture>) {
  return {
    viewId: (await h.service.prepare(1)).viewId,
    intent: 'password' as const,
    currentPassword: password,
    newPassword: 'SYNTHETIC new password',
  };
}

describe('账户安全桌面生产入口', () => {
  it.each(['password', 'sessions'] as const)(
    '%s只向当前账户固定路径提交一次，确认成功后清理本地会话',
    async (intent) => {
      const h = fixture();
      const input = await submission(h);
      await h.service.submit(
        1,
        intent === 'password' ? input : { viewId: input.viewId, intent, currentPassword: password },
      );
      expect(h.fetch).toHaveBeenCalledTimes(1);
      const [url, request] = h.fetch.mock.calls[0]!;
      expect(url).toBe(
        `https://account.test.invalid/api/olume/account/${intent === 'password' ? 'password' : 'sessions/revoke'}`,
      );
      expect(request).toMatchObject({
        method: 'POST',
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        headers: { Authorization: 'Bearer SYNTHETIC_TOKEN' },
      });
      expect(JSON.parse(String(request.body))).toEqual(
        intent === 'password'
          ? { currentPassword: password, newPassword: input.newPassword }
          : { currentPassword: password },
      );
      expect(h.signedOut()).toEqual(['cn:alice:1']);
    },
  );

  it.each([
    [400, 'INVALID_CURRENT_PASSWORD', 'ACCOUNT_SECURITY_CURRENT_PASSWORD_WRONG'],
    [400, 'INVALID_PASSWORD', 'ACCOUNT_SECURITY_NEW_PASSWORD_INVALID'],
    [409, 'PASSWORD_NOT_ENROLLED', 'ACCOUNT_SECURITY_PASSWORD_NOT_ENROLLED'],
    [401, 'UNAUTHORIZED', 'ACCOUNT_SECURITY_UNAUTHENTICATED'],
    [404, 'NOT_FOUND', 'ACCOUNT_SECURITY_UNAVAILABLE'],
  ])('拒绝%s/%s保留本地会话且不向窗口泄漏响应', async (status, serverCode, code) => {
    const h = fixture();
    h.fetch.mockImplementation(async () =>
      Response.json({ error: { code: serverCode, message: password } }, { status: Number(status) }),
    );
    const rejection = h.service.submit(1, await submission(h));
    await expect(rejection).rejects.toMatchObject({ code });
    await expect(rejection).rejects.not.toThrow(password);
    expect(h.signedOut()).toEqual([]);
  });

  it('429沿Retry-After锁住后续提交，准备视图只提供等待期限', async () => {
    vi.useFakeTimers();
    const h = fixture();
    h.fetch.mockImplementation(async () =>
      Response.json(
        { error: { code: 'RATE_LIMITED' } },
        { status: 429, headers: { 'Retry-After': '600' } },
      ),
    );
    const input = await submission(h);
    await expect(h.service.submit(1, input)).rejects.toMatchObject({
      code: 'ACCOUNT_SECURITY_RATE_LIMITED',
    });
    const view = await h.service.prepare(1);
    expect(view.retryAt).toBe(Date.now() + 600_000);
    await expect(h.service.submit(1, { ...input, viewId: view.viewId })).rejects.toMatchObject({
      code: 'ACCOUNT_SECURITY_RATE_LIMITED',
    });
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.signedOut()).toEqual([]);
  });

  it.each(['disconnect', 'invalid-success', 'server-error'] as const)(
    '%s只标记结果不明，不重发密码、不误退出',
    async (failure) => {
      const h = fixture();
      h.fetch.mockImplementation(async () => {
        if (failure === 'disconnect') throw new Error(password);
        return failure === 'server-error'
          ? new Response('', { status: 500 })
          : Response.json({ status: 'ok' });
      });
      const input = await submission(h);
      await expect(h.service.submit(1, input)).rejects.toMatchObject({
        code: 'ACCOUNT_SECURITY_RESULT_UNKNOWN',
      });
      const view = await h.service.prepare(1);
      expect(view.outcome).toBe('unknown');
      await expect(h.service.submit(1, { ...input, viewId: view.viewId })).rejects.toMatchObject({
        code: 'ACCOUNT_SECURITY_RESULT_UNKNOWN',
      });
      expect(h.fetch).toHaveBeenCalledTimes(1);
      expect(h.signedOut()).toEqual([]);
    },
  );

  it('伪造字段、其他窗口的view与换号后的view都不能发送秘密', async () => {
    const h = fixture();
    const input = await submission(h);
    await expect(h.service.submit(1, { ...input, ownerId: 'bob' })).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
    });
    await expect(h.service.submit(2, input)).rejects.toMatchObject({
      code: 'AUTH_FLOW_SUPERSEDED',
    });
    h.switchOwner();
    await expect(h.service.submit(1, input)).rejects.toMatchObject({
      code: 'AUTH_FLOW_SUPERSEDED',
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });

  it('超时中止网络请求，其他窗口不能并发重放，重新打开仍须核对结果', async () => {
    vi.useFakeTimers();
    const h = fixture();
    h.fetch.mockImplementation(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new Error('合成超时')), {
            once: true,
          });
        }),
    );
    const input = await submission(h);
    const running = h.service.submit(1, input);
    const rejected = expect(running).rejects.toMatchObject({
      code: 'ACCOUNT_SECURITY_RESULT_UNKNOWN',
    });
    const secondView = await h.service.prepare(2);
    await expect(
      h.service.submit(2, { ...input, viewId: secondView.viewId }),
    ).rejects.toMatchObject({ code: 'DEVICE_BUSY' });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
    expect(h.fetch.mock.calls[0]![1].signal?.aborted).toBe(true);
    expect((await h.service.prepare(1)).outcome).toBe('unknown');
    expect(h.fetch).toHaveBeenCalledTimes(1);
    expect(h.signedOut()).toEqual([]);
  });

  it.each(['cancel', 'switch'] as const)(
    '%s后的迟到成功不清理新账户、不自动重发',
    async (action) => {
      const h = fixture();
      let finish!: (response: Response) => void;
      h.fetch.mockImplementation(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const running = h.service.submit(1, await submission(h));
      const rejected = expect(running).rejects.toMatchObject({
        code: action === 'switch' ? 'AUTH_FLOW_SUPERSEDED' : 'ACCOUNT_SECURITY_RESULT_UNKNOWN',
      });
      if (action === 'switch') {
        h.switchOwner();
        h.service.invalidate();
      } else h.service.cancel(1);
      finish(success());
      await rejected;
      expect(h.signedOut()).toEqual([]);
      expect(h.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('服务已确认但本地退出失败时只允许继续清理，不重复服务端写入', async () => {
    const h = fixture();
    let fail = true;
    const service = createAccountSecurityService({
      session: () => ({
        owner: 'alice',
        token: 'SYNTHETIC',
        baseUrl: 'https://account.test.invalid',
      }),
      fetch: h.fetch,
      signOut: async () => {
        if (fail) throw new Error('合成存储失败');
      },
    });
    const input = { ...(await submission(h)), viewId: (await service.prepare(1)).viewId };
    await expect(service.submit(1, input)).rejects.toMatchObject({
      code: 'ACCOUNT_SECURITY_SIGNOUT_FAILED',
    });
    const view = await service.prepare(1);
    expect(view.outcome).toBe('changed');
    fail = false;
    await service.signOut(1, view.viewId);
    expect(h.fetch).toHaveBeenCalledTimes(1);
  });

  // 恢复码丢回执仅能由显式新操作替换，既有改密的未知结果行为仍独立。
  it('恢复码结果不明不重试或退出，重新准备的视图允许显式轮换', async () => {
    const h = fixture();
    const service = createAccountSecurityService({
      session: () => ({ owner: 'alice', token: 'SYNTHETIC', baseUrl: 'https://account.test.invalid' }),
      readRecoveryAvailability: async () => true,
      fetch: h.fetch,
      signOut: async () => { throw new Error('unexpected sign-out'); },
    });
    h.fetch.mockRejectedValueOnce(new Error(password));
    const request = { intent: 'recovery-issue', currentPassword: password };
    const first = await service.prepare(1);
    await expect(service.submit(1, { ...request, viewId: first.viewId })).rejects.toMatchObject({
      code: 'ACCOUNT_SECURITY_RECOVERY_RESULT_UNKNOWN',
    });
    const second = await service.prepare(1);
    expect(second.outcome).toBe('ready');
    expect(h.fetch).toHaveBeenCalledTimes(1);
    h.fetch.mockResolvedValueOnce(Response.json({ status: 'ok', recoveryCode: 'X'.repeat(43) }));
    expect(await service.submit(1, { ...request, viewId: second.viewId })).toBe('X'.repeat(43));
  });

  it('固定bridge经真实IPC验证sender，拒绝不可信窗口且返回值没有令牌', async () => {
    const h = fixture();
    const handlers = new Map<string, (event: IpcMainInvokeEvent, ...args: unknown[]) => unknown>();
    const trusted = { sender: { id: 1 } } as IpcMainInvokeEvent;
    let caller = trusted;
    registerAccountSecurityIpc(
      {
        handle: (channel, listener) => {
          handlers.set(channel, listener);
        },
      },
      h.service,
      (event) => {
        if (event !== trusted) throw new Error('合成不可信窗口');
      },
    );
    const bridge = createAccountSecurityBridge(async (channel, ...args) =>
      handlers.get(channel)!(caller, ...args),
    );
    const view = await bridge.prepare();
    expect(JSON.stringify(view)).not.toContain('SYNTHETIC');
    caller = { sender: { id: 2 } } as IpcMainInvokeEvent;
    await expect(
      bridge.submit({ viewId: view.viewId, intent: 'sessions', currentPassword: password }),
    ).rejects.toThrow('合成不可信窗口');
    expect(h.fetch).not.toHaveBeenCalled();
  });
});
