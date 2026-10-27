import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthFetch, AuthMembership } from '@cindy/auth-client';

// 只替换宿主 I/O：合成认证事件、内存凭据、网络和宿主进程刷新；同步器/目录/路由都用生产模块。
const host = vi.hoisted(() => ({
  owner: null as string | null,
  token: null as string | null,
  endpoint: 'https://account.test.invalid',
  pending: false,
  keys: new Map<string, string>(),
  metadata: new Map<string, string>(),
  authListeners: [] as Array<(state: unknown) => void>,
  fetch: vi.fn(),
  ipc: new Map<string, (...args: unknown[]) => unknown>(),
  refreshHosts: vi.fn(),
  refreshAuth: vi.fn(async () => false),
  warn: vi.fn(),
}));
vi.mock('electron', () => ({
  app: { on: vi.fn(), removeListener: vi.fn() },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: (name: string, handler: (...args: unknown[]) => unknown) => host.ipc.set(name, handler) },
  net: { fetch: host.fetch },
}));
vi.mock('../../authManager.js', () => ({
  getAuthState: () => ({ mode: host.owner ? 'cloud' : 'local', isAuthenticated: !!host.owner,
    user: host.owner ? { id: host.owner, kind: 'personal', orgId: null } : null }),
  getAccessToken: () => host.token,
  getActiveAuthRealm: () => 'cn',
  onAuthStateChange: (listener: (state: unknown) => void) => host.authListeners.push(listener),
  refresh: host.refreshAuth,
  invalidateSession: vi.fn(),
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ mode: host.owner ? 'cloud' : 'local', dataOwnerId: host.owner }),
  activeOwnerScopeKey: () => host.owner,
  isAppSessionBoundaryPending: () => host.pending,
}));
vi.mock('../../clientEndpointsService.js', () => ({
  getClientEndpoint: (key: string) => ['authApiBaseUrl', 'modelAccessApiBaseUrl'].includes(key) ? host.endpoint : '',
  getClientEndpointForRealm: () => host.endpoint,
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: host.warn, error: vi.fn(), debug: vi.fn() }) }));
vi.mock('../../i18n.js', () => ({ getResolvedMainLocale: () => 'zh-CN' }));
vi.mock('../../secrets/providerSecretStore.js', () => ({
  getProviderSecretStore: () => ({
    get: (id: string) => host.keys.get(`${host.owner}:${id}`) ?? null,
    set: (id: string, key: string) => { host.keys.set(`${host.owner}:${id}`, key); return true; },
    remove: (id: string) => { host.keys.delete(`${host.owner}:${id}`); return { success: true }; },
  }),
  byokSnapshotSecretIo: { read: () => null, write: () => true },
}));
vi.mock('../credentialsStore.js', async (original) => {
  const actual = await original<typeof import('../credentialsStore.js')>();
  const store = actual.createModelAccessCredentialsStore({
    read: () => host.metadata.get(host.owner ?? '') ?? null,
    write: value => { host.metadata.set(host.owner ?? '', value); },
    remove: () => { host.metadata.delete(host.owner ?? ''); },
  }, () => host.owner);
  return { ...actual, getModelAccessCredentialsStore: () => store };
});
vi.mock('../../maker-host/index.js', () => ({
  scheduleCodexGatewayKeyRefresh: host.refreshHosts,
  prepareCodexForCustomProviderHostChange: vi.fn(),
  finalizeCodexAfterAuthModeChange: vi.fn(), cancelCodexAuthModeChange: vi.fn(),
}));
vi.mock('../../maker-host/model-disable-store.js', () => ({ migrateLegacyNamespacedModelDisableOverrides: vi.fn() }));
vi.mock('../../usage/modelPricing.js', () => ({ replaceGatewayModelPricing: () => ({}), trackGatewayModelPricingSync: vi.fn() }));
vi.mock('../../usage/referenceModelPricing.js', () => ({ broadcastReferenceModelPricing: vi.fn() }));
vi.mock('../mediaModels.js', () => ({ listExecutableMediaModels: async () => ({ models: [], unavailable: [] }), resetExecutableMediaModelCache: vi.fn() }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: vi.fn() }));

