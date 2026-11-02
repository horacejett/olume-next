import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import WebSocket from 'ws';
import { afterEach, describe, expect, it } from 'vitest';
import { CindyAuthClient } from '../../../packages/auth-client/src/index.ts';
import { createCloudRuntime } from '../../../services/runtime.ts';
import { runFullBackup } from '../../../scripts/full-backup.mjs';
import { runBootstrapOperation } from '../src/account-bootstrap.ts';
import { runAccountLifecycleOperation } from '../src/account-lifecycle.ts';
import { readConfig } from '../src/config.ts';
import { createNewApiAdapter } from '../src/new-api.ts';
import { runOperation } from '../src/operations.ts';
import { digest } from '../src/sessions.ts';
import { unsealState } from '../src/store.ts';

// 仅在总控源码副本应用integration补丁后运行；所有账户、目录、密码与HTTP/WS均为合成数据。
const oldPassword = 'SYNTHETIC old password 2026';
const newPassword = 'SYNTHETIC changed password 2026';
const bobPassword = 'SYNTHETIC other password 2026';
const cleanup: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'olume-security-http-'));
  cleanup.push(() => rm(root, { force: true, recursive: true }));
  const env = { OLUME_ACCOUNT_PUBLIC_URL: 'http://127.0.0.1:8787', OLUME_ACCOUNT_REGION: 'cn',
    OLUME_ACCOUNT_DATA_DIR: path.join(root, 'data'), OLUME_ACCOUNT_SIGNING_KEY: '11'.repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: '22'.repeat(32), OLUME_GATEWAY_MODE: 'disabled' };
  const configFile = path.join(root, 'synthetic.env');
  await writeFile(configFile, Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n'), { mode: 0o600 });
  await runBootstrapOperation(['bootstrap-account', configFile], Readable.from([JSON.stringify({ login: 'alice.local', password: oldPassword, displayName: '合成Alice' })]));
  await runAccountLifecycleOperation(['account-create', configFile], Readable.from([JSON.stringify({ login: 'bob.local', password: bobPassword, displayName: '合成Bob' })]));
  const config = readConfig(env);
  async function start(runtimeConfig = config) {
    const runtime = await createCloudRuntime({ config: runtimeConfig, gateway: createNewApiAdapter({ region: 'cn', tokenNamespace: runtimeConfig.tokenNamespace }), drainTimeoutMs: 100 });
    cleanup.push(() => runtime.close());
    runtime.server.listen(0, '127.0.0.1');
    await once(runtime.server, 'listening');
    const address = runtime.server.address();
    if (!address || typeof address === 'string') throw new Error('回环端口不存在');
    const base = `http://127.0.0.1:${address.port}`;
    const http = (route: string, init?: RequestInit) => fetch(base + route, { ...init, signal: AbortSignal.timeout(5000) });
    const client = (deviceId: string) => new CindyAuthClient({ baseUrl: runtimeConfig.publicUrl, region: 'cn', clientType: 'desktop', deviceId,
      fetch(target, init) { const url = new URL(target); return http(url.pathname + url.search, init); },
    });
    async function authorize(login: string, password: string, deviceId = 'desktop') {
      const auth = client(deviceId), verifier = 'synthetic-code-verifier-'.repeat(3);
      const target = new URL(auth.buildAuthorizeUrl({ kind: 'account', providerOrConnectionId: 'olume',
        redirectUri: 'http://127.0.0.1:49152/auth/callback', codeChallenge: digest(verifier), state: 'synthetic' }));
      const page = await http(target.pathname + target.search);
      const html = await page.text();
      const field = (name: string) => new RegExp(`name="${name}" value="([^"]+)"`).exec(html)![1];
      const response = await http('/api/auth/account/submit', { method: 'POST', redirect: 'manual',
        headers: { Origin: runtimeConfig.publicUrl, Cookie: page.headers.get('set-cookie')!.split(';')[0]!, 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ method: 'password', authorization: field('authorization'), csrf: field('csrf'), username: login, password }) });
      await response.body?.cancel();
      const location = response.headers.get('location');
      return { response, client: auth, exchange: () => auth.exchangeAuthorizationCode(new URL(location!).searchParams.get('code')!, verifier) };
    }
    async function login(name: string, password: string, deviceId = 'desktop') {
      const attempt = await authorize(name, password, deviceId);
      expect(attempt.response.status).toBe(303);
      const tokens = await attempt.exchange();
      if (tokens.status !== 'ok') throw new Error('合成身份未完成登录');
      return { client: attempt.client, tokens };
    }
    const post = (route: string, token: string, input: unknown, headers: Record<string, string> = {}) => http(route, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(input),
    });
    return { runtime, base, http, authorize, login, post, client };
  }
  const readState = async () => unsealState(await readFile(path.join(config.dataDirectory, 'state.enc')), config.storageKey);
  return { root, env, config, configFile, start, readState, app: await start() };
}

