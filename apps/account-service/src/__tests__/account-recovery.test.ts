import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { createAccountSecurity } from '../account-security.ts';
import type { GatewayAdapter, PasswordCredential, ServiceState } from '../contracts.ts';
import { createPasswordCredential } from '../passwords.ts';
import { createAccountService } from '../service.ts';
import { createSessions, digest, secret } from '../sessions.ts';
import { createStateStore, emptyState } from '../store.ts';

const login = 'synthetic.local';
const oldPassword = 'SYNTHETIC old password 2026';
const newPassword = 'SYNTHETIC new password 2026';
const issuer = 'https://account.synthetic.invalid';
const verifier = 'v'.repeat(64);
let credential: PasswordCredential;
beforeAll(async () => { credential = await createPasswordCredential(login, oldPassword, Date.now()); });

async function fixture({ enabled = true, mixed = false, persist }: {
  enabled?: boolean;
  mixed?: boolean;
  persist?: (state: ServiceState) => void;
} = {}) {
  const accountId = randomUUID();
  const initial = emptyState();
  initial.deployments.test = { id: 'test', url: 'https://gateway.synthetic.invalid' };
  initial.accounts[accountId] = {
    status: 'active', statusChangedAt: Date.now(), region: 'cn',
    passwordCredential: credential,
    loginIdentities: mixed ? [{ deploymentId: 'test', gatewayUserId: 1 }] : [],
    membership: { id: randomUUID(), passportId: randomUUID(), kind: 'personal', role: 'owner',
      displayName: '合成恢复测试', email: null, orgId: null, orgName: null },
  };
  const store = createStateStore(initial, persist);
  const options = { store, issuer, region: 'cn' as const, signingKey: Buffer.alloc(32, 2) };
  const sessions = createSessions(options);
  const security = createAccountSecurity(options);
  const failGateway = async (): Promise<never> => { throw new Error('合成恢复不得访问网关'); };
  const gateway: GatewayAdapter = { login: failGateway, infer: failGateway, usage: failGateway, models: failGateway };
  const handle = createAccountService({ ...options, gateway, publicUrl: issuer, accountRecoveryEnabled: enabled });
  const token = await sessions.issue(accountId, 'existing-device');
  const call = (path: string, init?: RequestInit) => handle(new Request(issuer + path, init));
  const profile = () => call('/api/me', { headers: { Authorization: 'Bearer ' + token.accessToken } });
  const manage = (method: 'PUT' | 'DELETE' = 'PUT', password = oldPassword) => call('/api/olume/account/recovery-code', {
    method, headers: { Authorization: 'Bearer ' + token.accessToken, 'Content-Type': 'application/json' },
    body: JSON.stringify({ currentPassword: password }),
  });
  async function authorize() {
    const query = new URLSearchParams({
      device_id: 'recovery-device', client_type: 'desktop', client_state: 'synthetic-state',
      redirect_uri: 'http://127.0.0.1:49152/auth/callback',
      code_challenge_method: 'S256', code_challenge: digest(verifier),
    });
    const response = await call('/api/auth/account/authorize?' + query);
    const html = await response.text();
    const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1]!;
    const submit = (fields: Record<string, string>, origin = issuer) => call('/api/auth/account/submit', {
      method: 'POST', headers: { Origin: origin, Cookie: response.headers.get('set-cookie')!.split(';')[0]!,
        'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ authorization: field('authorization'), csrf: field('csrf'), username: login, ...fields }),
    });
    const recover = (recoveryCode: string, username = login) => submit({
      method: 'recover', recoveryCode, username, newPassword, confirmPassword: newPassword,
    });
    return { html, submit, recover };
  }
  const exchange = (code: string) => call('/api/auth/token', {
    method: 'POST', body: JSON.stringify({
      grantType: 'authorization_code', code, codeVerifier: verifier, deviceId: 'recovery-device',
    }),
  });
  return { accountId, store, token, security, sessions, profile, manage, authorize, exchange };
}

