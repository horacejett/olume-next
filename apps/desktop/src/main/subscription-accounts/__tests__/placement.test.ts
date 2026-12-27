import path from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SubscriptionPoolConfig } from '../../../shared/subscriptionAccounts.js';
const h = vi.hoisted(() => ({
  owner: 'owner-a',
  order: [] as string[],
  generation: 1,
  bindings: {} as Record<string, { providerId: 'anthropic' | 'openai'; accountId: string; via?: string }>,
  pools: {} as Partial<Record<'anthropic' | 'openai', SubscriptionPoolConfig>>,
  beforeWrite: undefined as (() => void) | undefined,
  access: { disabledModels: {}, disabledProviders: {} } as { disabledModels: Record<string, true>; disabledProviders: Record<string, true> },
  placement: {} as Record<string, string>,
  accountNames: {} as Record<string, string>,
  created: {} as Record<string, import('../placement.js').CreatedSubscriptionProvider>,
  placementChecks: vi.fn(),
  apiMembers: {} as Record<string, { id: string; connectionId: string; providerId: string }>,
  apiChecks: vi.fn(),
  placementUnreadable: false,
  poolUnreadable: false,
  placementWriteFails: false,
  warn: vi.fn(),
}));
vi.mock('../../appSessionState.js', () => ({
  isAppSessionBoundaryPending: () => false,
  activeOwnerScopeKey: () => `${h.owner}:${h.generation}`,
  getActiveAppSession: () => ({ dataOwnerId: h.owner }),
  ownerScopedUserDataPath: vi.fn(),
}));
vi.mock('../../maker-host/logger-adapter.js', () => ({
  desktopMakerLogger: { child: () => ({ warn: h.warn, info: vi.fn(), debug: vi.fn(), error: vi.fn() }) },
}));
vi.mock('../../maker-host/override-settings-file.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../maker-host/override-settings-file.js')>(),
  createOverrideSettingsFile: (options: { label: string }) => options.label === 'provider-order'
    ? {
        readStrict: () => ({ providerOrder: h.order }),
        writePatch: (patch: { providerOrder: string[] }) => { h.order = patch.providerOrder; },
      }
    : options.label === 'subscription-api-key-members'
    ? { invalidateIfChanged: h.apiChecks, read: () => ({ members: h.apiMembers }) }
    : options.label === 'subscription-account-placement'
    ? {
        invalidateIfChanged: h.placementChecks,
        isUnreadable: () => h.placementUnreadable,
        read: () => ({ accounts: h.placement, providers: h.created, strategies: {}, ...(Object.keys(h.accountNames).length ? { accountNames: h.accountNames } : {}) }),
        updateAtomic: async (edit: (input: { value: { accounts: typeof h.placement; providers: typeof h.created; strategies: Record<string, never>; accountNames?: typeof h.accountNames } }) => { accounts?: typeof h.placement; providers?: typeof h.created; accountNames?: typeof h.accountNames }) => {
          h.beforeWrite?.();
          const next = edit({ value: { accounts: h.placement, providers: h.created, strategies: {}, ...(Object.keys(h.accountNames).length ? { accountNames: h.accountNames } : {}) } });
          if (h.placementWriteFails) throw new Error('placement write unavailable');
          if (next.accounts) h.placement = next.accounts;
          if (next.providers) h.created = next.providers;
          if ('accountNames' in next) h.accountNames = next.accountNames ?? {};
        },
      }
      : {
        invalidateIfChanged: () => {},
        isUnreadable: () => h.poolUnreadable,
        read: () => ({ bindings: h.bindings, pools: h.pools }),
        updateAtomic: async (edit: (input: { value: { pools: typeof h.pools; bindings: typeof h.bindings } }) => { pools?: typeof h.pools; bindings?: typeof h.bindings }) => {
          h.beforeWrite?.();
          const next = edit({ value: { pools: h.pools, bindings: h.bindings } });
          if (next.pools) h.pools = next.pools;
          if (next.bindings) h.bindings = next.bindings;
        },
      },
}));
vi.mock('../../userDataPath.js', () => ({
  getUserDataDir: () => path.join(homedir(), 'fake-olume-data'),
}));
import { accountDirectory, accountOwnerPrefix, deleteAccountBindings, migrateLegacyCodexAccounts, readAccountBinding, readLegacyCodexAccountId,
  readProviderBoundAccountIds, writeAccountBindings } from '../store.js';
