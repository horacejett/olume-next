import type { LegacyAgentCandidate, ScanLimits } from '../../shared/legacyOlumeImport.js';
import type { AgentSegment, ChatMessage } from './history.js';
import { hasStoredTruncation } from './records.js';
import { ReadFailure, record } from './reader.js';

type Segment = ChatMessage | AgentSegment;
const metadataTypes = new Set([
  'system',
  'result',
  'tool_progress',
  'tool_use_summary',
  'prompt_suggestion',
]);
const eventTypes = new Set([
  'text_delta',
  'text_complete',
  'task_backgrounded',
  'task_started',
  'task_progress',
  'task_notification',
  'thinking_tokens',
  'shell_backgrounded',
  'shell_killed',
  'tool_use_summary',
  'complete',
  'run_resumed',
  'error',
  'typed_error',
  'retrying',
  'retry_attempt',
  'retry_cleared',
  'retry_failed',
  'usage_update',
]);
export function timestamp(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0 && Number(value) <= 8.64e15;
}
function string(value: unknown): string {
  if (typeof value !== 'string') throw new ReadFailure('INVALID_RECORD');
  return value;
}
function identifier(value: unknown): string {
  const result = string(value);
  if (!result || result.length > 1024) throw new ReadFailure('INVALID_RECORD');
  return result;
}

/** 仅生成既有消息的展示数据。任何未知活动类型都不会成为可执行请求或被静默丢弃。 */
export class AgentArchiveRecords {
  readonly messages: Segment[] = [];
  interrupted = false;
  hasChildren = false;
  private readonly calls = new Map<string, { id: string; resolved: boolean }>();
  private readonly ids = new Set<string>();
  private time: number;
  constructor(
    createdAt: number,
    private readonly candidate: LegacyAgentCandidate,
    private readonly limits: ScanLimits,
    private readonly pi = false,
  ) {
    this.time = createdAt;
  }