import { createDesktopAuthClient } from '../../authServiceClient';
import { getAuthState } from '../../authManager';
import { getAppCapabilities } from '../../appCapabilities';
import { getModelAccessStatus, initModelAccess, refreshXdGatewayModels, resetModelAccessForTest, suspendGatewayBindingCredentials, refreshGatewayBindingCredentials } from '../index';
import { getActiveCatalog, getXdGatewayModels, setCustomProviders, setXdGatewayModels } from '../../maker-host/active-catalog';
import { inferProviderIdForModel, getProviderRoutingDescriptor } from '../../maker-host/provider-route';
import { buildUserProvider } from '@cindy/model-providers';
import { effectiveXdGatewayBaseUrl } from '../effectiveEndpoint';
import { initGatewayBinding } from '../../gateway-binding';
import type { GatewayBindingResult } from '../../../shared/gatewayBinding';

const model = { id: 'fixture-text', name: 'Fixture Text', contextWindow: 32000,
  currency: 'USD', availability: 'available', agents: ['claude-code'], mode: 'chat',
  modalities: { input: ['text'], output: ['text'] },
  perAgent: { 'claude-code': { wireProtocol: 'anthropic-messages' } } };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function membership(id: string): AuthMembership {
  return { id, displayName: id, kind: 'personal', role: 'owner', email: null, orgId: null, orgName: null };
}
function publishOwner(id: string | null, token: string | null = null) {
  host.owner = id; host.token = token;
  for (const listener of host.authListeners) listener(getAuthState());
}
async function login(id = 'fixture-a') {
  const client = createDesktopAuthClient({ baseUrl: host.endpoint, region: 'cn', deviceId: 'fixture-device',
    clientType: 'desktop', fetch: host.fetch as AuthFetch });
  expect((await client.getProviders()).account).toBe(true);
  const result = await client.exchangeAuthorizationCode(id, 'fixture-verifier');
  if (result.status !== 'ok') throw new Error('合成账户未返回登录结果');
  publishOwner(result.membership.id, result.accessToken);
}

beforeEach(() => {
  host.owner = null; host.token = null; host.pending = false;
  host.endpoint = 'https://account.test.invalid';
  host.authListeners.length = 0; host.ipc.clear(); host.keys.clear(); host.metadata.clear();
  host.fetch.mockReset(); host.refreshHosts.mockClear(); host.warn.mockClear(); host.refreshAuth.mockReset(); host.refreshAuth.mockResolvedValue(false);
  host.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
    const path = new URL(url).pathname;
    if (path === '/api/auth/providers') return json({ region: 'cn', attribution: 'email', email: false, phone: false, social: [], account: true });
    if (path === '/api/auth/token') {
      const id = JSON.parse(String(init?.body)).code as string;
      return json({ status: 'ok', accessToken: `token-${id}`, refreshToken: `refresh-${id}`, membership: membership(id) });
    }
    if (path === '/api/model-access/credentials') return json({ endpoint: `https://${host.owner}.test.invalid/gateway`, apiKey: `key-${host.owner}` });
    if (path === '/api/model-access/models') return json({ schemaVersion: 5, accountTier: 'free', models: [model] });
    throw new Error(`未声明的合成请求: ${path}`);
  });
  initModelAccess();
});
afterEach(() => {
  publishOwner(null);
  resetModelAccessForTest(); setCustomProviders([]); setXdGatewayModels([]);
  vi.useRealTimers();
});

