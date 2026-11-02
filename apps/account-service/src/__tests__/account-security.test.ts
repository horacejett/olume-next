import { randomUUID } from 'node:crypto';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAccountSecurity } from '../account-security.ts';
import { createPasswordCredential } from '../passwords.ts';
import { createSessions } from '../sessions.ts';
import { createStateStore, emptyState } from '../store.ts';
import type { PasswordCredential, ServiceState } from '../contracts.ts';
import * as passwords from '../passwords.ts';

const oldPassword = 'SYNTHETIC old password 2026';
const newPassword = 'SYNTHETIC changed password 2026';
const bobPassword = 'SYNTHETIC other password 2026';
let aliceCredential: PasswordCredential;
let bobCredential: PasswordCredential;
beforeAll(async () => {
  [aliceCredential, bobCredential] = await Promise.all([
    createPasswordCredential('alice.local', oldPassword, Date.UTC(2026, 10, 3)),
    createPasswordCredential('bob.local', bobPassword, Date.UTC(2026, 10, 3)),
  ]);
});
afterEach(() => vi.restoreAllMocks());

async function fixture(persist: (state: ServiceState) => void = () => {}) {
  let clock = Date.UTC(2026, 10, 3);
  const initial = emptyState();
  const alice = randomUUID(), bob = randomUUID();
  const deployment = { id: 'synthetic', url: 'https://gateway.synthetic.invalid' };
  initial.deployments.synthetic = deployment;
  for (const [id, credential, number] of [[alice, aliceCredential, 1], [bob, bobCredential, 2]] as const) {
    initial.accounts[id] = { region: 'cn', status: 'active', statusChangedAt: clock, loginIdentities: [],
      passwordCredential: credential,
      membership: { id: randomUUID(), passportId: randomUUID(), kind: 'personal', role: 'owner',
        displayName: credential.login, email: null, orgId: null, orgName: null },
    };
    const bindingId = randomUUID();
    // 仅合成模型绑定，用来证明密码修改既不借它认证，也不修改它。
    initial.bindings[bindingId] = { id: bindingId, accountId: id, deploymentId: 'synthetic',
      gateway: { id: number, username: credential.login, displayName: credential.login,
        cookie: 'SYNTHETIC_COOKIE', apiKey: 'SYNTHETIC_KEY' },
    };
  }
  const store = createStateStore(initial, persist);
  const options = { store, signingKey: Buffer.alloc(32, 11), issuer: 'https://account.synthetic.invalid', region: 'cn' as const,
    deployment, now: () => clock };
  const sessions = createSessions(options);
  const security = createAccountSecurity(options);
  const first = await sessions.issue(alice, 'desktop');
  const second = await sessions.issue(alice, 'phone');
  const other = await sessions.issue(bob, 'desktop');
  const actor = (await sessions.authenticate(first.accessToken)).session;
  await store.transaction(state => {
    const id = randomUUID();
    state.sessions[id] = { ...state.sessions[actor.id]!, id, issuer: 'https://previous.synthetic.invalid' };
  });
  return { alice, bob, store, options, sessions, security, first, second, other,
    advance: (milliseconds: number) => { clock += milliseconds; } };
}

