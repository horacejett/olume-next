import { prepareSchedules, type SchedulePlan } from './schedule-plan.js';
import { prepareProviders, type ProviderPlan } from './provider-plan.js';
import { createHash } from 'node:crypto';
import { scanLegacyOlume } from './index.js';
import {
  ReadOnlySource,
  ReadFailure,
  parseJson,
  record,
  resolveLimits,
  safeReason,
  safeSegment,
} from './reader.js';
import { inspectHistory } from './records.js';
import type { LegacyChatCandidate, LegacyImportPreview } from '../../shared/legacyOlumeImport.js';

export function digest(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}
export interface ChatAttachment {
  name: string;
  relative: string;
  bytes: Buffer;
  hash: string;
}
export interface ChatMessage {
  role: 'user' | 'assistant' | 'system';
  text: string;
  createdAt: number;
  attachments: ChatAttachment[];
}
export interface ChatPlan {
  key: string;
  sourceRoot: string;
  identity: string;
  digest: string;
  title: string;
  createdAt: number;
  messages: ChatMessage[];
  archive: string;
  metadata: string;
}
export interface SourcePlan {
  preview: LegacyImportPreview;
  chats: Map<string, ChatPlan>;
  providers: Map<string, ProviderPlan>;
  schedules: Map<string, SchedulePlan>;
  reader: ReadOnlySource;
}
function timestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8.64e15;
}
function text(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length <= max;
}

/** 只转换完整的 Chat 记录。工具活动、部分损坏与截断必须整项拒绝。 */
export async function prepareSource(root: string, signal: AbortSignal): Promise<SourcePlan> {
  const report = await scanLegacyOlume({ sourcePath: root, signal });
  const reader = new ReadOnlySource(root, resolveLimits(), signal);
  await reader.initialize();
  const candidates: LegacyChatCandidate[] = [];
  const chats = new Map<string, ChatPlan>();
  const providerSource = await prepareProviders(reader, report);
  const providers = providerSource.plans;
  const scheduleSource = await prepareSchedules(reader, report);
  const schedules = scheduleSource.plans;
  const preview = {
    report,
    chats: candidates,
    providers: providerSource.candidates,
    schedules: scheduleSource.candidates,
  };
  const chatSource = report.sources.find((source) => source.category === 'chat');
  if (!chatSource || chatSource.status !== 'recognized')
    return { preview, chats, providers, schedules, reader };
  const indexText = await reader.read('conversations.json');
  const index = parseJson(indexText, reader.limits.maxJsonDepth);
  if (!record(index) || index.version !== 1 || !Array.isArray(index.conversations))
    throw new ReadFailure('INVALID_RECORD');
  const ids = index.conversations.map((entry) =>
    record(entry) ? String(entry.id).toLowerCase() : '',
  );
  for (const [offset, meta] of index.conversations.entries()) {
    const candidate: LegacyChatCandidate = {
      key: `chat:${offset + 1}`,
      messages: 0,
      attachments: 0,
      eligible: false,
      reasons: [],
    };
    candidates.push(candidate);
    try {
      if (
        !record(meta) ||
        !safeSegment(meta.id) ||
        !text(meta.title, 1000) ||
        !timestamp(meta.createdAt)
      )
        throw new ReadFailure('INVALID_RECORD');
      if (ids.filter((id) => id === String(meta.id).toLowerCase()).length !== 1)
        throw new ReadFailure('DUPLICATE_ID');
      candidate.title = meta.title.slice(0, 200);
      candidate.createdAt = meta.createdAt;
      const archive = await reader.read(`conversations/${meta.id}.jsonl`);
      const assessment = inspectHistory(archive, false, reader.limits);
      if (assessment.assessment.historyReadable !== 'candidate')
        throw new ReadFailure('PARTIAL_HISTORY');
      const messages: ChatMessage[] = [];
      const seen = new Set<string>();
      const files = new Map<string, ChatAttachment>();
      for (const line of archive.split('\n').filter((line) => line.trim())) {
        reader.check();
        const value = parseJson(line, reader.limits.maxJsonDepth);
        if (
          !record(value) ||
          !safeSegment(value.id) ||
          seen.has(value.id) ||
          !['user', 'assistant', 'system'].includes(String(value.role)) ||
          typeof value.content !== 'string' ||
          !timestamp(value.createdAt)
        )
          throw new ReadFailure('INVALID_RECORD');
        seen.add(value.id);
        if (
          value.toolActivities !== undefined &&
          (!Array.isArray(value.toolActivities) || value.toolActivities.length)
        )
          throw new ReadFailure('UNSUPPORTED_MESSAGE');
        for (const field of ['reasoning', 'error'])
          if (value[field] !== undefined && typeof value[field] !== 'string')
            throw new ReadFailure('INVALID_RECORD');
        if (value.stopped !== undefined && typeof value.stopped !== 'boolean')
          throw new ReadFailure('INVALID_RECORD');
        const details = {
          role: value.role,
          reasoning: value.reasoning,
          error: value.error,
          stopped: value.stopped,
        };
        const extra =
          value.role === 'system' || value.reasoning || value.error || value.stopped
            ? `\n\n${JSON.stringify(details, null, 2)}`
            : '';
        const message: ChatMessage = {
          role: value.role as ChatMessage['role'],
          text: value.content + extra,
          createdAt: value.createdAt,
          attachments: [],
        };
        for (const attachment of (value.attachments ?? []) as unknown[]) {
          if (
            !record(attachment) ||
            typeof attachment.localPath !== 'string' ||
            !text(attachment.filename, 1024) ||
            !Number.isSafeInteger(attachment.size) ||
            Number(attachment.size) < 0
          )
            throw new ReadFailure('INVALID_RECORD');
          const parts = attachment.localPath.split('/');
          if (
            parts.length !== 2 ||
            parts[0] !== meta.id ||
            parts.some((part) => !safeSegment(part))
          )
            throw new ReadFailure('PATH_REJECTED');
          const relative = `attachments/${attachment.localPath}`;
          if (
            [...files.keys()].some(
              (key) => key !== relative && key.toLowerCase() === relative.toLowerCase(),
            )
          )
            throw new ReadFailure('PATH_COLLISION');
          let file = files.get(relative);
          if (!file) {
            const bytes = await reader.readBytes(relative);
            file = { relative, name: attachment.filename, bytes, hash: digest(bytes) };
            files.set(relative, file);
          }
          if (file.bytes.length !== attachment.size) throw new ReadFailure('SIZE_MISMATCH');
          message.attachments.push({ ...file, name: attachment.filename });
        }
        messages.push(message);
      }
      candidate.messages = messages.length;
      candidate.attachments = files.size;
      candidate.eligible = true;
      chats.set(candidate.key, {
        key: candidate.key,
        sourceRoot: root,
        identity: digest(JSON.stringify([meta.id, meta.createdAt])),
        digest: digest(
          JSON.stringify([
            digest(indexText),
            digest(archive),
            [...files].map(([key, file]) => [key, file.hash]),
          ]),
        ),
        title: meta.title,
        createdAt: meta.createdAt,
        messages,
        archive,
        metadata: JSON.stringify(meta, null, 2),
      });
    } catch (error) {
      candidate.reasons.push(safeReason(error));
    }
  }
  await reader.verify();
  return { preview, chats, providers, schedules, reader };
}

/** 源内容以字面文本展示，避免旧 Markdown 的远程图片和应用协议自动执行。 */
export function literalHistory(text: string): string {
  const runs = text.match(/`+/g) ?? [];
  const fence = '`'.repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return `${fence}text\n${text}\n${fence}`;
}
