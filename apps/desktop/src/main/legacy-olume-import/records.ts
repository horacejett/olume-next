import { parseJson, record, safeReason, ReadFailure } from './reader.js';
import type { HistoryAssessment, PreflightItem, Reason, ScanLimits } from './types.js';

export interface AttachmentReference {
  localPath: unknown;
  size: unknown;
}

export interface HistoryResult {
  assessment: HistoryAssessment;
  reasons: Reason[];
  attachments: AttachmentReference[];
}

const contentTypes = new Set([
  'text',
  'tool_use',
  'tool_result',
  'thinking',
  'redacted_thinking',
  'image',
]);

function malformedBlock(block: unknown): boolean {
  if (!record(block)) return true;
  if (block._truncated === true) return false;
  switch (block.type) {
    case 'text':
      return typeof block.text !== 'string';
    case 'thinking':
      return typeof block.thinking !== 'string';
    case 'redacted_thinking':
      return typeof block.data !== 'string';
    case 'tool_use':
      return typeof block.id !== 'string' || typeof block.name !== 'string' || !record(block.input);
    case 'tool_result':
      return (
        typeof block.tool_use_id !== 'string' ||
        !(typeof block.content === 'string' || Array.isArray(block.content))
      );
    case 'image':
      return !record(block.source);
    default:
      return false;
  }
}

function hasStoredTruncation(value: unknown): boolean {
  const pending = [value];
  while (pending.length) {
    const current = pending.pop();
    if (typeof current === 'string' && /\[内容已截断: 原始 \d+K chars 超出存储限制\]/.test(current))
      return true;
    if (record(current)) {
      if (current._truncated === true) return true;
      for (const child of Object.values(current)) pending.push(child);
    } else if (Array.isArray(current)) {
      for (const child of current) pending.push(child);
    }
  }
  return false;
}

export function inspectHistory(text: string, agent: boolean, limits: ScanLimits): HistoryResult {
  const assessment: HistoryAssessment = {
    historyReadable: 'no',
    contextRebuild: 'blocked',
    nativeResume: 'unverified',
    recognizedMessages: 0,
    unsupportedMessages: 0,
    corruptLines: 0,
    metadataRecords: 0,
    issues: [],
  };
  const reasons = new Set<Reason>([
    'HISTORY_CONVERSION_REQUIRED',
    'NATIVE_RESUME_UNVERIFIED',
    'CONTEXT_REBUILD_NOT_IMPLEMENTED',
  ]);
  const attachments: AttachmentReference[] = [];
  const lines = text.split('\n');
  const lineCount = lines.length - Number(text.endsWith('\n'));
  if (lineCount > limits.maxLines) throw new ReadFailure('LIMIT_EXCEEDED');
  for (let offset = 0; offset < lines.length; offset++) {
    const line = lines[offset];
    if (!line.trim()) continue;
    try {
      if (Buffer.byteLength(line) > limits.maxLineBytes) throw new ReadFailure('LIMIT_EXCEEDED');
      const value = parseJson(line, limits.maxJsonDepth);
      if (!record(value)) throw new ReadFailure('INVALID_RECORD');
      if (hasStoredTruncation(value)) reasons.add('TRUNCATED_HISTORY');
      if (
        agent &&
        (value.isSynthetic === true || value.isReplay === true || value.parent_tool_use_id)
      )
        reasons.add('AGENT_CONTEXT_REVIEW_REQUIRED');
      if (
        agent &&
        ['system', 'result', 'stream_event', 'tool_progress', 'tool_use_summary'].includes(
          String(value.type),
        )
      ) {
        assessment.metadataRecords++;
        continue;
      }
      const role = agent ? (value.role ?? value.type) : value.role;
      if (!['user', 'assistant', 'system'].includes(String(role))) {
        assessment.unsupportedMessages++;
        if (assessment.issues.length < 50)
          assessment.issues.push({ line: offset + 1, reason: 'UNSUPPORTED_MESSAGE' });
        continue;
      }
      if (role === 'system') reasons.add('SYSTEM_ROLE_CONVERSION');
      const body = agent && record(value.message) ? value.message.content : value.content;
      if (typeof body !== 'string' && !Array.isArray(body)) throw new ReadFailure('INVALID_RECORD');
      if (!agent && typeof body !== 'string') throw new ReadFailure('INVALID_RECORD');
      if (Array.isArray(body)) {
        if (body.some(malformedBlock)) throw new ReadFailure('INVALID_RECORD');
        if (body.some((block) => !record(block) || !contentTypes.has(String(block.type)))) {
          assessment.unsupportedMessages++;
          if (assessment.issues.length < 50)
            assessment.issues.push({ line: offset + 1, reason: 'UNSUPPORTED_MESSAGE' });
        }
      }
      assessment.recognizedMessages++;
      if (value.attachments !== undefined) {
        if (!Array.isArray(value.attachments)) throw new ReadFailure('INVALID_RECORD');
        for (const attachment of value.attachments) {
          if (attachments.length >= limits.maxItems) throw new ReadFailure('LIMIT_EXCEEDED');
          attachments.push(
            record(attachment)
              ? { localPath: attachment.localPath, size: attachment.size }
              : { localPath: null, size: null },
          );
        }
      }
    } catch (error) {
      const reason = safeReason(error);
      if (reason === 'LIMIT_EXCEEDED') throw error;
      assessment.corruptLines++;
      if (assessment.issues.length < 50) assessment.issues.push({ line: offset + 1, reason });
    }
  }
  const partial =
    assessment.corruptLines > 0 ||
    assessment.unsupportedMessages > 0 ||
    reasons.has('TRUNCATED_HISTORY');
  if (assessment.recognizedMessages > 0) {
    assessment.historyReadable = partial ? 'partial' : 'candidate';
    assessment.contextRebuild = reasons.has('AGENT_CONTEXT_REVIEW_REQUIRED')
      ? 'blocked'
      : 'candidate';
  }
  if (partial) reasons.add('PARTIAL_HISTORY');
  if (!assessment.recognizedMessages) reasons.add('EMPTY_HISTORY');
  return { assessment, reasons: [...reasons], attachments };
}

