import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IpcMain, IpcMainInvokeEvent } from 'electron';
import { CindyAuthClient, tokenPairSchema } from '@cindy/auth-client';
import { createAccountService } from '../../../../../account-service/src/service.ts';
import { createStateStore } from '../../../../../account-service/src/store.ts';
import { createSessions, digest } from '../../../../../account-service/src/sessions.ts';
import { ServiceError, type GatewayAdapter } from '../../../../../account-service/src/contracts.ts';
import {
  GATEWAY_BINDING_IPC,
  type GatewayBindingResult,
  type GatewayBindingSubmission,
} from '../../../shared/gatewayBinding';
import { createGatewayBindingService, GatewayBindingError, type BindingSession } from '../service';
import { registerGatewayBindingIpc } from '../ipc';
import {
  createCredentialsSync,
  CredentialsRotationError,
  ROTATION_WAIT_TIMEOUT_MS,
  type CredentialsPayload,
} from '../../model-access/credentialsSync';
import { credentialSessionScope } from '../../model-access/credentialSessionScope';
import { createModelAccessCredentialsStore } from '../../model-access/credentialsStore';
afterEach(() => vi.useRealTimers());

const origin = 'https://binding.test.invalid';
const account = {
  id: 1,
  username: 'fixture',
  displayName: '合成身份',
  cookie: 'SYNTHETIC_COOKIE',
  apiKey: 'SYNTHETIC_KEY',
};
const catalog = {
  schemaVersion: 5 as const,
  accountTier: 'not_applicable' as const,
  models: [
    {
      id: 'fixture-model',
      name: 'fixture-model',
      availability: 'available' as const,
      agents: ['pi' as const],
      contextWindow: 4096,
    },
  ],
};
const event = (id = 1) => ({ sender: { id } }) as IpcMainInvokeEvent;
function view(result: GatewayBindingResult) {
  if (!result.ok) throw new Error(result.code);
  return result.view;
}
async function setup(useRealCredentials = false) {
  const gateway: GatewayAdapter = {
    login: vi.fn(async () => account),
    models: vi.fn(async () => catalog),
    usage: vi.fn(async () => ({ remainingUnits: 10, usedUnits: 0, requestCount: 0 })),
    infer: vi.fn(async () => {
      throw new Error('测试禁止推理');
    }),
  };
  const store = createStateStore();
  let deployment = 'fixture-deployment';
  const server = () =>
    createAccountService({
      deployment: { id: deployment, url: 'https://gateway.test.invalid' },
      publicUrl: origin,
      region: 'cn',
      signingKey: new Uint8Array(32).fill(9),
      gateway,
      store,
    });
  let handle = server();
  const raw = (url: string, init?: RequestInit) => handle(new Request(url, init));
  const auth = new CindyAuthClient({
    baseUrl: origin,
    region: 'cn',
    clientType: 'desktop',
    deviceId: 'fixture-device',
    fetch: raw,
  });
  const verifier = 'v'.repeat(64);
  const page = await raw(
    auth.buildAuthorizeUrl({
      kind: 'account',
      providerOrConnectionId: 'olume',
      redirectUri: 'http://127.0.0.1:49152/auth/callback',
      codeChallenge: digest(verifier),
      state: 'fixture-state',
    }),
  );
  const html = await page.text();
  const login = await raw(origin + '/api/auth/account/submit', {
    method: 'POST',
    headers: {
      Origin: origin,
      Cookie: page.headers.get('set-cookie')!.split(';')[0],
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      authorization: /name="authorization" value="([^"]+)"/.exec(html)![1],
      csrf: /name="csrf" value="([^"]+)"/.exec(html)![1],
      username: 'fixture',
      password: 'SYNTHETIC_PASSWORD',
    }),
  });
  const tokens = tokenPairSchema.parse(
    await auth.exchangeAuthorizationCode(
      new URL(login.headers.get('location')!).searchParams.get('code')!,
      verifier,
    ),
  );
  let session: BindingSession | null = {
    owner: tokens.membership.id,
    token: tokens.accessToken,
    baseUrl: origin,
  };
  const req = (path: string) =>
    raw(origin + path, { headers: { Authorization: `Bearer ${session?.token}` } });
  let key: string | null = (await (await req('/api/model-access/credentials')).json()).apiKey;
  let models: unknown = catalog;
  const fetch = vi.fn(raw);
  const credentialRequest = async (rotate = false): Promise<CredentialsPayload> => {
    const response = await fetch(
      origin + '/api/model-access/credentials' + (rotate ? '/rotate' : ''),
      {
        method: rotate ? 'POST' : 'GET',
        headers: { Authorization: `Bearer ${session?.token}` },
      },
    );
    if (!response.ok)
      throw Object.assign(new Error('合成服务拒绝'), {
        code: 'REJECTED',
        statusCode: response.status,
      });
    return response.json();
  };
  let metadata: string | null = null;
  const sync = useRealCredentials
    ? createCredentialsSync({
        fetchCredentials: () => credentialRequest(),
        rotateCredentials: () => credentialRequest(true),
        readXdKey: () => key,
        writeXdKey: async (value) => {
          key = value;
          return true;
        },
        store: createModelAccessCredentialsStore({
          read: () => metadata,
          write: (value) => {
            metadata = value;
          },
          remove: () => {
            metadata = null;
          },
        }),
        onStatusChange: () => {},
        retryDelaysMs: [],
      })
    : null;
  if (sync) {
    sync.handleAuthChange({
      isAuthenticated: true,
      userId: tokens.membership.id,
      realm: 'cn',
      sessionScope: credentialSessionScope(tokens.accessToken, origin, 'cn'),
    });
    await sync.sync();
  }
  const bindingError = (error: unknown): never => {
    if (error instanceof CredentialsRotationError)
      throw new GatewayBindingError(error.code === 'STALE_ACCOUNT' ? 'STALE_VIEW' : error.code);
    throw error;
  };
  const suspend = vi.fn((owner: string, signal: AbortSignal) => {
    if (owner !== session?.owner) throw new GatewayBindingError('STALE_VIEW');
    key = null;
    models = null;
    if (sync) {
      sync.suspend();
      return sync.waitForRotation(signal).catch(bindingError);
    }
  });
  const refresh = vi.fn(async () => {
    if (sync) {
      try {
        sync.resume();
        await sync.retry();
      } catch (error) {
        bindingError(error);
      }
      if (sync.getStatus().state !== 'ok') throw new Error('当前凭据未就绪');
      models = await (await req('/api/model-access/models?schemaVersion=5')).json();
      return;
    }
    const response = await req('/api/model-access/credentials');
    if (!response.ok) throw new Error('未就绪');
    key = (await response.json()).apiKey;
    models = await (await req('/api/model-access/models?schemaVersion=5')).json();
  });
  const service = createGatewayBindingService({
    session: () => {
      if (!session) throw new GatewayBindingError('UNAUTHENTICATED');
      if (!session.baseUrl) throw new GatewayBindingError('UNAVAILABLE');
      return session;
    },
    fetch,
    suspendCredentials: suspend,
    refreshCredentials: refresh,
  });
  const handlers = new Map<string, (event: IpcMainInvokeEvent, input?: unknown) => unknown>();
  const ipc: Pick<IpcMain, 'handle'> = {
    handle: (channel, listener) => {
      handlers.set(channel, listener);
    },
  };
  registerGatewayBindingIpc(ipc, service, (caller) => {
    if (caller.sender.id < 1) throw new Error('PERMISSION_DENIED');
  });
  const invoke = (channel: string, input?: unknown, id = 1) =>
    handlers.get(channel)!(event(id), input);
  const read = (recover = false, id = 1) =>
    invoke(GATEWAY_BINDING_IPC.read, { recover }, id) as Promise<GatewayBindingResult>;
  const submit = (input: GatewayBindingSubmission, id = 1) =>
    invoke(GATEWAY_BINDING_IPC.submit, input, id) as Promise<GatewayBindingResult>;
  const prepare = async (intent: GatewayBindingSubmission['intent'] = 'replace') => ({
    viewId: view(await read()).viewId,
    intent,
    username: 'fixture',
    password: 'SYNTHETIC_PASSWORD',
  });
  return {
    service,
    sync,
    auth,
    sessions: createSessions({
      store,
      signingKey: new Uint8Array(32).fill(9),
      issuer: origin,
      region: 'cn',
      deployment: { id: deployment, url: 'https://gateway.test.invalid' },
    }),
    tokens,
    store,
    gateway,
    fetch,
    raw,
    req,
    suspend,
    refresh,
    invoke,
    read,
    submit,
    prepare,
    key: () => key,
    models: () => models,
    setSession: (value: BindingSession | null) => {
      session = value;
      service.invalidate();
      sync?.handleAuthChange({
        isAuthenticated: !!value,
        userId: value?.owner,
        realm: 'cn',
        sessionScope: credentialSessionScope(value?.token ?? null, origin, 'cn'),
      });
    },
    switchDeployment: () => {
      deployment = 'next-deployment';
      handle = server();
    },
  };
}