it('预先轮换恢复码，重置后旧密码、会话和PKCE授权码失效，新密码仍走普通PKCE', async () => {
  const f = await fixture();
  expect(await (await f.profile()).json()).toMatchObject({ olumeAccountRecovery: true });
  expect((await f.manage('PUT', 'incorrect')).status).toBe(400);
  const first = await f.manage();
  expect(first.headers.get('cache-control')).toBe('no-store');
  const code1: string = (await first.json()).recoveryCode;
  const code2: string = (await (await f.manage()).json()).recoveryCode;
  expect(code1).not.toBe(code2);
  expect(JSON.stringify(f.store.read())).not.toContain(code2);

  const pending = await f.authorize();
  const signed = await pending.submit({ method: 'password', password: oldPassword });
  expect(signed.status).toBe(303);
  const staleCode = new URL(signed.headers.get('location')!).searchParams.get('code')!;
  const reset = await f.authorize();
  expect(reset.html).toContain('使用恢复码重置密码');
  expect(await (await reset.recover(code1)).text()).not.toContain(code1);
  const invalid = await reset.recover(code2, 'no-such-account');
  expect(invalid.status).toBe(401);
  expect(invalid.headers.get('x-auth-error')).toBe('INVALID_RECOVERY_PROOF');
  const success = await reset.recover(code2, login.toUpperCase());
  expect(success.status).toBe(200);
  expect(success.headers.get('location')).toBeNull();
  const body = await success.text();
  expect(body).toContain('请使用新密码登录');
  expect(body).not.toContain(code2);
  expect(body).not.toContain(newPassword);
  expect(f.store.read().accounts[f.accountId]!.recoveryCodeHash).toBeUndefined();
  await expect(f.sessions.authenticate(f.token.accessToken)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  await expect(f.sessions.refresh(f.token.refreshToken, 'existing-device')).rejects.toMatchObject({ code: 'INVALID_REFRESH_TOKEN' });
  expect((await f.exchange(staleCode)).status).toBe(401);
  expect((await reset.recover(code2)).status).toBe(401);
  expect((await reset.submit({ method: 'password', password: oldPassword })).status).toBe(401);
  const newGrant = await reset.submit({ method: 'password', password: newPassword });
  expect(newGrant.status).toBe(303);
  expect((await f.exchange(new URL(newGrant.headers.get('location')!).searchParams.get('code')!)).status).toBe(200);
});

it('关闭时隐藏并拒绝恢复，已有通道登录锚点的个人账户也不能发码', async () => {
  const closed = await fixture({ enabled: false });
  expect(await (await closed.profile()).json()).not.toHaveProperty('olumeAccountRecovery');
  expect((await closed.manage()).status).toBe(404);
  const page = await closed.authorize();
  expect(page.html).not.toContain('使用恢复码重置密码');
  expect((await page.recover(secret())).status).toBe(404);
  const mixed = await fixture({ mixed: true });
  expect(await (await mixed.profile()).json()).not.toHaveProperty('olumeAccountRecovery');
  expect((await mixed.manage()).status).toBe(403);
});

it('撤销要求当前密码，伪造来源和CSRF拒绝，取消与落盘失败保留原凭据', async () => {
  let fail = false;
  const f = await fixture({ persist: () => { if (fail) throw new Error('SYNTHETIC failure'); } });
  const code: string = (await (await f.manage()).json()).recoveryCode;
  const page = await f.authorize();
  const recovery = { method: 'recover', recoveryCode: code, newPassword, confirmPassword: newPassword };
  expect((await page.submit(recovery, 'https://cross-origin.synthetic.invalid')).status).toBe(403);
  expect((await page.submit({ ...recovery, csrf: 'incorrect' })).status).toBe(403);
  const before = f.store.read();
  const controller = new AbortController();
  const pending = f.security.recoverPassword(login, code, newPassword, Date.now() + 30_000, controller.signal);
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'AUTHORIZATION_EXPIRED' });
  fail = true;
  expect((await page.recover(code)).status).toBe(503);
  expect(f.store.read()).toEqual(before);
  fail = false;
  expect((await f.manage('DELETE', 'incorrect')).status).toBe(400);
  expect((await f.manage('DELETE')).status).toBe(200);
  expect((await page.recover(code)).status).toBe(401);
  expect((await page.submit({ method: 'password', password: oldPassword })).status).toBe(303);
});

it('同一恢复码并发只提交一次，正常重启保留未使用码', async () => {
  const f = await fixture();
  const code: string = (await (await f.manage()).json()).recoveryCode;
  const restarted = createStateStore(f.store.read());
  const security = createAccountSecurity({
    store: restarted, region: 'cn', issuer, signingKey: Buffer.alloc(32, 2),
  });
  const expiry = Date.now() + 30_000;
  const attempts = await Promise.allSettled([
    security.recoverPassword(login, code, newPassword, expiry),
    security.recoverPassword(login, code, 'SYNTHETIC competing password', expiry),
  ]);
  expect(attempts.filter(attempt => attempt.status === 'fulfilled')).toHaveLength(1);
  expect(restarted.read().accounts[f.accountId]!.recoveryCodeHash).toBeUndefined();
  expect(restarted.read().sessions).toEqual({});
});