describe('密码候选经原宿主、PKCE、真实HTTP/WS和加密文件验收', () => {
  it.each(['password', 'sessions'] as const)('原地restore拒绝回放%s操作前的凭据，失败不改当前密文或创建回滚文件', async operation => {
    const f = await fixture();
    const alice = await f.app.login('alice.local', oldPassword);
    const snapshot = path.join(f.root, 'previous.enc');
    await f.app.runtime.close();
    expect(runOperation(['backup', snapshot], f.env)).toMatchObject({ status: 'ok' });
    const running = await f.start();
    const route = operation === 'password' ? '/api/olume/account/password' : '/api/olume/account/sessions/revoke';
    const response = await running.post(route, alice.tokens.accessToken,
      operation === 'password' ? { currentPassword: oldPassword, newPassword } : { currentPassword: oldPassword });
    expect(response.status).toBe(200);
    await response.body?.cancel();
    await running.runtime.close();
    const file = path.join(f.config.dataDirectory, 'state.enc');
    const current = await readFile(file);
    const entries = await readdir(f.config.dataDirectory);
    expect(() => runOperation(['restore', snapshot], f.env)).toThrow('RESTORE_WOULD_WEAKEN_ACCOUNT_SECURITY');
    expect(await readFile(file)).toEqual(current);
    expect(await readdir(f.config.dataDirectory)).toEqual(entries);
    const restarted = await f.start();
    await expect(restarted.client('desktop').refresh(alice.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    await restarted.login('alice.local', operation === 'password' ? newPassword : oldPassword);
  });

  it('原地restore拒绝回退已停用再启用身份的授权代次', async () => {
    const f = await fixture();
    await f.app.runtime.close();
    const before = await f.readState();
    if (before.version !== 5) throw new Error('合成状态必须是V5');
    const accountId = Object.keys(before.accounts).find(id => before.accounts[id]!.passwordCredential?.login === 'alice.local')!;
    const snapshot = path.join(f.root, 'before-disable.enc');
    runOperation(['backup', snapshot], f.env);
    for (const operation of ['account-disable', 'account-enable'])
      await runAccountLifecycleOperation([operation, f.configFile], Readable.from([JSON.stringify({ accountId })]));
    const current = await f.readState();
    if (current.version !== 5) throw new Error('合成状态必须是V5');
    expect(current.accounts[accountId]!.statusChangedAt).toBeGreaterThan(before.accounts[accountId]!.statusChangedAt);
    expect(() => runOperation(['restore', snapshot], f.env)).toThrow('RESTORE_WOULD_WEAKEN_ACCOUNT_STATUS');
    expect(await f.readState()).toEqual(current);
  });

  it('原地restore允许相同密码和代次的快照，同时清空快照会话', async () => {
    const f = await fixture();
    const alice = await f.app.login('alice.local', oldPassword);
    await f.app.runtime.close();
    const snapshot = path.join(f.root, 'same-security.enc');
    runOperation(['backup', snapshot], f.env);
    const before = await f.readState();
    expect(runOperation(['restore', snapshot], f.env)).toMatchObject({ status: 'ok', sessionsRevoked: true, rollbackCreated: true });
    const restored = await f.readState();
    expect(restored.accounts).toEqual(before.accounts);
    expect(restored.sessions).toEqual({});
    const restarted = await f.start();
    await expect(restarted.client('desktop').refresh(alice.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    await restarted.login('alice.local', oldPassword);
  });

  it.each(['password', 'sessions'] as const)('同版完整冷恢复只知道%s快照时点；当前目录不覆盖，空目录须核对后续变更', async operation => {
    const f = await fixture();
    const alice = await f.app.login('alice.local', oldPassword);
    await f.app.runtime.close();
    const release = path.join(f.root, 'release');
    await promisify(execFile)(process.execPath, ['scripts/build-release.mjs', release], {
      cwd: fileURLToPath(new URL('../../../', import.meta.url)), timeout: 30_000,
    });
    const backupKey = path.join(f.root, 'backup.key');
    await writeFile(backupKey, '33'.repeat(32) + '\n', { mode: 0o600 });
    const createBackup = (output: string) => runFullBackup(['create', '--release', release, '--config', f.configFile,
      '--key-file', backupKey, '--output', output]);
    const restoreBackup = (backup: string, target: string) => runFullBackup(['restore', '--release', release,
      '--backup', backup, '--key-file', backupKey, '--target', target]);
    const previousBackup = path.join(f.root, 'previous-backup');
    const previous = await f.readState();
    await createBackup(previousBackup);
    const running = await f.start();
    const passwordChanged = operation === 'password';
    const response = await running.post(passwordChanged ? '/api/olume/account/password' : '/api/olume/account/sessions/revoke',
      alice.tokens.accessToken, passwordChanged ? { currentPassword: oldPassword, newPassword } : { currentPassword: oldPassword });
    expect(response.status).toBe(200);
    await response.body?.cancel();
    const fresh = await running.login('alice.local', passwordChanged ? newPassword : oldPassword, 'after-change');
    await running.runtime.close();
    const current = await f.readState();
    expect(current.accounts).not.toEqual(previous.accounts);
    const currentBytes = await readFile(path.join(f.config.dataDirectory, 'state.enc'));
    const currentBackup = path.join(f.root, 'current-backup');
    await createBackup(currentBackup);
    await expect(restoreBackup(previousBackup, f.config.dataDirectory)).rejects.toThrow('TARGET_EXISTS');
    for (const [index, snapshot] of [{ backup: previousBackup, state: previous, password: oldPassword },
      { backup: currentBackup, state: current, password: passwordChanged ? newPassword : oldPassword }].entries()) {
      const target = path.join(f.root, `restored-${index}`);
      expect(await restoreBackup(snapshot.backup, target)).toMatchObject({ status: 'ok', sessionsRevoked: true });
      const restoredConfig = readConfig(parseEnv(await readFile(path.join(target, 'config/account.env'), 'utf8')));
      const restored = unsealState(await readFile(path.join(restoredConfig.dataDirectory, 'state.enc')), restoredConfig.storageKey);
      expect(restored.accounts).toEqual(snapshot.state.accounts);
      expect(restored.sessions).toEqual({});
      const recovered = await f.start(restoredConfig);
      await expect(recovered.client('desktop').getMe(alice.tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
      await expect(recovered.client('after-change').getMe(fresh.tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
      await expect(recovered.client('desktop').refresh(alice.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
      await expect(recovered.client('after-change').refresh(fresh.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
      const login = await recovered.login('alice.local', snapshot.password);
      expect(login.tokens.membership.id).toBe(alice.tokens.membership.id);
      if (passwordChanged)
        expect((await recovered.authorize('alice.local', index === 0 ? newPassword : oldPassword)).response.status).toBe(401);
      await recovered.login('bob.local', bobPassword, 'bob-restored');
      await recovered.runtime.close();
    }
    expect(await readFile(path.join(f.config.dataDirectory, 'state.enc'))).toEqual(currentBytes);
  }, 60_000);

  it('修改后撤销全部旧令牌/密码code，另一账户继续工作，重启仍只能用新密码', async () => {
    const f = await fixture();
    const desktop = await f.app.login('alice.local', oldPassword);
    const phone = await f.app.login('alice.local', oldPassword, 'phone');
    const bob = await f.app.login('bob.local', bobPassword, 'bob-desktop');
    const pending = await f.app.authorize('alice.local', oldPassword, 'pending-code');
    expect(pending.response.status).toBe(303);
    const before = await f.readState();
    const response = await f.app.post('/api/olume/account/password', desktop.tokens.accessToken, { currentPassword: oldPassword, newPassword });
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'ok', reauthenticationRequired: true });
    for (const identity of [desktop, phone]) {
      await expect(identity.client.getMe(identity.tokens.accessToken)).rejects.toMatchObject({ statusCode: 401 });
      await expect(identity.client.refresh(identity.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    }
    await expect(pending.exchange()).rejects.toMatchObject({ statusCode: 401 });
    expect((await bob.client.getMe(bob.tokens.accessToken)).membership.displayName).toBe('合成Bob');
    expect((await f.app.authorize('alice.local', oldPassword, 'old-password')).response.status).toBe(401);
    const fresh = await f.app.login('alice.local', newPassword, 'new-desktop');
    expect(fresh.tokens.membership.id).toBe(desktop.tokens.membership.id);
    const after = await f.readState();
    expect(after.version).toBe(5);
    expect(Object.keys(after.accounts)).toEqual(Object.keys(before.accounts));
    expect(JSON.stringify(after)).not.toContain(newPassword);
    await f.app.runtime.close();
    const restarted = await f.start();
    await expect(restarted.client('desktop').refresh(desktop.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    expect((await restarted.login('alice.local', newPassword)).tokens.membership.id).toBe(desktop.tokens.membership.id);
    expect((await restarted.login('bob.local', bobPassword, 'bob-new')).tokens.membership.id).toBe(bob.tokens.membership.id);
  }, 15_000);

  it('本人全撤销使已连WS按既有复核关闭，同时拒绝旧code，原密码可重新登录', async () => {
    const f = await fixture();
    const alice = await f.app.login('alice.local', oldPassword);
    const pending = await f.app.authorize('alice.local', oldPassword, 'pending-code');
    const ws = new WebSocket(f.app.base.replace('http:', 'ws:') + '/api/device-link/ws', { headers: { Authorization: `Bearer ${alice.tokens.accessToken}` } });
    cleanup.push(async () => ws.terminate());
    await once(ws, 'open');
    const closed = once(ws, 'close');
    const response = await f.app.post('/api/olume/account/sessions/revoke', alice.tokens.accessToken, { currentPassword: oldPassword });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: 'ok', reauthenticationRequired: true });
    const [code] = await closed;
    expect(code).toBe(4401);
    await expect(pending.exchange()).rejects.toMatchObject({ statusCode: 401 });
    await expect(alice.client.refresh(alice.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    await f.app.login('alice.local', oldPassword, 'reconnected');
  }, 10_000);

  it('原客户端logout继续只退出当前会话，不变成全设备撤销', async () => {
    const f = await fixture();
    const desktop = await f.app.login('alice.local', oldPassword);
    const phone = await f.app.login('alice.local', oldPassword, 'phone');
    await desktop.client.logout(desktop.tokens.accessToken);
    await expect(desktop.client.refresh(desktop.tokens.refreshToken)).rejects.toMatchObject({ statusCode: 401 });
    expect((await phone.client.getMe(phone.tokens.accessToken)).membership.id).toBe(phone.tokens.membership.id);
  });

  it('未知字段/跨站/错误密码/超量正文拒绝且不回显秘密；十次后由原限流器拒绝', async () => {
    const f = await fixture();
    const alice = await f.app.login('alice.local', oldPassword);
    const before = await f.readState();
    const wrongOwner = await f.app.post('/api/olume/account/password', alice.tokens.accessToken,
      { currentPassword: oldPassword, newPassword, ownerId: 'another-account' });
    expect(wrongOwner.status).toBe(400);
    expect(await wrongOwner.text()).not.toContain(oldPassword);
    const crossOrigin = await f.app.post('/api/olume/account/password', alice.tokens.accessToken,
      { currentPassword: oldPassword, newPassword }, { Origin: 'https://different.synthetic.invalid' });
    expect(crossOrigin.status).toBe(403);
    await crossOrigin.text();
    const large = await f.app.post('/api/olume/account/password', alice.tokens.accessToken,
      { currentPassword: 'x'.repeat(5000), newPassword });
    expect(large.status).toBe(413);
    await large.text();
    for (let index = 0; index < 8; index++) {
      const denied = await f.app.post('/api/olume/account/password', alice.tokens.accessToken,
        { currentPassword: bobPassword, newPassword });
      expect(denied.status).toBe(400);
      expect(await denied.json()).toMatchObject({ error: { code: 'INVALID_CURRENT_PASSWORD' } });
    }
    const limited = await f.app.post('/api/olume/account/password', alice.tokens.accessToken, { currentPassword: oldPassword, newPassword });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBe('600');
    expect(await limited.text()).not.toContain(oldPassword);
    expect(await f.readState()).toEqual(before);
  }, 10_000);
});