describe('设置 IPC → 绑定业务 → 真实账户服务（内存 I/O）', () => {
  it('显式替换保持 OLUME 身份，先撤下旧 key，再获取新凭据与目录；不调用 rotate 或推理', async () => {
    const h = await setup();
    const before = await h.auth.getMe(h.tokens.accessToken);
    const oldKey = h.key();
    const input = await h.prepare();
    vi.mocked(h.gateway.login).mockResolvedValue({ ...account, id: 2, username: 'new-fixture' });
    const result = view(await h.submit({ ...input, username: 'new-fixture' }));
    expect(result).toMatchObject({ binding: { username: 'new-fixture' }, connectionReady: true });
    expect(await h.auth.getMe(h.tokens.accessToken)).toEqual(before);
    expect(h.key()).not.toBe(oldKey);
    expect(h.key()).not.toBeNull();
    expect(h.models()).toMatchObject(catalog);
    expect(h.suspend.mock.invocationCallOrder[0]).toBeLessThan(
      h.refresh.mock.invocationCallOrder[0],
    );
    const posts = h.fetch.mock.calls.filter(([, init]) => init?.method === 'POST');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0][1]?.body))).toMatchObject({
      deploymentId: 'fixture-deployment',
      expectedBindingId: expect.any(String),
    });
    expect(posts[0][1]).toMatchObject({ redirect: 'error', credentials: 'omit' });
    expect(JSON.stringify(result)).not.toMatch(/SYNTHETIC|accessToken|apiKey|cookie/);
    expect(h.gateway.infer).not.toHaveBeenCalled();
    expect(await h.submit(input)).toEqual({ ok: false, code: 'STALE_VIEW' });
    expect(await h.submit({ ...input, viewId: result.viewId })).toEqual({
      ok: false,
      code: 'STALE_VIEW',
    });
  });
  it('同账户重新授权保留绑定 ID 但刷新令牌', async () => {
    const h = await setup();
    const before = view(await h.read());
    const oldKey = h.key();
    const result = view(
      await h.submit({
        viewId: before.viewId,
        intent: 'reauthorize',
        username: account.username,
        password: 'SYNTHETIC',
      }),
    );
    expect(result.binding?.id).toBe(before.binding?.id);
    expect(h.key()).not.toBe(oldKey);
  });
  it('新部署未绑定时提交 expectedBindingId=null，身份不变', async () => {
    const h = await setup();
    const before = h.store.read().accounts;
    h.switchDeployment();
    expect(view(await h.read()).binding).toBeNull();
    expect(view(await h.submit(await h.prepare())).connectionReady).toBe(true);
    expect(h.store.read().accounts).toEqual(before);
    expect(JSON.parse(String(h.fetch.mock.calls.at(-1)?.[1]?.body)).expectedBindingId).toBeNull();
  });
  it('读取后部署变化返回冲突，旧凭据保持撤下，不重复提交', async () => {
    const h = await setup();
    const input = await h.prepare();
    h.switchDeployment();
    expect(await h.submit(input)).toEqual({ ok: false, code: 'CONFLICT' });
    expect(h.key()).toBeNull();
    expect(h.models()).toBeNull();
    expect(h.refresh).not.toHaveBeenCalled();
    expect(view(await h.read()).binding).toBeNull();
  });
  it.each([
    ['INVALID_CREDENTIALS', 401],
    ['MFA_REQUIRED', 403],
    ['ACCOUNT_DISABLED', 403],
    ['RATE_LIMITED', 429],
  ] as const)('%s 仅暴露固定错误码', async (code, status) => {
    const h = await setup();
    const input = await h.prepare();
    vi.mocked(h.gateway.login).mockRejectedValue(new ServiceError(code, status));
    expect(await h.submit(input)).toEqual({ ok: false, code });
    expect(h.refresh).not.toHaveBeenCalled();
  });
  it('POST 已提交但响应丢失：保持未知，只读恢复不重发授权，同绑定 ID 也不能冒充确认', async () => {
    const h = await setup();
    const input = await h.prepare('reauthorize');
    const oldKey = h.key();
    h.fetch.mockImplementation(async (url, init) => {
      const response = await h.raw(url, init);
      if (init?.method === 'POST') throw new Error('合成响应丢失');
      return response;
    });
    expect(await h.submit(input)).toEqual({ ok: false, code: 'RESULT_UNKNOWN' });
    expect(h.key()).toBeNull();
    expect(h.refresh).not.toHaveBeenCalled();
    const current = view(await h.read(true));
    expect(current).toMatchObject({ outcomeUnknown: true, connectionReady: true });
    expect(h.key()).not.toBe(oldKey);
    expect(h.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1);
  });
  it.each(['cancel', 'switch', 'logout'] as const)(
    '%s 使迟到的授权响应失效，不刷新后来账户',
    async (action) => {
      const h = await setup();
      const input = await h.prepare();
      const before = h.store.read().bindings;
      let finish!: () => void;
      const wait = new Promise<void>((resolve) => {
        finish = resolve;
      });
      vi.mocked(h.gateway.login).mockImplementation(async () => {
        await wait;
        return { ...account, id: 2 };
      });
      const result = h.submit(input);
      await vi.waitFor(() =>
        expect(h.fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true),
      );
      if (action === 'cancel') h.invoke(GATEWAY_BINDING_IPC.cancel);
      else
        h.setSession(
          action === 'logout' ? null : { owner: 'later', token: 'later', baseUrl: origin },
        );
      finish();
      expect(await result).toEqual({ ok: false, code: 'RESULT_UNKNOWN' });
      expect(h.refresh).not.toHaveBeenCalled();
      expect(h.store.read().bindings).toEqual(before);
    },
  );
  it('提交前取消，或跨窗口使用快照，均不会发送 POST', async () => {
    const h = await setup();
    const input = await h.prepare();
    expect(await h.submit(input, 2)).toEqual({ ok: false, code: 'STALE_VIEW' });
    h.invoke(GATEWAY_BINDING_IPC.cancel);
    expect(await h.submit(input)).toEqual({ ok: false, code: 'STALE_VIEW' });
    expect(h.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });
  it('未登录/未配置服务不出站，拒绝非可信调用与任意 URL', async () => {
    const h = await setup();
    h.setSession(null);
    expect(await h.read()).toEqual({ ok: false, code: 'UNAUTHENTICATED' });
    h.setSession({ owner: 'fixture', token: 'fixture', baseUrl: '' });
    expect(await h.read()).toEqual({ ok: false, code: 'UNAVAILABLE' });
    expect(() => h.invoke(GATEWAY_BINDING_IPC.read, {}, -1)).toThrow('PERMISSION_DENIED');
    expect(await h.invoke(GATEWAY_BINDING_IPC.read, { url: 'https://evil.invalid' })).toEqual({
      ok: false,
      code: 'INVALID_INPUT',
    });
    expect(h.fetch).not.toHaveBeenCalled();
  });
  it('GET 离线不会进入未知写入；成功绑定后的目录失败不要求重发 POST', async () => {
    const h = await setup();
    h.fetch.mockRejectedValueOnce(new Error('离线'));
    expect(await h.read()).toEqual({ ok: false, code: 'OFFLINE' });
    h.refresh.mockRejectedValueOnce(new Error('目录不可用'));
    expect(view(await h.submit(await h.prepare()))).toMatchObject({
      outcomeUnknown: false,
      connectionReady: false,
    });
  });
  it('读取后并发替换绑定导致 CAS 冲突，不覆盖新绑定', async () => {
    const h = await setup();
    const before = view(await h.read());
    vi.mocked(h.gateway.login).mockResolvedValue({ ...account, id: 2, username: 'concurrent' });
    const external = await h.raw(origin + '/api/olume/gateway-binding', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${h.tokens.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        deploymentId: before.deploymentId,
        expectedBindingId: before.binding?.id,
        username: 'concurrent',
        password: 'SYNTHETIC',
      }),
    });
    expect(external.status).toBe(200);
    expect(
      await h.submit({
        viewId: before.viewId,
        intent: 'replace',
        username: 'fixture',
        password: 'SYNTHETIC',
      }),
    ).toEqual({ ok: false, code: 'CONFLICT' });
    expect(view(await h.read()).binding?.username).toBe('concurrent');
    expect(h.refresh).not.toHaveBeenCalled();
  });
  it('原账户重授权不能偷偷改用户名；存储失败不发送密码', async () => {
    const h = await setup();
    const input = await h.prepare('reauthorize');
    expect(await h.submit({ ...input, username: 'other' })).toEqual({
      ok: false,
      code: 'INVALID_INPUT',
    });
    h.suspend.mockImplementation(() => {
      throw new GatewayBindingError('STORAGE_UNAVAILABLE');
    });
    expect(await h.submit(input)).toEqual({ ok: false, code: 'STORAGE_UNAVAILABLE' });
    expect(h.fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });
  it('账户切换使迟到的 GET 失效；单飞期间不能重复提交或读取', async () => {
    const h = await setup();
    let finish!: (response: Response) => void;
    const snapshot = view(await h.read());
    h.fetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const reading = h.read();
    expect(await h.read()).toEqual({ ok: false, code: 'BUSY' });
    h.setSession({ owner: 'later', token: 'later', baseUrl: origin });
    finish(new Response(JSON.stringify(snapshot)));
    expect(await reading).toEqual({ ok: false, code: 'STALE_VIEW' });
    expect(h.suspend).not.toHaveBeenCalled();
    expect(h.refresh).not.toHaveBeenCalled();
  });
});

