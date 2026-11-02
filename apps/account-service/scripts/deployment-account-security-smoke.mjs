import assert from 'node:assert/strict';

const username = 'synthetic.security';
export const securityInitialPassword = 'SYNTHETIC initial security password';
const changedPassword = 'SYNTHETIC changed security password';

/** 独立合成账户在真实发布进程改密/退出，不改变其他演练账户。 */
export async function prepareAccountSecurityRecovery({ request, login, secrets }) {
  secrets.push(securityInitialPassword, changedPassword);
  const first = await login('password', securityInitialPassword, 'security-first', { username });
  const other = await login('password', securityInitialPassword, 'security-other', { username });
  const changed = await request('/api/olume/account/password', first.accessToken, {
    currentPassword: securityInitialPassword, newPassword: changedPassword,
  });
  assert.equal(changed.status, 200);
  assert.deepEqual(await changed.json(), { status: 'ok', reauthenticationRequired: true });
  for (const [pair, deviceId] of [[first, 'security-first'], [other, 'security-other']]) {
    assert.equal((await request('/api/me', pair.accessToken)).status, 401);
    assert.equal((await request('/api/auth/refresh', undefined, { refreshToken: pair.refreshToken, deviceId })).status, 401);
  }
  await login('password', securityInitialPassword, 'security-old-rejected', { username, expectedStatus: 401 });
  const fresh = await login('password', changedPassword, 'security-new', { username });
  assert.equal(fresh.membership.id, first.membership.id);
  const revoked = await request('/api/olume/account/sessions/revoke', fresh.accessToken, { currentPassword: changedPassword });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { status: 'ok', reauthenticationRequired: true });
  assert.equal((await request('/api/me', fresh.accessToken)).status, 401);
  const restoredPassword = await login('password', changedPassword, 'security-before-backup', { username });
  return { accessToken: restoredPassword.accessToken, accountId: first.membership.id };
}

/** 同版全冷恢复保留新凭据与身份，旧会话和旧密码均不复活。 */
export async function verifyAccountSecurityRecovery({ saved, request, login }) {
  assert.equal((await request('/api/me', saved.accessToken)).status, 401);
  await login('password', securityInitialPassword, 'security-restored-old', { username, expectedStatus: 401 });
  const pair = await login('password', changedPassword, 'security-restored-new', { username });
  assert.equal(pair.membership.id, saved.accountId);
  assert.equal((await request('/api/auth/logout', pair.accessToken, {})).status, 200);
}
