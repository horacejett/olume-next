import { beforeEach, expect, it, vi } from 'vitest';
import { providerShareHostPeer, sharedTaskHostPeer } from '@cindy/device-link';
import { runDeviceLinkInvokeContext } from '../../device-link/invoke-context.js';
import { SUBSCRIPTION_ACCOUNTS_CHANNEL, type SubscriptionPoolView } from '../../../shared/subscriptionAccounts.js';

type ReadHandler = (event: object, raw: unknown) => Promise<SubscriptionPoolView>;

const h = vi.hoisted(() => ({
  handlers: new Map<string, ReadHandler>(),
  owner: 'owner-a', boundary: false,
  placed: vi.fn(), label: vi.fn(), binding: vi.fn(),
  trusted: vi.fn(), list: vi.fn(), readPool: vi.fn(),
}));
vi.mock('electron', () => ({
  ipcMain: { handle: (name: string, handler: ReadHandler) => h.handlers.set(name, handler) },
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: h.trusted }));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => h.owner,
  getActiveAppSession: () => ({ dataOwnerId: h.owner }),
  isAppSessionBoundaryPending: () => h.boundary,
}));
vi.mock('../../maker-host/createDesktopProviderService.js', () => ({
  getDesktopProviderService: () => ({ listProviders: h.list }),
}));
vi.mock('../../maker-host/index.js', () => ({ getMakerIfReady: () => null }));
vi.mock('../../maker-host/session-provider-store.js', () => ({ getSessionProvider: () => null }));
vi.mock('../placement.js', () => ({
  accountProviderId: h.placed,
  readSubscriptionAccountName: h.label,
  readEmptySubscriptionProviders: () => [],
}));
vi.mock('../apiKeyMembers.js', () => ({ poolDispatchOrder: (_id: string, rows: unknown[]) => rows }));
vi.mock('../store.js', () => ({
  readPool: h.readPool,
  isOwnedSubscriptionAccountId: (id: string) => id === 'default',
  defaultPool: () => ({ strategy: 'expiring', accounts: [{ id: 'default', paused: false, limit: 4, weight: 1 }] }),
  readAccountBinding: h.binding,
}));
import { registerSubscriptionAccountsIpc } from '../ipc.js';

const provider = {
  id: 'openai', source: 'builtin', auth: { method: 'oauth', native: 'codex' }, connected: true,
  openAiAccount: { identity: 'demo@example.test', directory: '/private/demo', secret: 'fixture' },
};
const command = { action: 'read', providerId: provider.id };
registerSubscriptionAccountsIpc();
const invoke = (raw: unknown = command) => h.handlers.get(SUBSCRIPTION_ACCOUNTS_CHANNEL)!({}, raw);
const remote = (controllerDeviceId: string, assertTopicAccess?: () => void, raw = command) =>
  runDeviceLinkInvokeContext({ channel: SUBSCRIPTION_ACCOUNTS_CHANNEL, controllerDeviceId, assertTopicAccess }, () => invoke(raw));

beforeEach(() => {
  h.owner = 'owner-a';
  h.boundary = false;
  h.list.mockReset().mockResolvedValue([provider]);
  h.placed.mockReset().mockReturnValue('openai');
  h.label.mockReset();
  h.binding.mockReset();
  h.readPool.mockReset().mockReturnValue(null);
  h.trusted.mockReset();
});

it('设置页读取现有授权账户，既不自动认领也不返回凭据记录', async () => {
  const result = await invoke();
  expect(h.trusted).toHaveBeenCalledTimes(1);
  expect(h.list).toHaveBeenCalledWith({ allowSideEffects: false });
  expect(result).toEqual({
    providerId: 'openai', kind: 'openai', configured: false, strategy: 'expiring',
    accounts: [{ id: 'default', paused: false, limit: 4, weight: 1, directory: '', status: 'ready', running: 0, identity: 'demo@example.test' }],
  });
  h.list.mockResolvedValue([{ ...provider, connected: false }]);
  const disconnected = await invoke();
  expect(disconnected.accounts[0]?.status).toBe('signed-out');
  expect(disconnected.accounts[0]?.identity).toBeUndefined();
});

it('读取当前组的名称和并发设置，已移动或不属于当前用户的账户不对外展示', async () => {
  h.readPool.mockReturnValue({ strategy: 'order', accounts: [
    { id: 'default', paused: false, limit: 4, limitSet: true, weight: 1 },
    { id: 'other-owner', paused: false },
  ] });
  h.label.mockReturnValue('项目账号');
  expect((await invoke()).accounts).toMatchObject([{ id: 'default', label: '项目账号', limit: 4, limitSet: true }]);
  expect(h.label).toHaveBeenCalledTimes(1);
  expect(h.placed).toHaveBeenCalledWith('openai', 'default');
  h.placed.mockReturnValue('openai-sub-12345678');
  expect((await invoke()).accounts).toEqual([]);
  expect(h.label).toHaveBeenCalledTimes(1);
});

