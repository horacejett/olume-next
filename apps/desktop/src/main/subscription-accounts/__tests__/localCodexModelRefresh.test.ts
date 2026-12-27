import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';

// 复用 v0.1.206 legacyCodexPoolModelRefresh (#19579) 场景，以真实隔离分组文件检查两条刷新路径。
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-codex-models-'));
const scope = { owner: '', pending: false };
const disabled: Record<string, true> = {};
const signedOut = new Set<string>();
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (name: string) => path.join(root, scope.owner, name),
  getActiveAppSession: () => ({ dataOwnerId: scope.owner }),
  activeOwnerScopeKey: () => scope.owner,
  isAppSessionBoundaryPending: () => scope.pending,
}));
vi.mock('../../userDataPath.js', () => ({ getUserDataDir: () => root }));
vi.mock('../../maker-host/logger-adapter.js', () => {
  const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
  return { desktopMakerLogger: { ...logger, child: () => logger } };
});
vi.mock('../../maker-host/model-disable-store.js', () => ({
  readModelDisableOverrides: () => Object.keys(disabled).length ? { disabledProviders: disabled } : {},
}));
vi.mock('../../maker-host/codex-account-auth.js', () => ({
  codexAccountState: (id: string) => ({ authenticated: !signedOut.has(id) }),
  captureCodexAccountModelAccess: (id: string) => signedOut.has(id) ? null : () => !signedOut.has(id),
}));
const { refreshMergedCodexModels, refreshLocalStandaloneCodexModels } = await import('../localCodexModelRefresh.js');
const placement = await import('../placement.js');
const store = await import('../store.js');
const { resetLocalLoad } = await import('../localLoad.js');
type Options = Parameters<Parameters<typeof refreshMergedCodexModels>[0]>[0];
const refresh = vi.fn(async (options: Options) => { options.assertCurrent(); return true; });
const member = () => store.readLegacyCodexAccountId('work')!;

beforeEach(async () => {
  scope.owner = randomUUID();
  scope.pending = false;
  signedOut.clear();
  for (const key of Object.keys(disabled)) delete disabled[key];
  refresh.mockClear();
  await store.migrateLegacyCodexAccounts([{ providerId: 'work' }], { preserveDefault: true, legacyDefault: false });
  await placement.placeSubscriptionAccount('openai', member(), 'openai');
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

it.each([true, false])('默认账号暂停 %s 时均按并组前的原连接刷新一次，独立路径不重复刷新', async paused => {
  await store.updatePool('openai', pool => ({ ...pool,
    accounts: pool.accounts.map(row => row.id === 'default' ? { ...row, paused } : row),
  }));
  await Promise.all([refreshMergedCodexModels(refresh), refreshLocalStandaloneCodexModels('work', refresh)]);
  expect(refresh).toHaveBeenCalledExactlyOnceWith({
    credentialMode: 'oauth-bearer', providerId: 'work', assertCurrent: expect.any(Function),
  });
});

it('内建池断开后，只查询仍在使用的自建组中的原连接', async () => {
  await store.migrateLegacyCodexAccounts([{ providerId: 'second' }, { providerId: 'third' }],
    { preserveDefault: true, legacyDefault: false });
  const group = await placement.createSubscriptionProvider('openai', member(), '项目', () => '12345678');
  await placement.placeSubscriptionAccount('openai', store.readLegacyCodexAccountId('second')!, group);
  await store.updatePool('openai', pool => ({ ...pool, disconnected: true }));
  await refreshMergedCodexModels(refresh);
  expect(refresh.mock.calls.map(([options]) => options.providerId)).toEqual(['work', 'second']);
});

it('分组中一个连接失败时仍等待其他连接刷新完毕', async () => {
  await store.migrateLegacyCodexAccounts([{ providerId: 'second' }], { preserveDefault: true, legacyDefault: false });
  const finished: string[] = [];
  await expect(refreshMergedCodexModels(async ({ providerId }) => {
    if (providerId === 'work') throw new Error('model list unavailable');
    await new Promise<void>(resolve => setImmediate(resolve));
    finished.push(providerId);
    return true;
  })).rejects.toThrow('model list unavailable');
  expect(finished).toEqual(['second']);
});

it.each([
  ['暂停', () => store.updatePool('openai', pool => ({ ...pool,
    accounts: pool.accounts.map(row => row.id === member() ? { ...row, paused: true } : row),
  }))],
  ['断开', () => store.updatePool('openai', pool => ({ ...pool, disconnected: true }))],
  ['离组', () => placement.placeSubscriptionAccount('openai', member(), 'work')],
  ['主账号变化', () => { scope.owner = randomUUID(); }],
  ['正在切换', () => { scope.pending = true; }],
  ['凭据失效', () => { signedOut.add('work'); }],
  ['禁用分组', () => { disabled.openai = true; }],
  ['禁用来源', () => { disabled.work = true; }],
] as const)('%s 后拒收已发出的分页结果，也不继续查询', async (_, change) => {
  await expect(refreshMergedCodexModels(async options => {
    await change();
    options.assertCurrent();
    return true;
  })).rejects.toThrow('subscription changed');
  await refreshMergedCodexModels(refresh);
  expect(refresh).not.toHaveBeenCalled();
});

it('同一连接解除分组后只走独立刷新，登录代次失效时丢弃迟到结果', async () => {
  await placement.placeSubscriptionAccount('openai', member(), 'work');
  await refreshMergedCodexModels(refresh);
  expect(await refreshLocalStandaloneCodexModels('work', refresh)).toBe(true);
  expect(refresh).toHaveBeenCalledTimes(1);
  await expect(refreshLocalStandaloneCodexModels('work', async () => {
    resetLocalLoad('work');
    return true;
  })).rejects.toThrow('subscription changed');
});

it('保留未建池的独立连接并在撤权后停止读取', async () => {
  expect(await refreshLocalStandaloneCodexModels('standalone', refresh)).toBe(true);
  signedOut.add('standalone');
  expect(await refreshLocalStandaloneCodexModels('standalone', refresh)).toBe(false);
  expect(refresh).toHaveBeenCalledTimes(1);
});
