import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_SUBSCRIPTION_ACCOUNT, SUBSCRIPTION_ACCOUNTS_CHANNEL, type SubscriptionPoolView } from '../../../shared/subscriptionAccounts.js';
import { runDeviceLinkInvokeContext } from '../../device-link/invoke-context.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-settings-writes-'));
const scope = { owner: 'test', generation: 1, pending: false };
const prefs = (name: string) => path.join(root, scope.owner, name);
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (name: string) => prefs(name),
  getActiveAppSession: () => ({ dataOwnerId: scope.owner, generation: scope.generation }),
  activeOwnerScopeKey: () => scope.owner + ':' + scope.generation,
  isAppSessionBoundaryPending: () => scope.pending,
}));
vi.mock('../../userDataPath.js', () => ({ getUserDataDir: () => root }));
vi.mock('../../maker-host/logger-adapter.js', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { desktopMakerLogger: { ...logger, child: () => logger } };
});

type Handler = (event: object, raw: unknown) => Promise<SubscriptionPoolView>;
const h = vi.hoisted(() => ({ handlers: new Map<string, Handler>(), list: vi.fn(), broadcast: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: { handle: (id: string, handler: Handler) => h.handlers.set(id, handler) } }));
vi.mock('../../security/trustedAppRenderer.js', () => ({ assertTrustedAppRendererEvent: vi.fn() }));
vi.mock('../../device-link/index.js', () => ({ broadcast: h.broadcast }));
vi.mock('../../maker-host/createDesktopProviderService.js', () => ({ getDesktopProviderService: () => ({ listProviders: h.list }) }));
vi.mock('../../maker-host/session-provider-store.js', () => ({ getSessionProvider: () => null }));
vi.mock('../../maker-host/index.js', () => ({ getMakerIfReady: () => null }));
const order = await import('../../maker-host/provider-order-store.js');
const placement = await import('../placement.js');
const store = await import('../store.js');
const provider = { id: 'anthropic', source: 'builtin', auth: { method: 'oauth', native: 'claude' }, connected: true };
beforeEach(() => { h.list.mockResolvedValue([provider]); });
(await import('../ipc.js')).registerSubscriptionAccountsIpc();
const invoke = (raw: object) => h.handlers.get(SUBSCRIPTION_ACCOUNTS_CHANNEL)!({}, raw);
const read = () => invoke({ action: 'read', providerId: provider.id });
const write = (args: object) => invoke({ dataOwnerId: scope.owner, ownerGeneration: scope.generation, providerId: provider.id, ...args });
afterEach(() => { vi.restoreAllMocks(); h.broadcast.mockClear(); });
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it('设置入口修改默认账号备注，不创建登录池或改变连接状态，清除后恢复原名', async () => {
  scope.owner = 'account-label';
  const command = { action: 'configure', accountId: 'default', label: '  工作  ' };
  expect((await write(command)).accounts[0]).toMatchObject({ label: '工作', status: 'ready' });
  expect((await read()).accounts[0]?.label).toBe('工作');
  expect(store.readPool('anthropic')).toBeNull();
  await write({ ...command, label: null });
  expect((await read()).accounts[0]?.label).toBeUndefined();
  expect(h.broadcast).toHaveBeenCalledTimes(2);
});

it('设置入口只保存完整当前组顺序，换账号不串读，归组变化后拒绝旧排序', async () => {
  scope.owner = 'account-order';
  const id = 'olume-' + store.accountOwnerPrefix() + '-11111111-1111-4111-8111-111111111111';
  await store.updatePool('anthropic', pool => ({ ...pool, accounts: [
    { ...DEFAULT_SUBSCRIPTION_ACCOUNT, id: 'default' }, { ...DEFAULT_SUBSCRIPTION_ACCOUNT, id },
  ] }));
  const reorder = { action: 'reorder', accountIds: [id, 'default'] };
  await write(reorder);
  expect((await read()).accounts.map(row => row.id)).toEqual([id, 'default']);
  scope.owner = 'another';
  expect((await read()).accounts.map(row => row.id)).toEqual(['default']);
  await expect(write(reorder)).rejects.toThrow();
  scope.owner = 'account-order';
  await placement.createSubscriptionProvider('anthropic', id, '测试', () => 'aabbccdd');
  await expect(write(reorder)).rejects.toThrow();
  await expect(write({ action: 'configure', accountId: id, label: '错误' })).rejects.toThrow();
});

