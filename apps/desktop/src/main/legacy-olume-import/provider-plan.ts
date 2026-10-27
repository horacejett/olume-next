import { createHash } from 'node:crypto';
import type { ProviderWireProtocol } from '@cindy/model-providers';
import type {
  LegacyProviderCandidate,
  LegacyProviderIssue,
  PreflightReport,
} from '../../shared/legacyOlumeImport.js';
import { parseProviderImportPayload } from '../provider-import/providerImport.js';
import { parseJson, record, ReadOnlySource } from './reader.js';

// 来源：旧 OLume 26227bf615c7 的 channel-wire.ts（Apache-2.0）。这里只映射声明协议，
// 不移植会写回源文件、访问凭据或依赖内置目录的渠道管理器/Pi 运行时。
const protocols: Record<string, ProviderWireProtocol> = {
  anthropic: 'anthropic-messages',
  'anthropic-compatible': 'anthropic-messages',
  deepseek: 'anthropic-messages',
  'kimi-api': 'anthropic-messages',
  'kimi-coding': 'anthropic-messages',
  'zhipu-coding': 'anthropic-messages',
  'zhipu-coding-team': 'anthropic-messages',
  'ark-coding-plan': 'anthropic-messages',
  minimax: 'anthropic-messages',
  'qwen-anthropic': 'anthropic-messages',
  'qwen-token-plan': 'anthropic-messages',
  xiaomi: 'anthropic-messages',
  'xiaomi-token-plan': 'anthropic-messages',
  openai: 'openai-chat',
  'opencode-go-openai': 'openai-chat',
  'openai-responses': 'openai-responses',
  zhipu: 'openai-chat',
  doubao: 'openai-chat',
  'doubao-api': 'openai-chat',
  qwen: 'openai-chat',
  custom: 'openai-chat',
  google: 'google-generative-ai',
  'openai-codex': 'openai-responses',
  xai: 'openai-responses',
};
export interface ProviderPlan {
  identity: string;
  digest: string;
  candidate: LegacyProviderCandidate;
}
export function providerDigest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
function bounded(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= max &&
    !/[\x00-\x1f\x7f]/.test(value)
  );
}
/** URL 的鉴权/query/fragment 整项拒绝，避免把未知参数当成公开信息。内网和回环可用。 */
export function publicProviderUrl(value: unknown): string | undefined {
  if (!bounded(value, 2048)) return;
  try {
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    )
      return;
    return url.href.replace(/\/$/, '');
  } catch {
    return;
  }
}
function candidate(
  value: unknown,
  key: string,
  version: unknown,
  duplicate: boolean,
): LegacyProviderCandidate {
  const result: LegacyProviderCandidate = {
    key,
    models: [],
    eligible: false,
    reasons: [],
    omitted: ['credentials', 'activation'],
  };
  const issue = (reason: LegacyProviderIssue) => {
    if (!result.reasons.includes(reason)) result.reasons.push(reason);
  };
  if (!record(value)) {
    issue('invalid');
    return result;
  }
  if (bounded(value.name, 60)) result.name = value.name.trim();
  else issue('invalid');
  if (
    !bounded(value.id, 128) ||
    !Number.isSafeInteger(value.createdAt) ||
    Number(value.createdAt) < 0 ||
    typeof value.enabled !== 'boolean'
  )
    issue('invalid');
  if (version !== 3) issue('version');
  if (duplicate) issue('duplicate');
  if (value.managed === true || (value.source !== undefined && value.source !== 'personal'))
    issue('managed');
  if (typeof value.provider === 'string' && Object.hasOwn(protocols, value.provider))
    result.protocol = protocols[value.provider];
  else issue('protocol');
  if (['openai-codex', 'xai', 'zhipu-coding-team'].includes(String(value.provider))) issue('oauth');
  result.baseUrl = publicProviderUrl(value.baseUrl);
  if (!result.baseUrl) issue('url');
  if (!Array.isArray(value.models)) issue('invalid');
  else if (value.models.length > 256) issue('limit');
  else {
    const seen = new Set<string>();
    for (const model of value.models) {
      if (
        !record(model) ||
        !bounded(model.id, 256) ||
        !bounded(model.name, 256) ||
        typeof model.enabled !== 'boolean'
      ) {
        issue('invalid');
        continue;
      }
      if (seen.has(model.id.trim())) issue('duplicate');
      seen.add(model.id.trim());
      result.models.push({
        id: model.id.trim(),
        name: model.name.trim(),
        wasEnabled: model.enabled,
      });
      if (Object.keys(model).some((key) => !['id', 'name', 'enabled'].includes(key)))
        result.omitted.push('modelMetadata');
    }
  }
  if (
    Object.keys(value).some(
      (key) =>
        ![
          'id',
          'name',
          'provider',
          'baseUrl',
          'models',
          'enabled',
          'createdAt',
          'updatedAt',
          'source',
          'billing',
          'managed',
          'hasCredential',
          'apiKey',
        ].includes(key),
    )
  )
    result.omitted.push('extraFields');
  result.omitted = [...new Set(result.omitted)];
  if (result.reasons.length) return result;
  // 目标 Pi 按显式协议连接；不沿用旧内置目录猜测、OAuth 或特殊鉴权头。
  if (result.protocol === 'anthropic-messages') issue('authReview');
  try {
    const parsed = parseProviderImportPayload({
      kind: 'custom',
      id: 'legacy-draft',
      name: result.name,
      endpoints: [
        {
          protocol: result.protocol,
          baseUrl: result.baseUrl,
          targets: ['pi'],
          models: result.models.map((model) => ({
            id: model.id,
            name: model.name,
            defaultEnabled: false,
          })),
        },
      ],
    });
    if (parsed.kind !== 'custom') return result;
    result.config = {
      ...parsed.config,
      id: `legacy-${providerDigest(JSON.stringify([value.id, value.createdAt])).slice(0, 24)}`,
    };
    result.eligible = true;
  } catch {
    issue('invalid');
  }
  return result;
}
export async function prepareProviders(
  reader: ReadOnlySource,
  report: PreflightReport,
): Promise<{ candidates: LegacyProviderCandidate[]; plans: Map<string, ProviderPlan> }> {
  const candidates: LegacyProviderCandidate[] = [];
  const plans = new Map<string, ProviderPlan>();
  const source = report.sources.find((source) => source.category === 'provider');
  if (!source || source.status !== 'recognized') return { candidates, plans };
  const bytes = await reader.read('channels.json');
  const data = parseJson(bytes, reader.limits.maxJsonDepth);
  if (!record(data) || !Array.isArray(data.channels)) return { candidates, plans };
  const ids = new Map<string, number>();
  for (const row of data.channels)
    if (record(row) && typeof row.id === 'string') ids.set(row.id, (ids.get(row.id) ?? 0) + 1);
  for (const [index, row] of data.channels.entries()) {
    reader.check();
    const entry = candidate(
      row,
      `provider:${index + 1}`,
      data.version,
      record(row) && (ids.get(String(row.id)) ?? 0) > 1,
    );
    candidates.push(entry);
    if (entry.eligible && record(row))
      plans.set(entry.key, {
        identity: providerDigest(JSON.stringify([row.id, row.createdAt])),
        digest: providerDigest(bytes),
        candidate: entry,
      });
  }
  return { candidates, plans };
}
