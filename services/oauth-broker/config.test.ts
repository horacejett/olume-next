import { afterEach, expect, test, vi } from 'vitest';
import { mkdtempSync, writeFileSync, chmodSync, symlinkSync, linkSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseOAuthConfiguration, readOAuthConfiguration, createConfiguredOAuthBroker } from './config.ts';
import type { CloudPrincipal } from '../cloud-contract.ts';

const identity = { authority: 'https://c.example.test', region: 'cn' as const };
const principal: CloudPrincipal = { ownerId: 'internal-owner', region: 'cn', sessionId: 'session', deviceId: 'desktop', expiresAt: Date.now() + 60000 };
const configuration = () => ({ schemaVersion: 1, enabled: true, ...identity, providers: { jira: {
  clientId: 'SYNTHETIC_CLIENT', clientSecret: 'SYNTHETIC_APP_SECRET', redirectUris: ['http://127.0.0.1:4111/callback'],
  allowedMembershipIds: ['member-a'],
} } });
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function file(bytes = JSON.stringify(configuration())) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'olume-oauth-config-')); directories.push(dir);
  const target = path.join(dir, 'oauth.json'); writeFileSync(target, bytes, { mode: 0o600 }); return target;
}

test('未配置或明确禁用时没有服务商；无秘密的关闭配置也严格拒绝未知字段', () => {
  expect(readOAuthConfiguration(undefined, identity)).toBeUndefined();
  expect(parseOAuthConfiguration({ schemaVersion: 1, enabled: false }, identity)).toBeUndefined();
  expect(createConfiguredOAuthBroker(undefined, () => { throw new Error('不应调用'); })).toEqual({});
  expect(() => parseOAuthConfiguration({ schemaVersion: 1, enabled: false, clientSecret: 'SYNTHETIC' }, identity)).toThrow('OAUTH_CONFIG_INVALID');
});

test('区域与规范化服务身份必须匹配；无白名单、不受控端点和回调不能启用', () => {
  expect(parseOAuthConfiguration({ ...configuration(), authority: 'https://C.example.test:443/' }, identity)).toBeDefined();
  for (const input of [
    { ...configuration(), region: 'global' }, { ...configuration(), authority: 'https://other.test' },
    { ...configuration(), providers: {} },
    ...[
      { allowedMembershipIds: [] }, { allowedMembershipIds: ['*'] }, { allowedMembershipIds: ['a', 'a'] },
      { redirectUris: ['http://public.example/callback'] }, { redirectUris: ['https://example.test/cb?q=secret'] },
      { tokenUrl: 'https://untrusted.example' }, { clientSecret: '' },
    ].map(change => ({ ...configuration(), providers: { jira: { ...configuration().providers.jira, ...change } } })),
  ]) expect(() => parseOAuthConfiguration(input, identity)).toThrow('OAUTH_CONFIG_INVALID');
});

test('每次准入读取当前个人membership，内部sub/组织/跨区不能代替；配置构造后不漂移', async () => {
  const config = parseOAuthConfiguration(configuration(), identity)!;
  const membership = vi.fn(() => ({ id: 'member-a', kind: 'personal' }));
  const broker = createConfiguredOAuthBroker(config, membership);
  config.providers.jira!.allowedMembershipIds.push('internal-owner');
  expect(await broker.authorize!(principal, 'jira')).toBe(true);
  membership.mockReturnValue({ id: 'internal-owner', kind: 'personal' });
  expect(await broker.authorize!(principal, 'jira')).toBe(false);
  membership.mockReturnValue({ id: 'member-a', kind: 'org' });
  expect(await broker.authorize!(principal, 'jira')).toBe(false);
  expect(await broker.authorize!({ ...principal, region: 'global' }, 'jira')).toBe(false);
  expect(await broker.authorize!(principal, 'feishu')).toBe(false);
  membership.mockImplementation(() => { throw new Error('会话已撤销'); });
  await expect(broker.authorize!(principal, 'jira')).rejects.toThrow('会话已撤销');
});

test('只读0600或0640普通单链接文件，拒绝超限、路径别名、目录及宽权限且不回显秘密', () => {
  const target = file();
  expect(readOAuthConfiguration(target, identity)?.providers.jira?.clientId).toBe('SYNTHETIC_CLIENT');
  chmodSync(target, 0o640); expect(readOAuthConfiguration(target, identity)).toBeDefined();
  chmodSync(target, 0o644); expect(() => readOAuthConfiguration(target, identity)).toThrow('OAUTH_CONFIG_UNREADABLE');
  chmodSync(target, 0o600);
  const alias = target + '.symlink'; symlinkSync(target, alias);
  expect(() => readOAuthConfiguration(alias, identity)).toThrow('OAUTH_CONFIG_UNREADABLE');
  const hard = target + '.hard'; linkSync(target, hard);
  expect(() => readOAuthConfiguration(target, identity)).toThrow('OAUTH_CONFIG_UNREADABLE');
  for (const filename of ['', 'relative.json', path.dirname(target), file('SYNTHETIC_SECRET_BAD_JSON'), file('x'.repeat(65537))]) {
    expect(() => readOAuthConfiguration(filename, identity)).toThrow(/^OAUTH_CONFIG_UNREADABLE$/);
  }
});
