import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { afterAll, expect, it, vi } from 'vitest';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-pools-'));
const scope = { owner: 'owner-a' };
vi.mock('../../appSessionState.js', () => ({
  ownerScopedUserDataPath: (name: string) => path.join(tmpDir, scope.owner, name),
  getActiveAppSession: () => ({ dataOwnerId: scope.owner }),
  activeOwnerScopeKey: () => scope.owner,
}));
vi.mock('../../userDataPath.js', () => ({ getUserDataDir: () => tmpDir }));
vi.mock('../../maker-host/logger-adapter.js', () => ({ desktopMakerLogger: {
  info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(),
} }));

const store = await import('../store.js');

afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

it('保留历史 ID，新配置使用当前品牌，同名连接不能跨账号沿用', async () => {
  const old = ['cindy', store.accountOwnerPrefix(), randomUUID()].join('-');
  expect(store.isOwnedSubscriptionAccountId(old)).toBe(true);
  expect(store.isOwnedSubscriptionAccountId(old + '/other')).toBe(false);
  const migrate = () => store.migrateLegacyCodexAccounts([{ providerId: 'work' }], {
    preserveDefault: true, legacyDefault: false,
  });
  expect(await migrate()).toBe(true);
  const id = store.readLegacyCodexAccountId('work');
  expect(id).toMatch(/^olume-/);
  expect(await migrate()).toBe(false);
  expect(store.readPool('openai')?.accounts.map(row => row.id)).toEqual(['default', id]);
  scope.owner = 'owner-b';
  expect(store.readPool('openai')).toBeNull();
  expect(store.isOwnedSubscriptionAccountId(old)).toBe(false);
  expect(store.isOwnedSubscriptionAccountId(id)).toBe(false);
  scope.owner = 'owner-a';
  expect(store.readLegacyCodexAccountId('work')).toBe(id);
});
