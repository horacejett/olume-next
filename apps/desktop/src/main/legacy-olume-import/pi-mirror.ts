// OLume 02ff675e08（Apache-2.0），适配 pi-session-store.ts 的镜像定位、分支和 SDK 对账。
// 原 preparePiSessionMirror 遇旧格式或损坏会删除镜像。导入必须只读，且不可使用旧运行配置。
import { isSyntheticTriggerText } from '@cindy/maker-shared/synthetic-trigger';
import { normalizePiSessionTree } from '../../../../../packages/maker-core/src/agents/pi/session-tree.js';
import { timestamp } from './agent-records.js';
import { digest } from './history.js';
import { cleanLegacyContinuationText } from './continuation.js';
import { ReadFailure, type ReadOnlySource, parseJson, record, safeReason, safeSegment } from './reader.js';

export interface PiMirrorLine {
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
}

export type PiMirror =
  | { state: 'ready'; lines: PiMirrorLine[]; cwd: string; sourceFingerprint: string }
  | { state: 'missing' | 'invalid' | 'mismatch'; sourceFingerprint?: string };

function invalid(): never {
  throw new ReadFailure('INVALID_RECORD');
}

// 缓存限于单次扫描的实际目录名。根目录仍由 reader.verify 复查，缺镜像时不逐任务占用文件额度。
const sessionRoots = new WeakMap<ReadOnlySource, Set<string>>();
async function containsSession(reader: ReadOnlySource, id: string) {
  let roots = sessionRoots.get(reader);
  if (!roots) {
    try {
      roots = new Set(await reader.list('agent-pi-sessions'));
    } catch (error) {
      if (safeReason(error) !== 'MISSING_FILE') throw error;
      roots = new Set();
    }
    sessionRoots.set(reader, roots);
  }
  return roots.has(id);
}

// 只查用户选定副本内的一级 cwd 目录。v3、混合或多个候选都不能猜测优先级。
async function locateMirror(reader: ReadOnlySource, id: string) {
  if (!await containsSession(reader, id)) return;
  const root = 'agent-pi-sessions/' + id;
  let found: { directory: string; path: string } | undefined;
  for (const directory of await reader.list(root)) {
    if (directory === 'session.jsonl') invalid();
    if (!directory.startsWith('--') || !directory.endsWith('--')) continue;
    for (const file of await reader.list(root + '/' + directory)) {
      if (!file.endsWith('.jsonl')) continue;
      if (found || !safeSegment(file)) invalid();
      found = { directory, path: [root, directory, file].join('/') };
    }
  }
  return found;
}

function* rows(reader: ReadOnlySource, text: string, format: 'sdk' | 'v4') {
  const parts = text.split('\n');
  const count = parts.length - Number(text.endsWith('\n'));
  if (count > reader.limits.maxLines) throw new ReadFailure('LIMIT_EXCEEDED');
  for (let index = 0; index < count; index++) {
    reader.check();
    const line = parts[index];
    if (Buffer.byteLength(line) > reader.limits.maxLineBytes) throw new ReadFailure('LIMIT_EXCEEDED');
    if (format === 'sdk' && !line.trim()) continue;
    const value = parseJson(line, reader.limits.maxJsonDepth);
    if (!record(value)) invalid();
    yield value;
  }
}

function optionalString(value: unknown) {
  return value === undefined || typeof value === 'string';
}

function checkHeader(header: Record<string, unknown>, id: string, original: string, directory: string) {
  if (
    header.kind !== 'header' || header.version !== 4 || header.id !== id ||
    !timestamp(header.createdAt) || typeof header.cwd !== 'string' ||
    !/^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(header.cwd) ||
    !optionalString(header.parentSessionId) || !optionalString(header.legacyParentSessionPath) ||
    (header.parentSessionId !== undefined && header.legacyParentSessionPath !== undefined) ||
    !record(header.metadata) || header.metadata.app !== 'OLume' || header.metadata.olumeSessionId !== original
  ) invalid();
  // 与旧 JsonlSessionRepo 的文件夹命名一致。这里只比较，不解析或访问 cwd 指向的路径。
  const name = '--' + header.cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--';
  if (name.normalize('NFC') !== directory.normalize('NFC')) invalid();
  return header.cwd;
}

// 对应 @earendil-works/pi-agent-core 0.84.4 v4 的 SessionState.applyMutation。
// 原生扫描器只取用户 ID 与计划状态，不核验主分支，且从裸路径打开文件。
const entryTypes = new Set([
  'message', 'model_change', 'thinking_level_change', 'active_tools_change', 'compaction', 'branch_summary', 'custom',
]);
const recordTypes = new Set([
  'operation_started', 'abort_requested', 'operation_finished', 'step_attempt', 'tool_started',
  'queue_enqueued', 'queue_cancelled', 'write_deferred', 'usage',
]);