// 只确认旧配置的已知枚举，不推断各引擎兼容性。来源见专项报告 E06。
const knownProviders = new Set([
  'anthropic',
  'anthropic-compatible',
  'deepseek',
  'kimi-api',
  'kimi-coding',
  'zhipu-coding',
  'zhipu-coding-team',
  'ark-coding-plan',
  'minimax',
  'qwen-anthropic',
  'qwen-token-plan',
  'xiaomi',
  'xiaomi-token-plan',
  'openai',
  'opencode-go-openai',
  'openai-responses',
  'zhipu',
  'doubao',
  'doubao-api',
  'qwen',
  'openai-codex',
  'xai',
  'custom',
  'google',
]);

export function inspectProvider(value: Record<string, unknown>, item: PreflightItem): void {
  if (
    !Array.isArray(value.models) ||
    typeof value.enabled !== 'boolean' ||
    typeof value.baseUrl !== 'string'
  ) {
    item.status = 'corrupt';
    item.reasons.push('INVALID_RECORD');
    return;
  }
  try {
    const url = new URL(value.baseUrl);
    if (!['http:', 'https:'].includes(url.protocol)) throw new Error();
  } catch {
    item.status = 'corrupt';
    item.reasons.push('INVALID_RECORD');
    return;
  }
  if (
    value.models.some(
      (model) =>
        !record(model) ||
        typeof model.id !== 'string' ||
        !model.id ||
        typeof model.enabled !== 'boolean',
    )
  ) {
    item.status = 'corrupt';
    item.reasons.push('INVALID_RECORD');
    return;
  }
  item.counts = { models: value.models.length };
  if (value.managed || (value.source && value.source !== 'personal')) {
    item.status = 'unsupported';
    item.reasons.push('MANAGED_PROVIDER_EXCLUDED');
    return;
  }
  if (!knownProviders.has(String(value.provider))) {
    item.status = 'unsupported';
    item.reasons.push('SCHEMA_NOT_IMPLEMENTED');
    return;
  }
  item.status = 'needs-authorization';
  item.reasons.push('PROVIDER_AUTH_REQUIRED', 'PROVIDER_RUNTIME_MAPPING_REQUIRED');
  if (value.provider === 'openai-codex') item.reasons.push('OAUTH_REAUTH_REQUIRED');
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max;
}

export function inspectAutomation(
  value: Record<string, unknown>,
  item: PreflightItem,
  version: number,
): void {
  const kind = value.scheduleType;
  item.reasons.push('FUTURE_IMPORT_PAUSED');
  if (version < 4) {
    item.status = 'unsupported';
    item.reasons.push('LEGACY_SCHEDULE_REQUIRES_MIGRATION');
    return;
  }
  if (
    kind !== 'interval' &&
    kind !== 'daily' &&
    kind !== 'weekly' &&
    kind !== 'monthly' &&
    kind !== 'once'
  ) {
    item.status = 'unsupported';
    item.reasons.push('SCHEMA_NOT_IMPLEMENTED');
    return;
  }
  const validTime =
    typeof value.timeOfDay === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value.timeOfDay);
  if (
    typeof value.active !== 'boolean' ||
    typeof value.prompt !== 'string' ||
    (kind === 'interval' && !integer(value.intervalMinutes, 1)) ||
    (['daily', 'weekly', 'monthly'].includes(kind) && !validTime) ||
    (kind === 'weekly' && !integer(value.dayOfWeek, 0, 6)) ||
    (kind === 'monthly' && !integer(value.dayOfMonth, 1, 31)) ||
    (kind === 'once' && !integer(value.scheduledAt, 1, 8_640_000_000_000_000))
  ) {
    item.status = 'corrupt';
    item.reasons.push('INVALID_RECORD');
    return;
  }
  item.schedule = { kind, originalActive: value.active, importState: 'paused' };
  if (kind !== 'once') item.reasons.push('TIMEZONE_REQUIRED');
  if (kind === 'monthly' && Number(value.dayOfMonth) > 28)
    item.reasons.push('MONTH_END_CLAMP_DIFFERS');
  if (
    kind === 'interval' &&
    (value.activeWindowStart !== undefined ||
      value.activeWindowEnd !== undefined ||
      value.activeWeekdays !== undefined)
  )
    item.reasons.push('INTERVAL_WINDOW_DIFFERS');
  if (value.maxRuns !== undefined || value.completedAt !== undefined)
    item.reasons.push('RUN_LIMIT_DIFFERS');
  if (value.sessionMode === undefined || value.sessionMode === 'daily')
    item.reasons.push('DAILY_SESSION_DIFFERS');
  if (kind === 'once') item.reasons.push('ONCE_REVIEW_REQUIRED');
  if (Array.isArray(value.notificationTargets) && value.notificationTargets.length)
    item.reasons.push('NOTIFICATION_REBIND_REQUIRED');
}
