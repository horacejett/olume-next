/** 受控配置只提供服务端 app 和个人账户准入，不把登录等同于插件安装证明。 */
import { constants, openSync, closeSync, fstatSync, readSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { serviceUrl } from '../../apps/account-service/src/config.ts';
import type { CloudPrincipal } from '../cloud-contract.ts';
import type { OAuthBrokerOptions } from './index.ts';
import { createOAuthBrokerProviders, type OAuthTransportOptions } from './transport.ts';

const profile = z.object({
  clientId: z.string().min(1).max(512),
  clientSecret: z.string().min(1).max(16384),
  redirectUris: z.array(z.string().max(2048)).min(1).max(16),
  allowedMembershipIds: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/))
    .min(1).max(1000).refine(ids => new Set(ids).size === ids.length),
}).strict();
const schema = z.discriminatedUnion('enabled', [
  z.object({ schemaVersion: z.literal(1), enabled: z.literal(false) }).strict(),
  z.object({
    schemaVersion: z.literal(1), enabled: z.literal(true),
    authority: z.string(), region: z.enum(['cn', 'global']),
    providers: z.object({
      feishu: profile.extend({ tokenVersion: z.enum(['v2', 'v3']) }).optional(),
      jira: profile.optional(),
    }).strict().refine(providers => Boolean(providers.feishu || providers.jira)),
  }).strict(),
]);
export interface OAuthConfigurationIdentity {
  authority: string;
  region: CloudPrincipal['region'];
}
export interface OAuthConfiguration extends Extract<z.infer<typeof schema>, { enabled: true }> {}

/** 校验也用于已认证解密后的备份；只抛静态错误，不带 secret 或 Zod 输入。 */
export function parseOAuthConfiguration(value: unknown, identity: OAuthConfigurationIdentity): OAuthConfiguration | undefined {
  try {
    const config = schema.parse(value);
    if (!config.enabled) return undefined;
    if (serviceUrl(config.authority, 'authority') !== serviceUrl(identity.authority, 'authority') ||
      config.region !== identity.region) throw new Error();
    createOAuthBrokerProviders(config.providers); // 复用成熟 profile/redirect 验证；构造不发请求。
    return config;
  } catch { throw new Error('OAUTH_CONFIG_INVALID'); }
}

/** 只读非链接、单链接、0600/0640 的有界文件，错误不输出绝对路径。 */
export function readOAuthConfiguration(filename: string | undefined, identity: OAuthConfigurationIdentity): OAuthConfiguration | undefined {
  if (filename === undefined) return undefined;
  let input: unknown;
  let fd: number | undefined;
  try {
    if (!path.isAbsolute(filename)) throw new Error();
    fd = openSync(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.size > 65536 || (before.mode & 0o137) !== 0) throw new Error();
    const buffer = Buffer.alloc(65537);
    const size = readSync(fd, buffer, 0, buffer.length, 0);
    const bytes = buffer.subarray(0, size);
    const after = fstatSync(fd);
    if (bytes.length !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error();
    input = JSON.parse(bytes.toString('utf8'));
  } catch { throw new Error('OAUTH_CONFIG_UNREADABLE'); }
  finally { if (fd !== undefined) closeSync(fd); }
  return parseOAuthConfiguration(input, identity);
}

export function createConfiguredOAuthBroker(
  config: OAuthConfiguration | undefined,
  readMembership: (principal: CloudPrincipal) => { id: string; kind: string } | Promise<{ id: string; kind: string }>,
  transport?: OAuthTransportOptions,
): Omit<OAuthBrokerOptions, 'authenticate'> {
  if (!config) return {};
  const providers = createOAuthBrokerProviders(config.providers, transport);
  const allowed = {
    feishu: new Set(config.providers.feishu?.allowedMembershipIds),
    jira: new Set(config.providers.jira?.allowedMembershipIds),
  };
  const region = config.region;
  return {
    providers,
    async authorize(principal, slug) {
      if (principal.region !== region) return false;
      // 每次由账户服务重验当前会话；不缓存首次登录的 member 或内部 sub。
      const membership = await readMembership(principal);
      return membership.kind === 'personal' && allowed[slug].has(membership.id);
    },
  };
}