import {
  normalizePlacementFile,
  accountProviderId,
  providerAccounts,
  accountSiblings,
  createSubscriptionProvider,
  deleteCreatedSubscriptionProvider,
  placeSubscriptionAccount,
  readMergedLegacyCodexAccountId,
  readOpenAiMergedLegacyAccountsIfReadable,
  restoreAutoMergedLegacyCodexAccounts,
} from '../placement.js';
it.each(['anthropic', 'openai'] as const)('persists CLI-origin %s placement without relocating its home', async kind => {
  const directory = accountDirectory(kind, 'default');
  const provider = await createSubscriptionProvider(kind, 'default', 'Account', () => '12345678');
  expect(accountProviderId(kind, 'default')).toBe(provider);
  expect(normalizePlacementFile({ accounts: h.placement, providers: h.created }).providers[provider].account).toBe('default');
  expect(accountDirectory(kind, 'default')).toBe(directory);
  await placeSubscriptionAccount(kind, 'default', kind);
  expect(accountProviderId(kind, 'default')).toBe(kind);
  expect(accountDirectory(kind, 'default')).toBe(directory);
});

beforeEach(() => {
  h.owner = 'owner-a';
  h.generation = 1;
  h.bindings = {};
  h.pools = {};
  h.beforeWrite = undefined;
  h.access = { disabledModels: {}, disabledProviders: {} };
  h.placement = {};
  h.accountNames = {};
  h.order = [];
  h.apiMembers = {};
  h.created = {};
  h.placementUnreadable = false;
  h.poolUnreadable = false;
  h.placementWriteFails = false;
});

it('moves and takes out all homes of an account atomically, including failed writes', async () => {
  const first = `cindy-${accountOwnerPrefix()}-11111111-1111-4111-8111-111111111111`;
  const second = `cindy-${accountOwnerPrefix()}-22222222-2222-4222-8222-222222222222`;
  h.placement = { [`openai:${first}`]: 'openai', [`openai:${second}`]: 'openai' };
  const before = structuredClone(h.placement);
  h.placementWriteFails = true;
  await expect(placeSubscriptionAccount('openai', [first, second], 'openai-target')).rejects.toThrow('placement write unavailable');
  expect(h.placement).toEqual(before);
  await expect(createSubscriptionProvider('openai', first, 'Account', () => '12345678', undefined, [second]))
    .rejects.toThrow('placement write unavailable');
  expect(h.placement).toEqual(before);
  expect(h.created).toEqual({});
  h.placementWriteFails = false;
  let eligible = true;
  h.beforeWrite = () => { eligible = false; };
  await expect(placeSubscriptionAccount('openai', [first, second], 'openai-target', () => {
    if (!eligible) throw new Error('Account is no longer eligible');
  })).rejects.toThrow('Account is no longer eligible');
  expect(h.placement).toEqual(before);
  let writes = 0;
  h.beforeWrite = () => { writes++; };
  await placeSubscriptionAccount('openai', [first, second], 'openai-target');
  expect(h.placement).toEqual({ [`openai:${first}`]: 'openai-target', [`openai:${second}`]: 'openai-target' });
  expect(writes).toBe(1);
  const target = await createSubscriptionProvider('openai', first, 'Account', () => '12345678', undefined, [second]);
  expect(h.placement).toEqual({ [`openai:${first}`]: target, [`openai:${second}`]: target });
  expect(h.created[target].account).toBe(first);
  expect(writes).toBe(2);
  await expect(placeSubscriptionAccount('openai', [first, '../escape'], 'openai')).rejects.toThrow('Account cannot be moved');
  expect(writes).toBe(2);
});