it('设置页清理已合并空组时，写入出错恢复显示顺序，重试只删除该组，保留账号和其他位置', async () => {
  scope.owner = 'empty-group';
  const id = await placement.createSubscriptionProvider('anthropic', 'default', '归档', () => 'aabbccdd');
  const remove = { action: 'remove-provider', providerId: id };
  order.setProviderOrder(['xd', id, 'hidden', 'openai']);
  await expect(write(remove)).rejects.toThrow();
  await placement.placeSubscriptionAccount('anthropic', 'default', 'anthropic');
  expect((await read()).emptyProviders).toEqual([{ id, name: '归档' }]);
  const rename = fs.renameSync;
  const failure = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === prefs('subscription-account-placement.json')) throw new Error('placement write unavailable');
    return rename(from, to);
  });
  await expect(write(remove)).rejects.toThrow();
  failure.mockRestore();
  expect(order.readProviderOrder()).toEqual(['xd', id, 'hidden', 'openai']);
  expect(h.broadcast).not.toHaveBeenCalled();
  expect((await write(remove)).accounts[0]?.id).toBe('default');
  expect(order.readProviderOrder()).toEqual(['xd', 'hidden', 'openai']);
  expect(placement.readCreatedSubscriptionProviders()).toEqual({});
});

it('远端、陌生参数、过期窗口、非订阅连接和等待期间换号都不能写入', async () => {
  scope.owner = 'account-guard';
  const edit = { action: 'configure', accountId: 'default', label: '不应写入' };
  await expect(runDeviceLinkInvokeContext({ channel: SUBSCRIPTION_ACCOUNTS_CHANNEL, controllerDeviceId: 'pc', assertTopicAccess: vi.fn() }, () => write(edit))).rejects.toThrow();
  await expect(write({ ...edit, paused: true })).rejects.toThrow();
  await expect(write({ ...edit, providerId: 'xd' })).rejects.toThrow();
  await expect(write({ ...edit, ownerGeneration: 0 })).rejects.toThrow();
  await expect(write({ ...edit, dataOwnerId: 'prior' })).rejects.toThrow();
  h.list.mockResolvedValueOnce([{ ...provider, source: 'organization' }]);
  await expect(write(edit)).rejects.toThrow();
  h.list.mockImplementationOnce(async () => { scope.generation++; return [provider]; });
  await expect(write(edit)).rejects.toThrow();
  expect(placement.readSubscriptionAccountName('anthropic', 'default')).toBeUndefined();
  expect(h.broadcast).not.toHaveBeenCalled();
});

it('恢复旧 Codex 连接后，按原账号读取和改名，不会替换 OpenAI 默认账号', async () => {
  scope.owner = 'legacy-codex';
  const builtin = { ...provider, id: 'openai', auth: { method: 'oauth', native: 'codex' } };
  const legacy = { ...builtin, source: 'user', id: 'legacy-codex', openAiAccount: { identity: 'local@example.test' } };
  h.list.mockResolvedValue([builtin, legacy]);
  await store.migrateLegacyCodexAccounts([{ providerId: legacy.id }], { preserveDefault: true, legacyDefault: false });
  const id = store.readLegacyCodexAccountId(legacy.id)!;
  await placement.restoreAutoMergedLegacyCodexAccounts(new Set([legacy.id]), { disable: vi.fn(), isDisabled: () => false });
  const saved = await write({ action: 'configure', accountId: id, providerId: legacy.id, label: '工作' });
  expect(saved.accounts).toMatchObject([{ id, identity: 'local@example.test', label: '工作' }]);
  const other = await invoke({ action: 'read', providerId: builtin.id });
  expect(other.accounts).toHaveLength(1);
  expect(other.accounts[0]?.id).toBe('default');
  expect(other.accounts[0]?.label).toBeUndefined();
  await expect(write({ action: 'configure', accountId: 'default', providerId: legacy.id, label: '其他' })).rejects.toThrow();
});

