import { describe, expect, it } from 'vitest';
import { assertRestorePreservesPasswordCredentials } from '../account-security-restore.ts';
import type { LegacyServiceStateV4, PasswordCredential } from '../contracts.ts';
import { emptyState } from '../state-migration.ts';

function fixture() {
  const state = emptyState();
  state.accounts.alice = {
    region: 'cn', status: 'active', statusChangedAt: 200, loginIdentities: [],
    membership: { id: 'synthetic-member', passportId: 'synthetic-passport', kind: 'personal', role: 'owner',
      displayName: '合成用户', email: null, orgId: null, orgName: null },
    passwordCredential: { login: 'alice.local', algorithm: 'scrypt-v1', revision: 'synthetic-current-revision',
      salt: 'synthetic-current-salt', hash: 'synthetic-current-hash', createdAt: 100 },
  };
  return { current: state, restored: structuredClone(state) };
}

describe('已有状态的恢复安全边界', () => {
  it('相同密码和代次可恢复非安全资料，不修改任一输入', () => {
    const { current, restored } = fixture();
    restored.accounts.alice!.membership.displayName = '快照显示名';
    const before = structuredClone({ current, restored });
    expect(() => assertRestorePreservesPasswordCredentials(current, restored)).not.toThrow();
    expect({ current, restored }).toEqual(before);
  });

  it.each(['revision', 'salt', 'hash', 'login', 'createdAt'] as const)('即使revision看似相同，%s差异也不能回放', field => {
    const { current, restored } = fixture();
    restored.accounts.alice!.passwordCredential = { ...restored.accounts.alice!.passwordCredential!,
      [field]: field === 'createdAt' ? 999 : 'synthetic-previous-value' } as PasswordCredential;
    expect(() => assertRestorePreservesPasswordCredentials(current, restored)).toThrow('RESTORE_WOULD_WEAKEN_ACCOUNT_SECURITY');
  });

  it.each(['remove-password', 'add-password', 'remove-account', 'change-region'] as const)('拒绝%s，不用丢失身份来绕过凭据比较', mutation => {
    const { current, restored } = fixture();
    if (mutation === 'remove-password') delete restored.accounts.alice!.passwordCredential;
    if (mutation === 'add-password') delete current.accounts.alice!.passwordCredential;
    if (mutation === 'remove-account') delete restored.accounts.alice;
    if (mutation === 'change-region') restored.accounts.alice!.region = 'global';
    expect(() => assertRestorePreservesPasswordCredentials(current, restored)).toThrow('RESTORE_WOULD_WEAKEN_ACCOUNT_SECURITY');
  });

  it('V4当前凭据同样不能被旧快照替换', () => {
    const { current, restored } = fixture();
    const { status: _status, statusChangedAt: _changed, ...account } = current.accounts.alice!;
    const v4: LegacyServiceStateV4 = { ...current, version: 4, accounts: { alice: account } };
    restored.accounts.alice!.passwordCredential!.revision = 'synthetic-older-revision';
    expect(() => assertRestorePreservesPasswordCredentials(v4, restored)).toThrow('RESTORE_WOULD_WEAKEN_ACCOUNT_SECURITY');
  });

  it('全新目录没有当前安全事实，只能恢复快照，后续变更须人工核对', () => {
    const { restored } = fixture();
    expect(() => assertRestorePreservesPasswordCredentials(undefined, restored)).not.toThrow();
    expect(() => assertRestorePreservesPasswordCredentials(emptyState(), restored)).not.toThrow();
  });
});