describe('桌面云账户到模型选择的离线组合链', () => {
  it('配置账户服务后经生产同步入口写入凭据、v5 目录并提供模型选择', async () => {
    await login();
    await vi.waitFor(() => expect({ models: getXdGatewayModels().map(value => value.id), warnings: host.warn.mock.calls }).toEqual({ models: [model.id], warnings: [] }));
    expect(getModelAccessStatus()).toMatchObject({ state: 'ok', accountTier: 'free' });
    expect(effectiveXdGatewayBaseUrl()).toBe('https://fixture-a.test.invalid/gateway');
    expect(host.keys.get('fixture-a:xd')).toBe('key-fixture-a');
    expect(inferProviderIdForModel(model.id, 'claude-code')).toBe('xd');
    expect(getActiveCatalog().providers.find(value => value.id === 'xd')?.models['claude-code']?.map(value => value.id)).toContain(model.id);
    expect(getAppCapabilities()).toMatchObject({ canUseCindyGateway: true, canUseCindyBilling: false, canUseDeviceLink: false });
    const credentialsRequest = host.fetch.mock.calls.find(([url]) => String(url).endsWith('/credentials'));
    expect(credentialsRequest?.[1].headers.Authorization).toBe('Bearer token-fixture-a');
  });

  it('取消后迟到的凭据不能写入已退出的 owner', async () => {
    let finish!: (response: Response) => void;
    // 从已认证事件入口开始，把网络悬挂在凭据请求，随后模拟取消登录/退出。
    host.fetch.mockReset();
    host.fetch.mockImplementation(() => new Promise<Response>(resolve => { finish = resolve; }));
    publishOwner('fixture-a', 'token-a');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    publishOwner(null);
    finish(json({ endpoint: 'https://old.test.invalid', apiKey: 'old-key' }));
    await Promise.resolve(); await Promise.resolve();
    expect(host.keys.size).toBe(0);
    expect(getModelAccessStatus().state).toBe('idle');
    expect(getXdGatewayModels()).toEqual([]);
  });

  it('模型目录网络故障保留同账号已验证目录，换号立即清空旧目录', async () => {
    await login();
    await vi.waitFor(() => expect(getXdGatewayModels()).toHaveLength(1));
    host.fetch.mockRejectedValue(new TypeError('offline'));
    await expect(refreshXdGatewayModels()).rejects.toBeTruthy();
    expect(getXdGatewayModels()).toHaveLength(1);
    publishOwner(null);
    expect(getXdGatewayModels()).toEqual([]);
  });

  it('登录后缺少模型服务时不发空地址请求或退避重试', async () => {
    host.endpoint = '';
    publishOwner('fixture-a', 'token-a');
    await vi.waitFor(() => expect(getModelAccessStatus().state).toBe('unsupported'));
    expect(host.fetch).not.toHaveBeenCalled();
    expect(host.keys.size).toBe(0);
    expect(getXdGatewayModels()).toEqual([]);
  });

  it('换号时旧目录响应不能覆盖新账号的目录和凭据', async () => {
    let finish!: (response: Response) => void;
    const original = host.fetch.getMockImplementation()!;
    host.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (new URL(url).pathname === '/api/model-access/models' && host.owner === 'fixture-a') {
        return new Promise<Response>(resolve => { finish = resolve; });
      }
      return original(url, init);
    });
    await login('fixture-a');
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    await login('fixture-b');
    finish(json({ schemaVersion: 5, accountTier: 'paid', models: [{ ...model, id: 'stale-a' }] }));
    await vi.waitFor(() => expect(getXdGatewayModels().map(value => value.id)).toEqual([model.id]));
    expect(effectiveXdGatewayBaseUrl()).toBe('https://fixture-b.test.invalid/gateway');
    expect(host.keys.get('fixture-b:xd')).toBe('key-fixture-b');
    expect(getModelAccessStatus().accountTier).toBe('free');
  });

  it('未配置云服务不影响本机自配模型选择', () => {
    host.endpoint = '';
    setCustomProviders([buildUserProvider({ id: 'local-fixture', name: 'Local Fixture', runtimes: {
      'claude-code': { baseUrl: 'http://127.0.0.1:9999', wireProtocol: 'anthropic-messages', models: [{ id: 'local-text', name: 'Local Text' }] },
    } })]);
    expect(getProviderRoutingDescriptor('local-fixture', 'claude-code', 'local-text')?.upstream).toBe('http://127.0.0.1:9999');
    expect(getProviderRoutingDescriptor('xd', 'claude-code', model.id)).toBeNull();
    expect(host.fetch).not.toHaveBeenCalled();
  });
});