describe('legacy Codex account upgrade', () => {
  it('indexes persisted historical accounts by their actual source and follows binding writes', async () => {
    expect([...readProviderBoundAccountIds('openai', 'openai-sub-12345678')]).toEqual([]);
    await writeAccountBindings(['native:first'], 'openai', 'second', 'openai-sub-12345678');
    await writeAccountBindings(['native:other'], 'anthropic', 'third', 'anthropic-sub-12345678');
    expect([...readProviderBoundAccountIds('openai', 'openai-sub-12345678')]).toEqual(['second']);
    await writeAccountBindings(['native:first'], 'openai', 'third', 'openai-sub-12345678');
    expect([...readProviderBoundAccountIds('openai', 'openai-sub-12345678')]).toEqual(['third']);
    expect([...readProviderBoundAccountIds('anthropic', 'openai-sub-12345678')]).toEqual([]);
    await deleteAccountBindings(['native:first'], 'openai');
    expect(readAccountBinding('native:first', 'openai')).toBeUndefined();
    expect(readAccountBinding('native:other', 'anthropic')?.accountId).toBe('third');
  });
  it('leaves excess and invalid connections unmapped instead of hiding accounts it cannot import', async () => {
    h.pools.openai = { strategy: 'expiring', accounts: Array.from({ length: 32 }, (_, i) => ({
      id: `fixture-${i}`, paused: false, limit: 4, weight: 1,
    })) };
    await migrateLegacyCodexAccounts([{ providerId: 'openai-excess' }, { providerId: '../escape' }], {
      preserveDefault: false, legacyDefault: false,
    });
    expect(h.pools.openai.accounts).toHaveLength(32);
    expect(readLegacyCodexAccountId('openai-excess')).toBeUndefined();
    expect(readLegacyCodexAccountId('../escape')).toBeUndefined();
  });
  it('imports old connections once, preserves preferences and resolves their original homes', async () => {
    await migrateLegacyCodexAccounts([{ providerId: 'openai-a' }, { providerId: 'openai-b', paused: true }], {
      preserveDefault: false, legacyDefault: false,
    });
    const pool = h.pools.openai!;
    expect(pool.accounts).toHaveLength(2);
    const firstId = readLegacyCodexAccountId('openai-a')!;
    const secondId = readLegacyCodexAccountId('openai-b')!;
    expect(firstId).not.toBe(secondId);
    expect(accountDirectory('openai', firstId)).toBe(path.join(homedir(), 'fake-olume-data', 'codex-accounts', createHash('sha256').update(h.owner).digest('hex'), 'openai-a'));
    expect(pool.accounts.find(account => account.id === secondId)?.paused).toBe(true);
    pool.strategy = 'rotate';
    pool.accounts = pool.accounts.filter(account => account.id !== firstId);
    await migrateLegacyCodexAccounts([{ providerId: 'openai-a' }, { providerId: 'openai-b' }], {
      preserveDefault: true, legacyDefault: true,
    });
    expect(h.pools.openai?.strategy).toBe('rotate');
    expect(h.pools.openai?.accounts.map(account => account.id)).toEqual([secondId]);
    expect(readLegacyCodexAccountId('openai-a')).toBe(firstId);
  });

  it('preserves a bound private default and refuses an owner change while waiting to write', async () => {
    await migrateLegacyCodexAccounts([{ providerId: 'openai-a' }], { preserveDefault: true, legacyDefault: true });
    expect(h.pools.openai).toMatchObject({ legacyCodexDefault: true, accounts: [{ id: 'default' }, {}] });
    const before = JSON.stringify(h.pools);
    h.beforeWrite = () => { h.owner = 'owner-b'; };
    await expect(migrateLegacyCodexAccounts([{ providerId: 'openai-b' }], { preserveDefault: false, legacyDefault: false })).rejects.toThrow('owner');
    expect(JSON.stringify(h.pools)).toBe(before);
  });

  it('restores upgrade-merged connections to their own accounts and keeps merges the user chose', async () => {
    await migrateLegacyCodexAccounts(
      ['openai-a', 'openai-b', 'openai-c', 'openai-d'].map((providerId) => ({ providerId })),
      { preserveDefault: true, legacyDefault: false },
    );
    const ids = Object.fromEntries(['a', 'b', 'c', 'd'].map((key) => [key, readLegacyCodexAccountId(`openai-${key}`)!]));
    h.pools.openai!.accounts = h.pools.openai!.accounts
      .filter((account) => account.id !== ids.c)
      .map((account) => (account.id === ids.b ? { ...account, paused: true } : account));
    h.placement = { [`openai:${ids.d}`]: 'openai' };
    const connections = new Set(['openai-a', 'openai-b', 'openai-c', 'openai-d', 'openai-e']);
    const disable = (providerId: string) => { h.access.disabledProviders[providerId] = true; };
    const isDisabled = (providerId: string) => h.access.disabledProviders[providerId] === true;

    h.placementUnreadable = true;
    expect(await restoreAutoMergedLegacyCodexAccounts(connections, { disable, isDisabled })).toBe(false);
    expect(readMergedLegacyCodexAccountId('openai-a')).toBe(ids.a);
    h.placementUnreadable = false;

    expect(await restoreAutoMergedLegacyCodexAccounts(connections, { disable, isDisabled })).toBe(true);
    expect(h.placement).toEqual({
      [`openai:${ids.a}`]: 'openai-a', [`openai:${ids.b}`]: 'openai-b', [`openai:${ids.d}`]: 'openai',
    });
    expect(readMergedLegacyCodexAccountId('openai-a')).toBeUndefined();
    expect(readOpenAiMergedLegacyAccountsIfReadable()).toEqual({ 'openai-d': ids.d });
    expect(h.pools.openai!.accounts.map((account) => [account.id, account.paused])).toEqual([
      ['default', false], [ids.a, false], [ids.b, false], [ids.d, false],
    ]);
    expect(readLegacyCodexAccountId('openai-c')).toBeUndefined();
    expect(h.access.disabledProviders).toEqual({ 'openai-b': true, 'openai-c': true });
    expect(accountDirectory('openai', ids.a)).toBe(path.join(homedir(), 'fake-olume-data', 'codex-accounts', createHash('sha256').update(h.owner).digest('hex'), 'openai-a'));
    const settled = JSON.stringify([h.pools, h.placement]);
    expect(await restoreAutoMergedLegacyCodexAccounts(connections, { disable, isDisabled })).toBe(false);
    expect(JSON.stringify([h.pools, h.placement])).toBe(settled);
    const pause = (accountId: string) => { h.pools.openai!.accounts = h.pools.openai!.accounts
      .map((account) => (account.id === accountId ? { ...account, paused: true } : account)); };
    pause(ids.a);
    expect(await restoreAutoMergedLegacyCodexAccounts(connections, { disable, isDisabled })).toBe(false);
    expect(h.access.disabledProviders['openai-a']).toBeUndefined();
    pause(ids.b);
    expect(await restoreAutoMergedLegacyCodexAccounts(connections, { disable, isDisabled })).toBe(true);
    expect(h.pools.openai!.accounts.map((account) => [account.id, account.paused])).toEqual([
      ['default', false], [ids.a, true], [ids.b, false], [ids.d, false],
    ]);

    await migrateLegacyCodexAccounts([{ providerId: 'openai-e' }], { preserveDefault: true, legacyDefault: false });
    expect(readMergedLegacyCodexAccountId('openai-e')).toBeDefined();
    await restoreAutoMergedLegacyCodexAccounts(connections, { disable, isDisabled });
    expect(readMergedLegacyCodexAccountId('openai-e')).toBeUndefined();
    expect(readMergedLegacyCodexAccountId('openai-d')).toBe(ids.d);
    expect(normalizePlacementFile({ accounts: {
      'openai:default': 'openai-a', 'openai:../escape': 'openai-a', [`openai:${ids.a}`]: 'Not An Id',
      [`anthropic:${ids.a}`]: 'claude-work',
    } })).toEqual({ accounts: { 'openai:default': 'openai-a', [`anthropic:${ids.a}`]: 'claude-work' }, providers: {}, strategies: {} });
  });
});
it.each(['provider', 'siblings'] as const)('checks one placement image per %s batch and observes replacement', mode => {
  const accounts = [{ id: 'default' }, { id: 'other' }];
  h.placement = { 'openai:default': 'target', 'openai:other': 'openai' };
  const select = () => mode === 'provider'
    ? providerAccounts('openai', accounts, 'target') : accountSiblings('openai', accounts, 'default');
  h.placementChecks.mockClear();
  expect(select()).toEqual([accounts[0]]);
  expect(h.placementChecks).toHaveBeenCalledTimes(1);
  h.placement = { 'openai:default': 'target', 'openai:other': 'target' };
  h.generation++;
  expect(select()).toEqual(accounts);
  expect(h.placementChecks).toHaveBeenCalledTimes(2);
});