function checkRecord(row: Record<string, unknown>) {
  if (typeof row.type !== 'string' || !recordTypes.has(row.type)) invalid();
  if (row.type === 'operation_started') {
    if (!record(row.intent) || typeof row.intent.kind !== 'string' ||
        !['run', 'compaction', 'navigation'].includes(row.intent.kind)) invalid();
  }
  if (row.type === 'operation_finished' && typeof row.runId !== 'string') invalid();
}

function mainBranch(input: Iterable<Record<string, unknown>>) {
  const entries = new Map<string, Record<string, unknown>>();
  const used = new Set<string>();
  const lanes = new Map<string, string | null>([['main', null]]);
  let sequence = 0;
  for (const row of input) {
    if (row.seq !== ++sequence) invalid();
    const { kind, lane, id, parentId, leafId } = row;
    if (kind === 'lane') {
      if (typeof lane !== 'string' || !lane) invalid();
      if (leafId !== null && (typeof leafId !== 'string' || !entries.has(leafId))) invalid();
      lanes.set(lane, leafId);
      continue;
    }
    if (kind === 'fact') {
      if (row.fact === 'name' && optionalString(row.name)) continue;
      if (row.fact === 'label' && optionalString(row.label) && typeof row.targetId === 'string' && entries.has(row.targetId)) continue;
      invalid();
    }
    if (typeof id !== 'string' || !id || used.has(id) || !timestamp(row.timestamp)) invalid();
    used.add(id);
    if (kind === 'record') {
      if (typeof lane !== 'string' || !lanes.has(lane)) invalid();
      checkRecord(row);
      continue;
    }
    if (kind !== 'entry' || typeof row.type !== 'string' || !entryTypes.has(row.type)) invalid();
    if (row.type === 'custom' && typeof row.customType !== 'string') invalid();
    if (parentId !== null && (typeof parentId !== 'string' || !entries.has(parentId))) invalid();
    if (lane !== undefined) {
      if (typeof lane !== 'string' || lanes.get(lane) !== parentId) invalid();
      lanes.set(lane, id);
    }
    entries.set(id, row);
  }
  // 交给新版 Pi 会话树沿 parentId 反查。扁平节点只传拓扑，避免为深历史递归或解析工具参数。
  const tree = Array.from(entries, ([id, { parentId }]) => ({ entry: { id, parentId } }));
  const { activePathIds } = normalizePiSessionTree({ tree, leafId: lanes.get('main') });
  return activePathIds.map(id => entries.get(id)!);
}

function textBlocks(content: unknown): string[] {
  if (typeof content === 'string') return [content];
  if (!Array.isArray(content)) invalid();
  const texts: string[] = [];
  for (const block of content) {
    if (!record(block)) invalid();
    if (block.type !== 'text') continue;
    if (typeof block.text !== 'string') invalid();
    texts.push(block.text);
  }
  return texts;
}

// 旧版每个助手 text_end 对应一个 SDK 消息。用户则须按整轮对齐，纯图片或隐藏指令也占一轮。
function dialogueParts(role: PiMirrorLine['role'], content: unknown) {
  const texts = textBlocks(content).filter(text =>
    text.trim() !== '' && !(role === 'user' && isSyntheticTriggerText(text.trimStart())),
  );
  return role === 'user' ? [texts] : texts.map(text => [text]);
}

// SDK 是可见历史的唯一来源。子 BOT、工具载体、控制消息和错误说明不能成为新会话的对话。
function* sdkLines(reader: ReadOnlySource, archive: string) {
  for (const row of rows(reader, archive, 'sdk')) {
    if (row.parent_tool_use_id || row._partial || row.isReplay || row.isSynthetic || (row.type === 'assistant' && row.error)) continue;
    const role = row.type;
    if (role !== 'user' && role !== 'assistant') continue;
    if (!record(row.message)) invalid();
    const content = row.message.content;
    if (role === 'user') {
      if (Array.isArray(content) && content.some(block => record(block) && block.type === 'tool_result')) continue;
      if (typeof row.uuid !== 'string' || !row.uuid) invalid();
    }
    for (const texts of dialogueParts(role, content)) yield { role, texts, time: row._createdAt ?? row.createdAt };
  }
}