  note(label: string, value: unknown): ChatMessage {
    this.candidate.events++;
    return this.add({
      role: 'assistant',
      text: `[OLume Agent archive · ${label}]\n${JSON.stringify(value, null, 2)}`,
    });
  }
  private add<T extends Omit<Segment, 'createdAt' | 'attachments'>>(
    message: T,
  ): T & { createdAt: number; attachments: ChatMessage['attachments'] } {
    if (this.messages.length >= this.limits.maxItems) throw new ReadFailure('LIMIT_EXCEEDED');
    const result = { ...message, createdAt: this.time, attachments: [] };
    this.messages.push(result as Segment);
    return result;
  }
  private text(role: ChatMessage['role'], value: unknown): void {
    const body = string(value);
    if (/<(?:attached_files|quoted_file)\b/.test(body)) this.warn('EXTERNAL_PATH_NOT_READ');
    this.add({ role, text: body });
  }
  private warn(reason: LegacyAgentCandidate['reasons'][number]): void {
    if (!this.candidate.reasons.includes(reason)) this.candidate.reasons.push(reason);
  }
  private tool(id: unknown, name: unknown, input: unknown): void {
    const sourceId = identifier(id);
    const toolName = identifier(name);
    if (!record(input)) throw new ReadFailure('INVALID_RECORD');
    if (this.calls.has(sourceId)) throw new ReadFailure('AGENT_TOOL_SEQUENCE');
    // 自造本地配对 ID，不让来源 UUID/工具名触发任务、权限、MCP 或文件操作的特例。
    const localId = `archive-tool-${this.calls.size + 1}`;
    this.calls.set(sourceId, { id: localId, resolved: false });
    this.candidate.tools++;
    this.add({
      role: 'tool_use',
      text: '',
      toolUseId: localId,
      toolName: `legacy:${toolName}`,
      input,
    });
  }
  private result(id: unknown, content: unknown, isError: unknown): void {
    const call = this.calls.get(identifier(id));
    if (!call || call.resolved) throw new ReadFailure('AGENT_TOOL_SEQUENCE');
    if (isError !== undefined && typeof isError !== 'boolean')
      throw new ReadFailure('INVALID_RECORD');
    if (content !== undefined && typeof content !== 'string' && !Array.isArray(content))
      throw new ReadFailure('UNSUPPORTED_MESSAGE');
    if (
      Array.isArray(content) &&
      content.some(
        (block) => !record(block) || block.type !== 'text' || typeof block.text !== 'string',
      )
    )
      throw new ReadFailure('AGENT_ATTACHMENT_UNVERIFIED');
    call.resolved = true;
    // 固定前缀让旧 xdt_* JSON 只能按文本展开，不能被现有媒体/插件卡片解析器激活。
    this.add({
      role: 'tool_result',
      toolUseId: call.id,
      text: `[OLume Agent archive · tool_result · is_error=${isError === true}]\n${typeof content === 'string' ? content : JSON.stringify(content ?? null, null, 2)}`,
    });
  }
  private block(value: unknown, role: 'user' | 'assistant'): void {
    if (!record(value)) throw new ReadFailure('INVALID_RECORD');
    switch (value.type) {
      case 'text':
        this.text(role, value.text);
        return;
      case 'thinking':
      case 'redacted_thinking':
        if (role !== 'assistant') throw new ReadFailure('UNSUPPORTED_MESSAGE');
        this.candidate.thinking++;
        this.add({
          role: 'thinking',
          text: value.type === 'thinking' ? string(value.thinking) : '',
          isRedacted: value.type === 'redacted_thinking',
        });
        if (value.type === 'redacted_thinking') string(value.data);
        return;
      case 'tool_use':
        if (role !== 'assistant') throw new ReadFailure('UNSUPPORTED_MESSAGE');
        this.tool(value.id, value.name, value.input);
        return;
      case 'tool_result':
        if (role !== 'user') throw new ReadFailure('UNSUPPORTED_MESSAGE');
        if (value._olumeComputerUseImages !== undefined) {
          if (!this.pi) throw new ReadFailure('AGENT_ATTACHMENT_UNVERIFIED');
          this.warn('AGENT_ATTACHMENT_UNVERIFIED');
          this.note('tool image omitted', true);
        }
        this.result(value.tool_use_id, value.content, value.is_error);
        return;
      case 'image':
        if (!this.pi) throw new ReadFailure('AGENT_ATTACHMENT_UNVERIFIED');
        this.warn('AGENT_ATTACHMENT_UNVERIFIED');
        this.note('inline image omitted', true);
        return;
      default:
        throw new ReadFailure('UNSUPPORTED_MESSAGE');
    }
  }
  private event(value: unknown): void {
    if (!record(value) || typeof value.type !== 'string') throw new ReadFailure('INVALID_RECORD');
    if (value.parentToolUseId) throw new ReadFailure('AGENT_CONTEXT_REVIEW_REQUIRED');
    if (value.type === 'tool_start') this.tool(value.toolUseId, value.toolName, value.input);
    else if (value.type === 'tool_result') {
      if (value.imageAttachments !== undefined)
        throw new ReadFailure('AGENT_ATTACHMENT_UNVERIFIED');
      this.result(value.toolUseId, value.result, value.isError);
    } else if (eventTypes.has(value.type)) this.note(`legacy event: ${value.type}`, value);
    else throw new ReadFailure('UNSUPPORTED_MESSAGE');
  }
  append(value: unknown): void {
    if (!record(value)) throw new ReadFailure('INVALID_RECORD');
    if (hasStoredTruncation(value)) throw new ReadFailure('TRUNCATED_HISTORY');
    if (value.isReplay || value.isSynthetic ||
        (!this.pi && (value._partial || value.parent_tool_use_id)))
      throw new ReadFailure('AGENT_CONTEXT_REVIEW_REQUIRED');
    const rawTime = value._createdAt ?? value.createdAt;
    if (rawTime !== undefined && !timestamp(rawTime)) throw new ReadFailure('INVALID_RECORD');
    if (rawTime === undefined || Number(rawTime) < this.time)
      this.warn('AGENT_TIMELINE_NORMALIZED');
    this.time = Math.max(this.time, Number(rawTime ?? this.time));
    // 子任务、半截回复和异常不接入父任务的消息/工具序列。原记录仍在只读 JSONL。
    if (this.pi && (value.parent_tool_use_id || value._partial || (value.type === 'assistant' && value.error))) {
      this.hasChildren ||= Boolean(value.parent_tool_use_id);
      this.interrupted ||= Boolean(value._partial || value.error);
      this.warn('AGENT_CONTEXT_REVIEW_REQUIRED');
      this.note(value.parent_tool_use_id ? 'subtask record' : 'interrupted response', { type: value.type });
      return;
    }
    const id = value.uuid ?? value.id;
    if (id !== undefined) {
      const key = identifier(id);
      if (this.ids.has(key)) throw new ReadFailure('DUPLICATE_ID');
      this.ids.add(key);
    }
    if (value.type !== undefined && value.role !== undefined)
      throw new ReadFailure('INVALID_RECORD');
    if (value.type === undefined) {
      identifier(value.id);
      string(value.content);
      if (!timestamp(value.createdAt)) throw new ReadFailure('INVALID_RECORD');
      if (!['user', 'assistant', 'tool', 'status'].includes(String(value.role)))
        throw new ReadFailure('UNSUPPORTED_MESSAGE');
      if (value.role === 'user' || value.role === 'assistant') this.text(value.role, value.content);
      else this.note(`legacy ${value.role}`, value);
      if (value.events !== undefined) {
        if (!Array.isArray(value.events)) throw new ReadFailure('INVALID_RECORD');
        for (const event of value.events) this.event(event);
      }
      return;
    }
    if (metadataTypes.has(String(value.type))) {
      this.note(
        `${value.type}${typeof value.subtype === 'string' ? `:${value.subtype}` : ''}`,
        value,
      );
      return;
    }
    if (value.type !== 'user' && value.type !== 'assistant')
      throw new ReadFailure('UNSUPPORTED_MESSAGE');
    if (!record(value.message)) throw new ReadFailure('INVALID_RECORD');
    const content = value.message.content;
    if (typeof content === 'string') this.text(value.type, content);
    else if (Array.isArray(content)) for (const block of content) this.block(block, value.type);
    else throw new ReadFailure('INVALID_RECORD');
    if (value.error !== undefined) this.note('assistant error', value.error);
  }
  finish(): void {
    for (const call of this.calls.values()) {
      if (call.resolved) continue;
      if (!this.pi) throw new ReadFailure('AGENT_TOOL_SEQUENCE');
      this.interrupted = true;
      this.warn('AGENT_TOOL_SEQUENCE');
      // 仅给历史展示行配对，不能让新版等待旧工具的回复或请求继续执行。
      this.add({
        role: 'tool_result', toolUseId: call.id,
        text: '[OLume Agent archive · 工具已中断，未恢复执行]',
      });
    }
    if (!this.messages.length) throw new ReadFailure('EMPTY_HISTORY');
  }
}