it.each(['provider', 'siblings'] as const)('preserves API-key ownership in one %s batch snapshot', mode => {
  const accounts = [{ id: 'default' }, { id: 'key-a' }, { id: 'key-b' }];
  h.placement = { 'openai:default': 'target', 'openai:key-a': 'stale' };
  h.apiMembers = { a: { id: 'key-a', connectionId: 'a', providerId: 'target' },
    b: { id: 'key-b', connectionId: 'b', providerId: 'elsewhere' } };
  h.apiChecks.mockClear(); h.placementChecks.mockClear();
  const select = () => mode === 'provider' ? providerAccounts('openai', accounts, 'target')
    : accountSiblings('openai', accounts, 'key-a');
  expect(select()).toEqual(accounts.slice(0, 2));
  expect(h.apiChecks).toHaveBeenCalledTimes(1);
  expect(h.placementChecks).toHaveBeenCalledTimes(1);
  h.apiMembers.b.providerId = 'target';
  expect(select()).toEqual(accounts);
  expect(h.apiChecks).toHaveBeenCalledTimes(2);
});

it('keeps the slot on failed subscription deletion and removes it on retry', async () => {
  const a = await createSubscriptionProvider('anthropic', 'default', 'A', () => 'aaaaaaaa');
  const b = await createSubscriptionProvider('openai', 'default', 'B', () => 'bbbbbbbb');
  h.order = ['xd', b, a, 'hidden'];
  h.placementWriteFails = true;
  await expect(deleteCreatedSubscriptionProvider(a)).rejects.toThrow('placement write unavailable');
  expect(h.order).toEqual(['xd', b, a, 'hidden']);
  expect(h.created[a]).toBeDefined();
  h.placementWriteFails = false;
  await deleteCreatedSubscriptionProvider(a);
  expect(Object.keys(h.created)).toEqual([b]);
  expect(h.order).toEqual(['xd', b, 'hidden']);
});