describe('已发送轮换与绑定串行化：真实同步器 + 真实账户服务 + 内存 I/O', () => {
  function delayedRotation(h: Awaited<ReturnType<typeof setup>>) {
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let started!: () => void;
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    h.fetch.mockImplementation(async (url, init) => {
      if (url.endsWith('/rotate')) {
        started();
        await released;
      }
      return h.raw(url, init);
    });
    return { release, entered };
  }
  const bindingPosts = (h: Awaited<ReturnType<typeof setup>>) =>
    h.fetch.mock.calls.filter(
      ([url, init]) => url.endsWith('/gateway-binding') && init?.method === 'POST',
    );
  const rotationPosts = (h: Awaited<ReturnType<typeof setup>>) =>
    h.fetch.mock.calls.filter(([url]) => url.endsWith('/rotate'));

  it('旧 rotate 已发出但服务端未提交时，绑定等待其提交完成，再恢复与服务端一致的新 key', async () => {
    const h = await setup(true);
    const input = await h.prepare();
    const gate = delayedRotation(h);
    const rotating = h.sync!.rotate().catch((error) => error.code);
    await gate.entered;
    const binding = h.submit(input);
    expect(bindingPosts(h)).toHaveLength(0);
    expect(h.key()).toBeNull();
    expect(() => h.sync!.resume()).toThrow('ROTATION_PENDING');
    gate.release();
    expect(await rotating).toBe('STALE_ACCOUNT');
    expect(view(await binding).connectionReady).toBe(true);
    const actual = await (await h.req('/api/model-access/credentials')).json();
    expect(h.key()).toBe(actual.apiKey);
    expect(h.sync!.getStatus().state).toBe('ok');
    expect(rotationPosts(h)).toHaveLength(1);
    expect(bindingPosts(h)).toHaveLength(1);
  });
  it('等待轮换时取消只结束本次绑定，不伪装取消服务端轮换，也不在迟到成功后自动提交', async () => {
    const h = await setup(true);
    const input = await h.prepare();
    const gate = delayedRotation(h);
    const rotating = h.sync!.rotate().catch((error) => error.code);
    await gate.entered;
    const binding = h.submit(input);
    h.service.cancel(1);
    expect(await binding).toEqual({ ok: false, code: 'CANCELLED' });
    expect(await h.read(true)).toEqual({ ok: false, code: 'ROTATION_PENDING' });
    gate.release();
    await rotating;
    expect(bindingPosts(h)).toHaveLength(0);
    expect(h.key()).toBeNull();
    expect(view(await h.read(true)).connectionReady).toBe(true);
    expect(h.key()).toBe((await (await h.req('/api/model-access/credentials')).json()).apiKey);
    expect(rotationPosts(h)).toHaveLength(1);
    expect(bindingPosts(h)).toHaveLength(0);
  });
  it('等待超时不放行绑定，保留原轮换直到其明确结束；随后必须由用户重新发起绑定', async () => {
    const h = await setup(true);
    const input = await h.prepare();
    const gate = delayedRotation(h);
    const rotating = h.sync!.rotate().catch((error) => error.code);
    await gate.entered;
    vi.useFakeTimers();
    const binding = h.submit(input);
    await vi.advanceTimersByTimeAsync(ROTATION_WAIT_TIMEOUT_MS);
    expect(await binding).toEqual({ ok: false, code: 'ROTATION_PENDING' });
    expect(bindingPosts(h)).toHaveLength(0);
    expect(await h.read(true)).toEqual({ ok: false, code: 'ROTATION_PENDING' });
    gate.release();
    await rotating;
    expect(bindingPosts(h)).toHaveLength(0);
    expect(view(await h.submit(await h.prepare())).connectionReady).toBe(true);
    expect(bindingPosts(h)).toHaveLength(1);
    expect(rotationPosts(h)).toHaveLength(1);
  });
  it('旧轮换网络结果未知，即使服务端稍后提交，也不能靠读取/恢复或再次轮换绕过', async () => {
    const h = await setup(true);
    const input = await h.prepare();
    let lateCommit!: () => Promise<Response>;
    h.fetch.mockImplementation(async (url, init) => {
      if (url.endsWith('/rotate')) {
        lateCommit = () => h.raw(url, init);
        throw new Error('合成连接丢失，服务端仍可能执行');
      }
      return h.raw(url, init);
    });
    await expect(h.sync!.rotate()).rejects.toThrow('合成连接丢失');
    expect(await h.submit(input)).toEqual({ ok: false, code: 'ROTATION_RESULT_UNKNOWN' });
    expect(await h.read(true)).toEqual({ ok: false, code: 'ROTATION_RESULT_UNKNOWN' });
    expect((await lateCommit()).ok).toBe(true);
    expect(() => h.sync!.resume()).toThrow('ROTATION_RESULT_UNKNOWN');
    await expect(h.sync!.rotate()).rejects.toBeTruthy();
    expect(h.key()).toBeNull();
    expect(h.sync!.getStatus().state).not.toBe('ok');
    expect(bindingPosts(h)).toHaveLength(0);
    expect(rotationPosts(h)).toHaveLength(1);
  });
  it('真实 refresh 保留未知屏障；同设备新登录换 sid 后恢复，迟到的旧轮换不能污染新凭据', async () => {
    const h = await setup(true);
    let lateCommit!: () => Promise<Response>;
    h.fetch.mockImplementation(async (url, init) => {
      if (url.endsWith('/rotate')) {
        lateCommit = () => h.raw(url, init);
        throw new Error('合成连接丢失');
      }
      return h.raw(url, init);
    });
    await expect(h.sync!.rotate()).rejects.toThrow('合成连接丢失');
    const refreshed = await h.sessions.refresh(h.tokens.refreshToken, 'fixture-device');
    expect(credentialSessionScope(refreshed.accessToken, origin, 'cn')).toBe(
      credentialSessionScope(h.tokens.accessToken, origin, 'cn'),
    );
    h.setSession({ owner: refreshed.membership.id, token: refreshed.accessToken, baseUrl: origin });
    expect(await h.submit(await h.prepare())).toEqual({
      ok: false,
      code: 'ROTATION_RESULT_UNKNOWN',
    });
    expect(await h.read(true)).toEqual({ ok: false, code: 'ROTATION_RESULT_UNKNOWN' });

    const fresh = await h.sessions.issue(Object.keys(h.store.read().accounts)[0], 'fixture-device');
    expect(fresh.membership.id).toBe(h.tokens.membership.id);
    expect(credentialSessionScope(fresh.accessToken, origin, 'cn')).not.toBe(
      credentialSessionScope(h.tokens.accessToken, origin, 'cn'),
    );
    h.setSession({ owner: fresh.membership.id, token: fresh.accessToken, baseUrl: origin });
    expect((await h.sync!.sync()).state).toBe('ok');
    expect(view(await h.submit(await h.prepare())).connectionReady).toBe(true);
    const currentKey = h.key();
    expect((await lateCommit()).status).toBe(401);
    expect(h.key()).toBe(currentKey);
    expect(currentKey).toBe((await (await h.req('/api/model-access/credentials')).json()).apiKey);
    expect(h.sync!.getStatus().state).toBe('ok');
    expect(rotationPosts(h)).toHaveLength(1);
    expect(bindingPosts(h)).toHaveLength(1);
  });
  it('不同设备新 sid 不必等待旧 sid；旧会话轮换成功也只影响自己的推理凭据', async () => {
    const h = await setup(true);
    const gate = delayedRotation(h);
    const rotating = h.sync!.rotate().catch((error) => error.code);
    await gate.entered;
    const fresh = await h.sessions.issue(
      Object.keys(h.store.read().accounts)[0],
      'another-fixture-device',
    );
    h.setSession({ owner: fresh.membership.id, token: fresh.accessToken, baseUrl: origin });
    expect((await h.sync!.sync()).state).toBe('ok');
    expect(view(await h.submit(await h.prepare())).connectionReady).toBe(true);
    const currentKey = h.key();
    gate.release();
    expect(await rotating).toBe('STALE_ACCOUNT');
    expect(h.key()).toBe(currentKey);
    expect(currentKey).toBe((await (await h.req('/api/model-access/credentials')).json()).apiKey);
    expect(h.sync!.getStatus().state).toBe('ok');
  });
  it('服务端明确拒绝旧轮换后可以继续用户的绑定，未自动重发轮换', async () => {
    const h = await setup(true);
    const input = await h.prepare();
    h.fetch.mockImplementation((url, init) =>
      url.endsWith('/rotate')
        ? Promise.resolve(
            new Response(JSON.stringify({ error: { code: 'RATE_LIMITED' } }), { status: 429 }),
          )
        : h.raw(url, init),
    );
    await expect(h.sync!.rotate()).rejects.toMatchObject({ statusCode: 429 });
    expect(view(await h.submit(input)).connectionReady).toBe(true);
    expect(rotationPosts(h)).toHaveLength(1);
    expect(bindingPosts(h)).toHaveLength(1);
  });
});