describe('绑定提交使用现有模型同步链', () => {
  it('暂停撤下 key/endpoint/目录，拒绝隐式重试和 rotate；显式恢复获取新 key 和目录', async () => {
    await login();
    await vi.waitFor(() => expect(getXdGatewayModels()).toHaveLength(1));
    await suspendGatewayBindingCredentials('fixture-a');
    expect(host.keys.has('fixture-a:xd')).toBe(false);
    expect(effectiveXdGatewayBaseUrl()).toBe('');
    expect(getXdGatewayModels()).toEqual([]);
    const count = host.fetch.mock.calls.length;
    publishOwner('fixture-a', 'token-fixture-a');
    await expect(refreshXdGatewayModels()).rejects.toThrow();
    expect(host.fetch.mock.calls).toHaveLength(count);
    const original = host.fetch.getMockImplementation()!;
    host.fetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith('/credentials')
      ? json({ endpoint: 'https://new.test.invalid/gateway', apiKey: 'key-rotated' }) : original(url, init));
    await refreshGatewayBindingCredentials('fixture-a');
    expect(host.keys.get('fixture-a:xd')).toBe('key-rotated');
    expect(effectiveXdGatewayBaseUrl()).toBe('https://new.test.invalid/gateway');
    expect(getXdGatewayModels()).toHaveLength(1);
    expect(host.fetch.mock.calls.some(([url]) => String(url).endsWith('/rotate'))).toBe(false);
    expect(host.refreshHosts).toHaveBeenCalled();
  });
  it('暂停作废旧凭据响应；旧 owner 不能恢复后来账户', async () => {
    let finish!: (response: Response) => void;
    host.fetch.mockImplementation((url: string) => url.endsWith('/credentials')
      ? new Promise<Response>(resolve => { finish = resolve; }) : json({ schemaVersion: 5, accountTier: 'free', models: [model] }));
    publishOwner('fixture-a', 'token-fixture-a');
    await suspendGatewayBindingCredentials('fixture-a');
    finish(json({ endpoint: 'https://old.test.invalid', apiKey: 'key-old' }));
    await Promise.resolve(); await Promise.resolve();
    expect(host.keys.size).toBe(0);
    publishOwner(null);
    await expect(refreshGatewayBindingCredentials('fixture-a')).rejects.toThrow();
    expect(host.keys.size).toBe(0);
  });
  it('绑定暂停后，旧账号目录结束时排队的补发不能恢复目录', async () => {
    let finish!: (response: Response) => void;
    const original = host.fetch.getMockImplementation()!;
    host.fetch.mockImplementation((url: string, init?: RequestInit) => url.includes('/models')
      ? new Promise<Response>(resolve => { finish = resolve; }) : original(url, init));
    await login();
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    publishOwner('fixture-b', 'token-fixture-b');
    await vi.waitFor(() => expect(getModelAccessStatus().state).toBe('ok'));
    await suspendGatewayBindingCredentials('fixture-b');
    finish(json({ schemaVersion: 5, accountTier: 'free', models: [model] }));
    await new Promise(resolve => setImmediate(resolve));
    expect(host.fetch.mock.calls.filter(([url]) => String(url).includes('/models'))).toHaveLength(1);
    expect(getXdGatewayModels()).toEqual([]);
    expect(getModelAccessStatus().state).toBe('idle');
  });

});