it('仅允许本机任务追溯同一通道已绑定的旧账户，移动分组后不向跨机任务公开', async () => {
  const task = { ...command, taskId: 'task-1' };
  h.readPool.mockReturnValue({ strategy: 'order', accounts: [
    { id: 'default', paused: false, limit: 4, weight: 1 },
  ] });
  h.placed.mockReturnValue('openai-sub-12345678');
  h.binding.mockReturnValue({ accountId: 'default', via: 'openai' });
  expect(await invoke(task)).toMatchObject({ boundAccountId: 'default', accounts: [{ id: 'default' }] });
  expect(h.binding).toHaveBeenCalledWith('task:task-1', 'openai');
  h.binding.mockReturnValue({ accountId: 'default', via: 'openai-sub-12345678' });
  expect((await invoke(task)).accounts).toEqual([]);
  h.binding.mockClear();
  await expect(remote('desktop', vi.fn(), task)).rejects.toThrow();
  expect(h.binding).not.toHaveBeenCalled();
});

it('已暂停或失效的连接不能按已登录展示，不可返回链接目录和令牌', async () => {
  h.readPool.mockReturnValue({ strategy: 'order', accounts: [
    { id: 'default', paused: true, limit: 3, weight: 2, linkedLogin: { directory: '/private/demo' }, longLivedToken: { token: 'fixture' } },
    { id: 'other-owner', paused: false },
  ] });
  const result = await invoke();
  expect(result.accounts).toEqual([
    { id: 'default', paused: true, limit: 3, weight: 2, directory: '', running: 0, status: 'unavailable' },
  ]);
});

it('设备端只允许已授权的同账号只读查询，读取前后复核连接代次', async () => {
  const assertAccess = vi.fn();
  const result = await remote('desktop', assertAccess);
  expect(result.accounts[0]?.status).toBe('ready');
  // 请求进入、异步读取授权状态后、返回前都要核验。
  expect(assertAccess).toHaveBeenCalledTimes(3);
  expect(h.trusted).not.toHaveBeenCalled();
  h.list.mockClear();
  for (const id of [providerShareHostPeer('share-one', 'laptop'), sharedTaskHostPeer('task-one', 'laptop'), 'share:one']) {
    await expect(remote(id, assertAccess)).rejects.toThrow();
  }
  await expect(remote('unapproved')).rejects.toThrow();
  await expect(remote('desktop', assertAccess, { ...command, action: 'configure' })).rejects.toThrow();
  expect(h.list).not.toHaveBeenCalled();
});

it('读取途中连接撤销或切换账号，不发回前一账号的数据', async () => {
  let current = true;
  h.list.mockImplementationOnce(async () => { current = false; return [provider]; });
  await expect(remote('desktop', () => { if (!current) throw new Error('revoked'); })).rejects.toThrow('revoked');
  h.list.mockImplementationOnce(async () => { h.owner = 'owner-b'; return [provider]; });
  await expect(invoke()).rejects.toThrow('Subscription accounts changed');
  expect(h.readPool).not.toHaveBeenCalled();
});

it('无账户、非应用窗口、操作命令及请求额外权限的参数在读取前被拒绝', async () => {
  h.trusted.mockImplementationOnce(() => { throw new Error('untrusted'); });
  await expect(invoke()).rejects.toThrow('untrusted');
  await expect(invoke({ ...command, action: 'login', loginKey: 'unused' })).rejects.toThrow();
  await expect(invoke({ ...command, retryStatus: true })).rejects.toThrow();
  h.boundary = true;
  await expect(invoke()).rejects.toThrow();
  h.boundary = false;
  h.owner = '';
  await expect(invoke()).rejects.toThrow();
  expect(h.list).not.toHaveBeenCalled();
});

it('普通 API 密钥和官方通道不能被用作订阅池，内部错误不透传', async () => {
  h.list.mockResolvedValue([{ ...provider, auth: { method: 'apiKey' } }, { ...provider, id: 'xd' }]);
  await expect(invoke()).rejects.toThrow('Subscription account unavailable');
  await expect(invoke({ ...command, providerId: 'xd' })).rejects.toThrow('Subscription account unavailable');
  h.list.mockRejectedValue(new Error('/private/config'));
  await expect(invoke()).rejects.toThrow('Subscription account unavailable');
});