// agent-orchestrator.ts 构造的每轮前缀可能包含本机路径、工具和检索结果。只验证结构，
// 绝不从前缀提取正文；未经验证的任意前缀即使以原问题结尾也不能通过。
const promptTag = /^<(conversation_history|workspace_state|working_directory|managed_browser_context|verification_code_tooling|knowledge_tooling|referenced_planning|mentioned_tools|knowledge_search_results|knowledge_references|referenced_sessions|attachment_handling)(?:\s[^>]*)?>/;
function sameUserText(prompt: string, original: string): boolean {
  if (!prompt.endsWith(original)) return false;
  let prefix = prompt.slice(0, prompt.length - original.length);
  while (prefix) {
    const clock = /^\*\*当前时间: [^\r\n]+\*\*\r?\n\r?\n/.exec(prefix);
    if (clock) {
      prefix = prefix.slice(clock[0].length);
      continue;
    }
    const tag = promptTag.exec(prefix);
    if (!tag) return false;
    const close = '</' + tag[1] + '>';
    const end = prefix.indexOf(close, tag[0].length);
    if (end < 0) return false;
    prefix = prefix.slice(end + close.length);
    const separator = /^\r?\n\r?\n/.exec(prefix);
    if (!separator) return false;
    prefix = prefix.slice(separator[0].length);
  }
  return true;
}

function matchHistory(reader: ReadOnlySource, archive: string, branch: Record<string, unknown>[]) {
  const sdk = sdkLines(reader, archive);
  const lines: PiMirrorLine[] = [];
  let users = 0;
  for (const entry of branch) {
    // 旧镜像的压缩条目嵌有 retainedTail，原始消息仍在同一条 parentId 链，不能重复插入。
    if (entry.type === 'compaction' && record(entry.details) && entry.details.olumeRealUserCount !== undefined &&
        entry.details.olumeRealUserCount !== users) return;
    if (entry.type !== 'message') continue;
    const message = entry.message;
    if (!record(message)) invalid();
    const role = message.role;
    if (role !== 'assistant' && role !== 'user') continue;
    if (role === 'user') users++;
    for (const part of dialogueParts(role, message.content)) {
      const next = sdk.next();
      if (next.done || next.value.role !== role || next.value.texts.length !== part.length) return;
      const at = next.value.time ?? message.timestamp ?? entry.timestamp;
      if (!timestamp(at)) invalid();
      for (const [index, original] of next.value.texts.entries()) {
        if (role === 'user' ? !sameUserText(part[index], original) : part[index] !== original) return;
        lines.push({ role, text: original, timestamp: at });
      }
    }
  }
  return lines.some(line => line.role === 'user') && sdk.next().done ? lines : undefined;
}

export async function readPiMirror(
  reader: ReadOnlySource,
  meta: Record<string, unknown>,
  archive: string,
): Promise<PiMirror | undefined> {
  // 对齐旧 inferAgentSessionBackend。未盖戳且无 SDK 线索时，须有归属明确的 v4 头才识别。
  if (meta.agentBackend !== undefined && meta.agentBackend !== 'pi' && meta.agentBackend !== 'opencode') return;
  if (!meta.agentBackend && meta.sdkSessionId && meta.sdkSessionId !== meta.id) return;
  let confirmed = meta.agentBackend === 'pi' || meta.agentBackend === 'opencode' ||
    (typeof meta.id === 'string' && meta.sdkSessionId === meta.id);
  let sourceFingerprint: string | undefined;
  try {
    reader.check();
    if (!safeSegment(meta.id)) invalid();
    const id = meta.id.replace(/[^A-Za-z0-9_-]/g, '_');
    const found = await locateMirror(reader, id);
    if (!found) return confirmed ? { state: 'missing' } : undefined;
    const raw = await reader.read(found.path);
    sourceFingerprint = digest(raw);
    const input = rows(reader, raw, 'v4');
    const first = input.next();
    if (first.done) invalid();
    const cwd = checkHeader(first.value, id, meta.id, found.directory);
    confirmed = true;
    const lines = matchHistory(reader, archive, mainBranch(input));
    // 没有能带入的用户正文时，预检和正式归档都不得宣称可以原生接续。
    if (!lines?.some(line => line.role === 'user' && cleanLegacyContinuationText(line.text)))
      return { state: 'mismatch', sourceFingerprint };
    return { state: 'ready', lines, cwd, sourceFingerprint };
  } catch (error) {
    const reason = safeReason(error);
    if (reason === 'CANCELLED' || reason === 'SOURCE_CHANGED' || reason === 'LIMIT_EXCEEDED') throw error;
    if (!confirmed) return;
    if (reason === 'MISSING_FILE') return { state: 'missing' };
    return { state: 'invalid', sourceFingerprint };
  }
}
