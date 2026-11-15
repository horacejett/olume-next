import { createHash } from 'node:crypto';
import type { ProviderRuntimeModelConfig, ProviderWireProtocol } from '@cindy/model-providers';
import type {
  LegacyProviderCandidate,
  LegacyProviderIssue,
  PreflightReport,
} from '../../shared/legacyOlumeImport.js';
import { parseProviderImportPayload } from '../provider-import/providerImport.js';
import { parseJson, record, ReadOnlySource, safeReason } from './reader.js';
import {
  classifyLegacyModel,
  legacyOpenAiImagesBaseUrl,
  planLegacyOpenAiImageModel,
} from './model-plan.js';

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
// 仅复用旧 channels.json v1→v3 的纯转换。读到的字节仍用于校验与幂等，禁止回写。
function normalizeLegacyChannel(value: Record<string, unknown>, version: unknown) {
  const { provider, name, baseUrl } = value;
  if (version === 1 && provider === 'ark-coding-plan' && name === '火山方舟 Coding Plan')
    return { provider, name: '火山方舟 Agent Plan', baseUrl };
  if (version === 1 && provider === 'doubao' && name === '豆包')
    return { provider, name: '火山方舟 Coding Plan', baseUrl };
  if (
    (version === 1 || version === 2) &&
    provider === 'qwen-anthropic' &&
    typeof baseUrl === 'string' &&
    baseUrl.trim().replace(/\/+$/, '').toLowerCase() ===
      'https://dashscope.aliyuncs.com/apps/anthropic'
  ) {
    return { provider: 'qwen', name, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' };
  }
  return { provider, name, baseUrl };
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
  const { provider, name, baseUrl } = normalizeLegacyChannel(value, version);
  if (bounded(name, 60)) result.name = name.trim();
  else issue('invalid');
  if (
    !bounded(value.id, 128) ||
    !Number.isSafeInteger(value.createdAt) ||
    Number(value.createdAt) < 0 ||
    typeof value.enabled !== 'boolean'
  )
    issue('invalid');
  if (version !== 1 && version !== 2 && version !== 3) issue('version');
  else result.sourceVersion = version;
  if (duplicate) issue('duplicate');
  if (value.managed === true || (value.source !== undefined && value.source !== 'personal'))
    issue('managed');
  if (typeof provider === 'string' && Object.hasOwn(protocols, provider))
    result.protocol = protocols[provider];
  else issue('protocol');
  if (['openai-codex', 'xai', 'zhipu-coding-team'].includes(String(provider))) issue('oauth');
  result.baseUrl = publicProviderUrl(baseUrl);
  if (!result.baseUrl) issue('url');
  const runtimeModels: ProviderRuntimeModelConfig[] = [];
  const imageBase =
    result.protocol === 'openai-chat' || result.protocol === 'openai-responses'
      ? legacyOpenAiImagesBaseUrl(baseUrl)
      : undefined;
  let includesImages = false;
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
      const id = model.id.trim();
      const name = model.name.trim();
      const supportsImageInput =
        model.imageInputMode === 'supported'
          ? true
          : model.imageInputMode === 'unsupported'
            ? false
            : undefined;
      const classification = classifyLegacyModel({
        id,
        capabilities: model.capabilities,
        imageGenerationProtocol: model.imageGenerationProtocol,
      });
      const image =
        imageBase && imageBase === result.baseUrl
          ? planLegacyOpenAiImageModel({ id, name }, classification)
          : undefined;
      result.models.push({
        id,
        name,
        wasEnabled: model.enabled,
        destination: classification.conversation ? 'conversation' : image ? 'images' : 'manual',
        ...(supportsImageInput === undefined || !classification.conversation
          ? {}
          : { supportsImageInput }),
      });
      if (classification.conversation) {
        runtimeModels.push({
          id,
          name,
          defaultEnabled: false,
          ...(supportsImageInput === undefined ? {} : { supportsImageInput }),
        });
      } else if (image) {
        runtimeModels.push(image);
        includesImages = true;
      }
      if (classification.imageProtocol && !image) result.omitted.push('drawing');
      if (
        Object.keys(model).some(
          (key) =>
            !['id', 'name', 'enabled', 'imageInputMode', 'imageGenerationProtocol'].includes(key),
        ) ||
        (model.imageInputMode !== undefined &&
          model.imageInputMode !== 'auto' &&
          supportsImageInput === undefined)
      )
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
  if (result.models.length > 0 && runtimeModels.length === 0) issue('drawingReview');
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
          models: runtimeModels,
        },
      ],
    });
    if (parsed.kind !== 'custom') return result;
    if (includesImages && parsed.config.runtimes.pi)
      parsed.config.runtimes.pi.imageApi = 'openai-images';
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
const OPENAI_IMAGE_TOOL = 'openai-image';
const GOOGLE_IMAGE_TOOL = 'nano-banana';

