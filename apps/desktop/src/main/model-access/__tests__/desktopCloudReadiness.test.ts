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
  refresh: async () => false,
  invalidateSession: vi.fn(),
}));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ mode: host.owner ? 'cloud' : 'local', dataOwnerId: host.owner }),
  activeOwnerScopeKey: () => host.owner,
  isAppSessionBoundaryPending: () => host.pending,
}));
vi.mock('../../clientEndpointsService.js', () => ({
  getClientEndpoint: (key: string) => ['authApiBaseUrl', 'modelAccessApiBaseUrl'].includes(key) ? host.endpoint : '',
}));
vi.mock('../../logger.js', () => ({ createLogger: () => ({ info: vi.fn(), warn: host.warn, error: vi.fn(), debug: vi.fn() }) }));
vi.mock('../../i18n.js', () => ({ getResolvedMainLocale: () => 'zh-CN' }));
vi.mock('../../secrets/providerSecretStore.js', () => ({
  getProviderSecretStore: () => ({
    get: (id: string) => host.keys.get(`${host.owner}:${id}`) ?? null,
    set: (id: string, key: string) => { host.keys.set(`${host.owner}:${id}`, key); return true; },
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
import { getModelAccessStatus, initModelAccess, refreshXdGatewayModels, resetModelAccessForTest } from '../index';
import { getActiveCatalog, getXdGatewayModels, setCustomProviders, setXdGatewayModels } from '../../maker-host/active-catalog';
import { inferProviderIdForModel, getProviderRoutingDescriptor } from '../../maker-host/provider-route';
import { buildUserProvider } from '@cindy/model-providers';
import { effectiveXdGatewayBaseUrl } from '../effectiveEndpoint';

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
  host.fetch.mockReset(); host.refreshHosts.mockClear(); host.warn.mockClear();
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
