import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { afterAll, afterEach, expect, it, vi } from 'vitest';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-placement-'));
const scope = { owner: 'owner-a', pending: false };
const prefs = (name: string) => path.join(root, scope.owner, name);
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (name: string) => prefs(name),
  getActiveAppSession: () => ({ dataOwnerId: scope.owner }),
  activeOwnerScopeKey: () => scope.owner,
  isAppSessionBoundaryPending: () => scope.pending,
}));
vi.mock('../../userDataPath.js', () => ({ getUserDataDir: () => root }));
vi.mock('../../maker-host/logger-adapter.js', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { desktopMakerLogger: { ...logger, child: () => logger } };
});

const order = await import('../../maker-host/provider-order-store.js');
const placement = await import('../placement.js');
const keys = await import('../apiKeyMembers.js');
const store = await import('../store.js');
afterEach(() => {
  vi.restoreAllMocks();
  scope.owner = 'owner-a';
  scope.pending = false;
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it.each([false, true])('分组删除失败时保留顺序和账户名称，重试后同步清理（最后一项 %s）', async last => {
  scope.owner = last ? 'last' : 'many';
  if (!last) await placement.createSubscriptionProvider('openai', 'default', '其他', () => '87654321');
  const provider = await placement.createSubscriptionProvider('anthropic', 'default', '工作', () => '12345678');
  await placement.writeSubscriptionAccountName('anthropic', ['default'], '工作账户');
  order.setProviderOrder(['xd', provider, 'hidden', 'openai']);
  const readOrder = () => JSON.parse(fs.readFileSync(prefs('provider-order-prefs.json'), 'utf8')).providerOrder;
  const original = readOrder();
  const rename = fs.renameSync;
  const unlink = fs.unlinkSync;
  const clearFailure = vi.spyOn(fs, 'unlinkSync').mockImplementation(file => {
    if (file === prefs('subscription-account-placement.json')) throw new Error('placement write unavailable');
    return unlink(file);
  });
  const failure = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
    if (to === prefs('subscription-account-placement.json')) throw new Error('placement write unavailable');
    return rename(from, to);
  });
  await expect(placement.deleteCreatedSubscriptionProvider(provider)).rejects.toThrow('placement write unavailable');
  clearFailure.mockRestore();
  failure.mockRestore();
  expect(readOrder()).toEqual(original);
  expect(placement.accountProviderId('anthropic', 'default')).toBe(provider);
  expect(placement.readSubscriptionAccountName('anthropic', 'default')).toBe('工作账户');
  await placement.deleteCreatedSubscriptionProvider(provider);
  expect(readOrder()).toEqual(['xd', 'hidden', 'openai']);
  expect(placement.accountProviderId('anthropic', 'default')).toBe('anthropic');
  expect(placement.readSubscriptionAccountName('anthropic', 'default')).toBeUndefined();
  if (!last) expect(placement.accountProviderId('openai', 'default')).toBe('openai-sub-87654321');
});

it('撤销时只恢复原账户的排序，并保留其他修改', () => {
  scope.owner = 'rollback-a';
  order.setProviderOrder(['xd', 'entry', 'target', 'hidden']);
  const restore = order.stageProviderOrderClear('target');
  order.setProviderOrder(['xd', 'entry', 'hidden', 'new']);
  scope.owner = 'rollback-b';
  order.setProviderOrder(['xd', 'work']);
  expect(restore()).toBe(true);
  expect(restore()).toBe(true);
  expect(order.readProviderOrder()).toEqual(['xd', 'work']);
  scope.owner = 'rollback-a';
  expect(order.readProviderOrder()).toEqual(['xd', 'entry', 'target', 'hidden', 'new']);
});

it('使用原有连接 ID、显式并发上限与顺序，拆分再合并保持一致，禁止跨账户重用', async () => {
  scope.owner = 'key-a';
  const valid = () => {};
  const inputs = [{ connectionId: 'key-a', limit: 4, limitSet: true as const }, { connectionId: 'key-b' }];
  await keys.saveApiKeyPoolMembers('openai', inputs, valid, ['key-b', 'key-a']);
  const first = keys.apiKeyMemberForConnection('key-a')!;
  expect(first.id).toMatch(/^olume-/);
  const oldId = first.id.replace(/^olume-/, 'cindy-');
  const file = prefs('subscription-api-key-members.json');
  const content = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, content.replaceAll(first.id, oldId));
  scope.owner = 'key-b';
  expect(keys.apiKeyPoolMembers()).toEqual([]);
  scope.owner = 'key-a';
  expect(keys.apiKeyMemberForConnection('key-a')).toEqual({ ...first, id: oldId });
  await keys.saveApiKeyPoolMembers('openai', inputs, valid, ['key-b', 'key-a']);
  const merged = keys.apiKeyMemberForConnection('key-a')!;
  expect(merged).toMatchObject({ id: oldId, limit: 4, limitSet: true, providerId: 'openai' });
  expect(keys.poolDispatchOrder('openai', keys.apiKeyPoolMembers()).map(m => m.connectionId)).toEqual(['key-b', 'key-a']);
  await expect(keys.saveApiKeyPoolMembers('other', [inputs[0]], valid)).rejects.toThrow('already belongs');
  await keys.restoreStandaloneApiKeyMember(merged, valid);
  expect(keys.apiKeyMemberForConnection('key-a')).toMatchObject({ id: oldId, providerId: 'key-a' });
  await keys.saveApiKeyPoolMembers('openai', [inputs[0]], valid, undefined, undefined, undefined, true);
  expect(keys.apiKeyMemberForConnection('key-a')).toEqual(merged);
  scope.pending = true;
  await expect(keys.restoreStandaloneApiKeyMember(merged, valid)).rejects.toThrow('owner changed');
  expect(keys.apiKeyMemberForConnection('key-a')).toEqual(merged);
});

it('旧连接拆分仅恢复自动合并项，保留人工分组、暂停状态和原生目录', async () => {
  scope.owner = 'upgrade-a';
  await store.migrateLegacyCodexAccounts([{ providerId: 'first', paused: true }, { providerId: 'second' }],
    { preserveDefault: true, legacyDefault: false });
  const first = store.readLegacyCodexAccountId('first')!;
  const second = store.readLegacyCodexAccountId('second')!;
  const original = store.accountDirectory('openai', first);
  await placement.placeSubscriptionAccount('openai', second, 'openai');
  const disabled = new Set<string>();
  const restore = () => placement.restoreAutoMergedLegacyCodexAccounts(new Set(['first', 'second']), {
    disable: id => disabled.add(id), isDisabled: id => disabled.has(id),
  });
  expect(await restore()).toBe(true);
  expect(placement.accountProviderId('openai', first)).toBe('first');
  expect(placement.accountProviderId('openai', second)).toBe('openai');
  expect(disabled).toEqual(new Set(['first']));
  expect(store.accountDirectory('openai', first)).toBe(original);
  expect(await restore()).toBe(false);
});