describe('本人独立密码与全会话撤销', () => {
  it('新密码与全部会话撤销原子提交，另一身份、资料和模型绑定不变', async () => {
    let committed: ServiceState | undefined;
    const app = await fixture(state => { committed = structuredClone(state); });
    const before = app.store.read();
    const proof = await app.sessions.passwordLogin('alice.local', oldPassword);
    const rotated = await app.sessions.refresh(app.first.refreshToken, 'desktop');
    expect(await app.security.changePassword(app.first.accessToken, oldPassword, newPassword))
      .toEqual({ status: 'ok', reauthenticationRequired: true });
    const after = app.store.read();
    expect(after.sessions).toEqual(Object.fromEntries(Object.entries(before.sessions).filter(([, session]) => session.accountId === app.bob)));
    expect(after.bindings).toEqual(before.bindings);
    expect(after.deployments).toEqual(before.deployments);
    expect(after.accounts[app.bob]).toEqual(before.accounts[app.bob]);
    expect({ ...after.accounts[app.alice], passwordCredential: undefined }).toEqual({ ...before.accounts[app.alice], passwordCredential: undefined });
    expect(after.accounts[app.alice]!.passwordCredential).toMatchObject({ login: 'alice.local', algorithm: 'scrypt-v1' });
    expect(after.accounts[app.alice]!.passwordCredential!.revision).not.toBe(proof.credentialRevision);
    expect(after.accounts[app.alice]!.passwordCredential!.salt).not.toBe(aliceCredential.salt);
    expect(JSON.stringify(after)).not.toContain(newPassword);
    for (const tokens of [app.first, app.second, rotated]) {
      await expect(app.sessions.authenticate(tokens.accessToken)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    }
    await expect(app.sessions.refresh(rotated.refreshToken, 'desktop')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    await expect(app.sessions.refresh(app.first.refreshToken, 'desktop')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
    for (const session of Object.values(before.sessions).filter(value => value.accountId === app.alice)) {
      expect(() => app.sessions.inference(session.inferenceToken)).toThrow('UNAUTHORIZED');
    }
    await expect(app.sessions.passwordLogin('alice.local', oldPassword)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
    await expect(app.sessions.issue(app.alice, 'pending-code', undefined, proof.credentialRevision)).rejects.toMatchObject({ code: 'INVALID_GRANT' });
    expect((await app.sessions.passwordLogin('alice.local', newPassword)).accountId).toBe(app.alice);
    expect((await app.sessions.authenticate(app.other.accessToken)).session.accountId).toBe(app.bob);
    await expect(app.sessions.refresh(app.other.refreshToken, 'desktop')).resolves.toHaveProperty('accessToken');
    const restored = createSessions({ ...app.options, store: createStateStore(committed!) });
    await expect(restored.authenticate(app.first.accessToken)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await restored.passwordLogin('alice.local', newPassword)).accountId).toBe(app.alice);
  });

  it('本人全撤销保留密码但旋转revision，旧的未兑换密码授权证明失效', async () => {
    const app = await fixture();
    const before = app.store.read();
    const proof = await app.sessions.passwordLogin('alice.local', oldPassword);
    expect(await app.security.revokeAllSessions(app.first.accessToken, oldPassword))
      .toEqual({ status: 'ok', reauthenticationRequired: true });
    const credential = app.store.read().accounts[app.alice]!.passwordCredential!;
    expect({ ...credential, revision: undefined }).toEqual({ ...before.accounts[app.alice]!.passwordCredential, revision: undefined });
    expect(credential.revision).not.toBe(proof.credentialRevision);
    await expect(app.sessions.issue(app.alice, 'pending-code', undefined, proof.credentialRevision)).rejects.toMatchObject({ code: 'INVALID_GRANT' });
    await expect(app.sessions.authenticate(app.second.accessToken)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect((await app.sessions.passwordLogin('alice.local', oldPassword)).accountId).toBe(app.alice);
    expect(app.store.read().accounts[app.bob]).toEqual(before.accounts[app.bob]);
  });

  it('错误当前密码和弱新密码不改变身份或撤销有效会话', async () => {
    const app = await fixture();
    const before = app.store.read();
    await expect(app.security.changePassword(app.first.accessToken, bobPassword, newPassword)).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD', status: 400 });
    await expect(app.security.changePassword(app.other.accessToken, oldPassword, newPassword)).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD', status: 400 });
    await expect(app.security.changePassword(app.first.accessToken, oldPassword, 'short')).rejects.toMatchObject({ code: 'INVALID_PASSWORD' });
    await expect(app.security.revokeAllSessions(app.first.accessToken, bobPassword)).rejects.toMatchObject({ code: 'INVALID_CURRENT_PASSWORD' });
    expect(app.store.read()).toEqual(before);
    expect((await app.sessions.authenticate(app.first.accessToken)).session.accountId).toBe(app.alice);
  });

  it('仅 bearer 或模型绑定不能为没有独立密码的身份设置新密码', async () => {
    const app = await fixture();
    await app.store.transaction(state => { delete state.accounts[app.alice]!.passwordCredential; });
    const before = app.store.read();
    await expect(app.security.changePassword(app.first.accessToken, 'SYNTHETIC_KEY', newPassword)).rejects.toMatchObject({ code: 'PASSWORD_NOT_ENROLLED', status: 409 });
    expect(app.store.read()).toEqual(before);
  });

  it('伪造、已退出及跨区域 bearer 拒绝，不信任请求提供的身份', async () => {
    const app = await fixture();
    const otherRealm = createAccountSecurity({ ...app.options, region: 'global' });
    await expect(otherRealm.changePassword(app.first.accessToken, oldPassword, newPassword)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(app.security.changePassword('invalid-token', oldPassword, newPassword)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const current = await app.sessions.authenticate(app.first.accessToken);
    await app.sessions.revoke(current.session.id);
    const before = app.store.read();
    await expect(app.security.revokeAllSessions(app.first.accessToken, oldPassword)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(app.store.read()).toEqual(before);
  });

  it('写盘失败不出现新密码或半撤销，原凭据可以安全重试', async () => {
    let fail = false;
    const app = await fixture(() => { if (fail) throw new Error('合成落盘失败'); });
    const before = app.store.read();
    fail = true;
    await expect(app.security.changePassword(app.first.accessToken, oldPassword, newPassword)).rejects.toThrow('合成落盘失败');
    expect(app.store.read()).toEqual(before);
    fail = false;
    await expect(app.security.changePassword(app.first.accessToken, oldPassword, newPassword)).resolves.toHaveProperty('status', 'ok');
  });

  it('请求期间取消、同设备退出或账号停用不能越过提交前检查', async () => {
    for (const action of ['cancel', 'logout', 'disable', 'expire'] as const) {
      const app = await fixture();
      const controller = new AbortController();
      const pending = app.security.changePassword(app.first.accessToken, oldPassword, newPassword, controller.signal);
      const rejection = expect(pending).rejects.toMatchObject({ code: action === 'cancel' ? 'USER_CANCELLED' : 'UNAUTHORIZED' });
      if (action === 'cancel') controller.abort();
      if (action === 'expire') app.advance(3600_001);
      if (action === 'logout') await app.sessions.revoke((await app.sessions.authenticate(app.first.accessToken)).session.id);
      if (action === 'disable') await app.store.transaction(state => { state.accounts[app.alice]!.status = 'disabled'; });
      await rejection;
      expect(app.store.read().accounts[app.alice]!.passwordCredential).toEqual(aliceCredential);
    }
  });

  it('并发修改只有一个提交，后完成的哈希不能覆盖已生效密码', async () => {
    const app = await fixture();
    const alternate = 'SYNTHETIC alternative password 2026';
    const results = await Promise.allSettled([
      app.security.changePassword(app.first.accessToken, oldPassword, newPassword),
      app.security.changePassword(app.second.accessToken, oldPassword, alternate),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    const winner = results[0]!.status === 'fulfilled' ? newPassword : alternate;
    const loser = winner === newPassword ? alternate : newPassword;
    expect((await app.sessions.passwordLogin('alice.local', winner)).accountId).toBe(app.alice);
    await expect(app.sessions.passwordLogin('alice.local', loser)).rejects.toMatchObject({ code: 'INVALID_CREDENTIALS' });
  });

  it('密码证明之后 revision 改变时，事务拒绝旧证明而不撤销仍有效的会话', async () => {
    const app = await fixture();
    const original = passwords.verifyPassword;
    let verified!: () => void, release!: () => void;
    const entered = new Promise<void>(resolve => { verified = resolve; });
    const paused = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(passwords, 'verifyPassword').mockImplementation(async (password, credential) => {
      const result = await original(password, credential);
      verified();
      await paused;
      return result;
    });
    const pending = app.security.changePassword(app.first.accessToken, oldPassword, newPassword);
    const rejected = expect(pending).rejects.toMatchObject({ code: 'PASSWORD_CREDENTIAL_CHANGED', status: 409 });
    await entered;
    await app.store.transaction(state => { state.accounts[app.alice]!.passwordCredential!.revision = randomUUID(); });
    const before = app.store.read();
    release();
    await rejected;
    expect(app.store.read()).toEqual(before);
    expect((await app.sessions.authenticate(app.first.accessToken)).session.accountId).toBe(app.alice);
  });
});
