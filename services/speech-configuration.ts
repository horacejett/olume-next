/** 托管语音使用显式私有配置和个人试用名单；内存限流不能冒充持久计费。 */
import { constants, openSync, closeSync, fstatSync, readSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { serviceUrl } from '../apps/account-service/src/config.ts';
import type { CloudPrincipal } from './cloud-contract.ts';
import { validateSpeechConfig, type SpeechConfig } from './speech-cloud/config.ts';

const route = z.object({
  url: z.string().min(1).max(2048),
  headers: z.record(z.string().max(128), z.string().min(1).max(16384)),
}).strict();
const integer = z.number().int().positive();
const schema = z.discriminatedUnion('enabled', [
  z.object({ schemaVersion: z.literal(1), enabled: z.literal(false) }).strict(),
  z.object({
    schemaVersion: z.literal(1), enabled: z.literal(true),
    publicBaseUrl: z.string(), region: z.enum(['cn', 'global']),
    // 无持久额度账本时，只能明确接入受控试用，不能给全部账户自动开通。
    usagePolicy: z.literal('limited-pilot'),
    allowedMembershipIds: z.array(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/))
      .min(1).max(1000).refine(ids => new Set(ids).size === ids.length),
    asr: z.object({
      'litellm-volcengine-sauc-asr': route.optional(),
      'litellm-qwen3-asr-flash-realtime': route.optional(),
      'litellm-gpt-realtime-whisper': route.optional(),
    }).strict(),
    refiner: route.extend({ model: z.string().min(1).max(200) }).optional(),
    limits: z.object({
      maxSessions: integer, maxSessionsPerAccount: integer, sessionsPerMinute: integer,
      ticketTtlMs: integer, sessionTtlMs: integer, maxAudioBytes: integer,
      maxFrameBytes: integer, maxBufferedBytes: integer, maxRefinesPerSession: integer,
      maxRefinerBytes: integer, gatewayTimeoutMs: integer, authCheckMs: integer,
    }).strict(),
  }).strict(),
]);
export interface SpeechConfigurationIdentity { authority: string; region: CloudPrincipal['region']; }
export interface SpeechConfiguration { service: SpeechConfig; allowedMembershipIds: string[]; }

/** 也用于已认证解密的备份；静态错误不能带回供应商密钥或完整配置。 */
export function parseSpeechConfiguration(value: unknown, identity: SpeechConfigurationIdentity): SpeechConfiguration | undefined {
  try {
    const parsed = schema.parse(value);
    if (!parsed.enabled) return undefined;
    const { schemaVersion: _version, usagePolicy: _usage, allowedMembershipIds, ...service } = parsed;
    if (serviceUrl(service.publicBaseUrl, 'voice') !== serviceUrl(identity.authority, 'authority') ||
      service.region !== identity.region) throw new Error();
    const config = validateSpeechConfig({ ...service, allowLoopback: new URL(identity.authority).protocol === 'http:' });
    if (!config) throw new Error();
    return { service: config, allowedMembershipIds };
  } catch { throw new Error('SPEECH_CONFIG_INVALID'); }
}

export function readSpeechConfiguration(filename: string | undefined, identity: SpeechConfigurationIdentity): SpeechConfiguration | undefined {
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
    const after = fstatSync(fd);
    if (size !== before.size || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) throw new Error();
    input = JSON.parse(buffer.subarray(0, size).toString('utf8'));
  } catch { throw new Error('SPEECH_CONFIG_UNREADABLE'); }
  finally { if (fd !== undefined) closeSync(fd); }
  return parseSpeechConfiguration(input, identity);
}

export function createSpeechAdmission(
  config: SpeechConfiguration | undefined,
  readMembership: (principal: CloudPrincipal) => { id: string; kind: string } | Promise<{ id: string; kind: string }>,
) {
  const allowed = new Set(config?.allowedMembershipIds);
  const region = config?.service.region;
  return async (principal: CloudPrincipal): Promise<boolean> => {
    if (principal.region !== region) return false;
    const membership = await readMembership(principal);
    return membership.kind === 'personal' && allowed.has(membership.id);
  };
}