describe('轮换与绑定的真实 main 接线', () => {
  it('已发出的旧轮换阻塞绑定 POST；旧轮换完成后才提交并恢复正确 key', async () => {
    await login(); await vi.waitFor(() => expect(getXdGatewayModels()).toHaveLength(1));
    initGatewayBinding();
    let serverKey = 'key-fixture-a';
    let release!: () => void;
    let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const gate = new Promise<void>(resolve => { release = resolve; });
    const original = host.fetch.getMockImplementation()!;
    const bindingSnapshot = { deploymentId: 'fixture', binding: { id: '55d09909-f248-4b89-ab77-f6ff1d7bf072', gatewayUserId: 1, username: 'fixture' } };
    host.fetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/rotate')) { entered(); await gate; serverKey = 'rotated-before-binding'; return json({ endpoint: 'https://fixture.invalid/gateway', apiKey: serverKey }); }
      if (url.endsWith('/gateway-binding')) {
        if (init?.method === 'POST') serverKey = 'bound-current-key';
        return json(bindingSnapshot);
      }
      if (url.endsWith('/credentials')) return json({ endpoint: 'https://fixture.invalid/gateway', apiKey: serverKey });
      return original(url, init);
    });
    const caller = { sender: { id: 41 } };
    const snapshot = await host.ipc.get('gateway-binding:read')!(caller) as GatewayBindingResult;
    if (!snapshot.ok) throw new Error(snapshot.code);
    const rotating = Promise.resolve(host.ipc.get('model-access:rotate')!()).catch(() => 'stale');
    await started;
    const binding = Promise.resolve(host.ipc.get('gateway-binding:submit')!(caller, {
      viewId: snapshot.view.viewId, intent: 'reauthorize', username: 'fixture', password: 'SYNTHETIC',
    })) as Promise<GatewayBindingResult>;
    expect(host.keys.has('fixture-a:xd')).toBe(false);
    expect(host.fetch.mock.calls.filter(([url, init]) => String(url).endsWith('/gateway-binding') && init?.method === 'POST')).toHaveLength(0);
    release(); await rotating;
    const result = await binding;
    expect(result).toMatchObject({ ok: true, view: { connectionReady: true } });
    expect(host.keys.get('fixture-a:xd')).toBe(serverKey);
    expect(serverKey).toBe('bound-current-key');
    expect(getModelAccessStatus().state).toBe('ok');
  });
  it('main 从 token 提取稳定 sid：refresh 不解除未知屏障，重新登录允许恢复', async () => {
    await login(); await vi.waitFor(() => expect(getXdGatewayModels()).toHaveLength(1));
    const acceptedToken = (sid: string, exp: number) => `synthetic.${Buffer.from(JSON.stringify({
      sid, exp, iss: host.endpoint, region: 'cn', aud: 'olume-desktop',
    })).toString('base64url')}.synthetic`;
    const oldSid = 'a8d09909-f248-4b89-ab77-f6ff1d7bf072';
    publishOwner('fixture-a', acceptedToken(oldSid, 1));
    await vi.waitFor(() => expect(getModelAccessStatus().state).toBe('ok'));
    const original = host.fetch.getMockImplementation()!;
    host.fetch.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith('/rotate')) throw new Error('合成网络失败');
      return original(url, init);
    });
    await expect(host.ipc.get('model-access:rotate')!()).rejects.toThrow();
    publishOwner('fixture-a', acceptedToken(oldSid, 2));
    expect(getModelAccessStatus()).toMatchObject({ state: 'failed', errorCode: 'ROTATION_RESULT_UNKNOWN' });
    await expect(refreshGatewayBindingCredentials('fixture-a')).rejects.toMatchObject({ code: 'ROTATION_RESULT_UNKNOWN' });
    publishOwner('fixture-a', acceptedToken('b8d09909-f248-4b89-ab77-f6ff1d7bf072', 3));
    await refreshGatewayBindingCredentials('fixture-a');
    expect(getModelAccessStatus().state).toBe('ok');
    expect(getXdGatewayModels()).toHaveLength(1);
    expect(host.fetch.mock.calls.filter(([url]) => String(url).endsWith('/rotate'))).toHaveLength(1);
  });
  it('轮换收到 401 不刷新 token 后自动重复 POST', async () => {
    await login(); await vi.waitFor(() => expect(getXdGatewayModels()).toHaveLength(1));
    const original = host.fetch.getMockImplementation()!;
    host.refreshAuth.mockResolvedValue(true);
    host.fetch.mockImplementation((url: string, init?: RequestInit) => url.endsWith('/rotate')
      ? json({ error: { code: 'TOKEN_EXPIRED' } }, 401) : original(url, init));
    await expect(host.ipc.get('model-access:rotate')!()).rejects.toThrow();
    expect(host.refreshAuth).not.toHaveBeenCalled();
    expect(host.fetch.mock.calls.filter(([url]) => String(url).endsWith('/rotate'))).toHaveLength(1);
  });
});