function publicDrawingModelId(value: unknown): string | undefined {
  if (!bounded(value, 256)) return;
  const id = value.trim();
  if (!id.startsWith('olume-safe:') && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(id)) return id;
}

async function readOptionalDrawingFile(
  reader: ReadOnlySource,
  file: 'chat-tools.json' | 'capability-providers.json',
) {
  try {
    const text = await reader.read(file);
    const data = parseJson(text, reader.limits.maxJsonDepth);
    if (record(data)) return { text, data };
  } catch (error) {
    if (
      !['MISSING_FILE', 'INVALID_JSON', 'PATH_REJECTED', 'SPECIAL_FILE_REJECTED'].includes(
        safeReason(error),
      )
    )
      throw error;
  }
}

async function readPaintingDrafts(reader: ReadOnlySource): Promise<ProviderPlan[]> {
  const tools = await readOptionalDrawingFile(reader, 'chat-tools.json');
  const capability = await readOptionalDrawingFile(reader, 'capability-providers.json');
  const routes = capability?.data.routes;
  const rawPreference = record(routes) ? routes['image-generation'] : undefined;
  const sourceVersion = capability?.data.version;
  const route =
    (sourceVersion === 1 || sourceVersion === 2 || sourceVersion === 3) && record(rawPreference)
      ? rawPreference
      : undefined;
  const preference = route?.providerId;
  const credentials = tools?.data.toolCredentials;
  const digest = providerDigest(JSON.stringify([tools?.text, capability?.text]));
  const result: ProviderPlan[] = [];
  for (const toolId of [OPENAI_IMAGE_TOOL, GOOGLE_IMAGE_TOOL]) {
    const slotData = record(credentials) ? credentials[toolId] : undefined;
    const slot = record(slotData) ? slotData : {};
    const wasDrawingDefault =
      preference === (toolId === OPENAI_IMAGE_TOOL ? 'user:openai-image' : 'user:gemini-image');
    if (Object.keys(slot).length === 0 && !wasDrawingDefault) continue;
    const identity = providerDigest(`chat-tools.json:${toolId}`);
    const key = `drawing:${toolId}`;
    const encrypted = [slot.model, slot.baseUrl].some(
      (value) => typeof value === 'string' && value.trim().startsWith('olume-safe:'),
    );
    // 旧工具会加密整组字符串，绝不解密；只处理早期明文槽的公开地址和模型标识。
    const id = publicDrawingModelId(slot.model);
    const baseUrl =
      slot.baseUrl === undefined || (typeof slot.baseUrl === 'string' && !slot.baseUrl.trim())
        ? 'https://api.openai.com/v1'
        : legacyOpenAiImagesBaseUrl(slot.baseUrl);
    const canConvert = toolId === OPENAI_IMAGE_TOOL && !encrypted && baseUrl && id;
    const entry: LegacyProviderCandidate = canConvert
      ? candidate(
          {
            id: key,
            name: 'OpenAI Images',
            provider: 'openai',
            baseUrl,
            createdAt: 0,
            enabled: false,
            models: [{ id, name: id, enabled: false, imageGenerationProtocol: 'openai-images' }],
          },
          key,
          3,
          false,
        )
      : {
          key,
          models: [],
          eligible: false,
          reasons: [encrypted ? 'drawingEncrypted' : 'drawingReview'],
          omitted: ['credentials', 'activation', 'drawing'],
        };
    delete entry.sourceVersion;
    entry.drawingSource = toolId === OPENAI_IMAGE_TOOL ? 'openai' : 'google';
    if (wasDrawingDefault) entry.wasDrawingDefault = true;
    if (entry.config) entry.config.id = `legacy-${identity.slice(0, 24)}`;
    result.push({ identity, digest, candidate: entry });
  }
  if (preference === 'olume:image-generation') {
    const identity = providerDigest('capability-providers.json:olume:image-generation');
    const id = publicDrawingModelId(route?.olumeModel ?? route?.model);
    result.push({
      identity,
      digest,
      candidate: {
        key: 'drawing:olume',
        drawingSource: 'olume',
        wasDrawingDefault: true,
        models: id ? [{ id, name: id, wasEnabled: true, destination: 'manual' }] : [],
        eligible: false,
        reasons: ['managed'],
        omitted: ['credentials', 'activation', 'drawing'],
      },
    });
  }
  return result;
}

export async function prepareProviders(
  reader: ReadOnlySource,
  report: PreflightReport,
): Promise<{ candidates: LegacyProviderCandidate[]; plans: Map<string, ProviderPlan> }> {
  const candidates: LegacyProviderCandidate[] = [];
  const plans = new Map<string, ProviderPlan>();
  for (const plan of await readPaintingDrafts(reader)) {
    candidates.push(plan.candidate);
    if (plan.candidate.eligible) plans.set(plan.candidate.key, plan);
  }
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