it('已缓存的目录不能重新加入已删除分组，空组不提供给远端或任务查询', async () => {
  scope.owner = 'retired-group';
  const id = await placement.createSubscriptionProvider('anthropic', 'default', '旧组', () => 'ccddeeff');
  await placement.placeSubscriptionAccount('anthropic', 'default', 'anthropic');
  const published = [{ id: 'xd' }, { id, subscriptionPool: 'anthropic' as const }, { id: 'anthropic' }];
  expect(placement.orderableProviderIds(published)).toEqual(['xd', id, 'anthropic']);
  const remote = await runDeviceLinkInvokeContext({
    channel: SUBSCRIPTION_ACCOUNTS_CHANNEL, controllerDeviceId: 'pc', assertTopicAccess: vi.fn(),
  }, read);
  expect(remote.emptyProviders).toBeUndefined();
  expect((await invoke({ action: 'read', providerId: provider.id, taskId: 'task' })).emptyProviders).toBeUndefined();
  await write({ action: 'remove-provider', providerId: id });
  expect(placement.orderableProviderIds(published)).toEqual(['xd', 'anthropic']);
});

it('保留同组中的 API 成员及顺序，不能通过原生账号列表删除仍有 API 成员的分组', async () => {
  scope.owner = 'mixed';
  h.list.mockResolvedValue([{ ...provider, id: 'openai', auth: { method: 'oauth', native: 'codex' } }]);
  const keys = await import('../apiKeyMembers.js');
  const id = await placement.createSubscriptionProvider('openai', 'default', '混合组', () => 'abcdef01');
  await placement.placeSubscriptionAccount('openai', 'default', 'openai');
  await keys.saveApiKeyPoolMembers(id, [{ connectionId: 'key-a' }], () => {});
  const mixed = () => invoke({ action: 'read', providerId: 'openai' });
  expect((await mixed()).emptyProviders).toBeUndefined();
  await expect(write({ action: 'remove-provider', providerId: id })).rejects.toThrow();
  await store.migrateLegacyCodexAccounts([{ providerId: 'legacy-b' }], { preserveDefault: true, legacyDefault: false });
  await keys.saveApiKeyPoolMembers('openai', [{ connectionId: 'key-b' }], () => {}, ['key-b', 'default']);
  const view = await mixed();
  expect(view.accounts).toHaveLength(2);
  expect(view.orderReadOnly).toBe(true);
  await expect(write({ action: 'reorder', providerId: 'openai', accountIds: view.accounts.map(account => account.id).reverse() })).rejects.toThrow();
  expect(keys.apiKeyPoolMembers(id)).toHaveLength(1);
  expect(keys.poolDispatchOrder('openai', [{ id: 'default' }, keys.apiKeyMemberForConnection('key-b')!])[0]?.id)
    .toBe(keys.apiKeyMemberForConnection('key-b')?.id);
});

it('不认领其他归属的旧订阅，保留它的暂停标记和原供应商状态', async () => {
  scope.owner = 'restore-owner';
  const id = 'olume-aaaaaaaaaaaa-11111111-1111-4111-8111-111111111111';
  await store.updatePool('openai', pool => ({
    ...pool, accounts: [{ ...DEFAULT_SUBSCRIPTION_ACCOUNT, id, paused: true }], legacyCodexAccounts: { old: id },
  }));
  const disable = vi.fn();
  expect(await placement.restoreAutoMergedLegacyCodexAccounts(new Set(['old']), { disable, isDisabled: () => true })).toBe(false);
  expect(disable).not.toHaveBeenCalled();
  expect(store.readPool('openai')?.accounts[0]?.paused).toBe(true);
});
