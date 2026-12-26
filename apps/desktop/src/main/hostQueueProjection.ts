// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 的 makerChatStore.buildQueuedMessage、
// agent-input-coordinator.toProjection 及 toProjectedItem。隔离 Host 仅持久化暂停的普通文本。
import { normalizeAgentInputClearBoundaryMs, type AgentInputProjection, type AgentInputQueuedMessage } from '../shared/agentInputQueue.js';
import { isSyntheticTriggerText } from '../shared/interruptedTurn.js';
import { MAKER_INVOKE } from './maker-ipc/channels.js';
import { RECOVERY_CHECKPOINT_MARKER } from './maker-ipc/recoveryCoordinator.js';
import { throwIpcError } from './utils/ipcValidate.js';

const queueChannels = new Set<string>([
  MAKER_INVOKE.INPUT_GET_PROJECTION, MAKER_INVOKE.INPUT_ENQUEUE, MAKER_INVOKE.INPUT_REMOVE,
  MAKER_INVOKE.INPUT_MOVE, MAKER_INVOKE.INPUT_UPDATE_TEXT, 'maker:input:merge', 'maker:input:set-hold',
]);

function unsupported(): never {
  throwIpcError('UNSUPPORTED_CAPABILITY', '独立 Host 仅支持已暂停的普通文本队列');
}

function fields(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) unsupported();
  const record = value as Record<string, unknown>;
  for (const key of Reflect.ownKeys(record)) {
    if (typeof key !== 'string' || (!keys.includes(key) && record[key] !== undefined)) unsupported();
  }
  return record;
}

function plainText({ clientId, text }: Record<string, unknown>) {
  if (typeof clientId !== 'string' || !clientId.trim()
    || clientId.startsWith('question-reply:answered:') || clientId.startsWith('remote-exec-bg:')
    || typeof text !== 'string' || !text.trim() || isSyntheticTriggerText(text.trimStart())
    || text.includes(RECOVERY_CHECKPOINT_MARKER)) unsupported();
  return { clientId, text };
}

function hasNoItems(value: unknown): boolean {
  return value === undefined || (Array.isArray(value) && value.length === 0);
}

// 兼容 stringifyUserContent 的无附件编码。不能把正文以外的引用或附件静默丢掉。
function checkPersistedContent(value: unknown, text: string) {
  if (value === undefined || value === text) return;
  if (typeof value !== 'string') unsupported();
  let parsed: unknown;
  try { parsed = JSON.parse(value); } catch { unsupported(); }
  const body = fields(parsed, ['text', 'images', 'files', 'slashCommandRanges']);
  if (body.text !== text || !hasNoItems(body.images) || !hasNoItems(body.files)
    || !hasNoItems(body.slashCommandRanges)) unsupported();
}

export function toHostQueueArgs(channel: string, args: unknown[]): unknown[] {
  if (!queueChannels.has(channel)) unsupported();
  if (channel !== MAKER_INVOKE.INPUT_ENQUEUE) return args;

  const [sessionId, input, options] = args;
  if (args.length > 3) unsupported();
  if (options !== undefined) {
    // sendAtMs 会修改会话最近发送时间，当前 Host 没有相应写入，不能忽略。
    const opts = fields(options, ['expectedClearBoundaryMs']);
    if (Object.hasOwn(opts, 'expectedClearBoundaryMs')
      && normalizeAgentInputClearBoundaryMs(opts.expectedClearBoundaryMs) === undefined) unsupported();
  }
  const row = fields(input, ['clientId', 'text', 'persistedContent', 'chatMessage', 'files', 'mentions', 'agentReferences']);
  const item = plainText(row);
  if (!hasNoItems(row.files) || !hasNoItems(row.mentions) || !hasNoItems(row.agentReferences)) unsupported();
  checkPersistedContent(row.persistedContent, item.text);
  if (row.chatMessage !== undefined) {
    const chat = fields(row.chatMessage, ['clientId', 'role', 'content', 'isStreaming', 'createdAt', 'slashCommandRanges']);
    if (chat.role !== 'user' || chat.clientId !== item.clientId || chat.content !== item.text
      || (chat.isStreaming !== undefined && chat.isStreaming !== false)
      || (chat.createdAt !== undefined && typeof chat.createdAt !== 'string') || !hasNoItems(chat.slashCommandRanges)) unsupported();
  }
  return options === undefined ? [sessionId, item] : [sessionId, item, options];
}

interface PausedInput extends AgentInputQueuedMessage {
  held?: true;
}

function projectItem(value: unknown): PausedInput {
  const row = fields(value, ['clientId', 'text', 'held']);
  const { clientId, text } = plainText(row);
  if (row.held !== undefined && row.held !== true) unsupported();
  // 对齐 Host queuedInput 的卡片结构。执行参数仅归 Host 所有，视图不合成目录、模型或可用凭据。
  return {
    clientId, text, persistedContent: text,
    ...(row.held === true && { held: true }),
    chatMessage: { clientId, role: 'user', content: text, isStreaming: false },
    model: '', effort: '', permissionMode: '', workingDir: '',
    createOpts: { agentKind: 'claude-code', model: '', workingDir: '' },
  };
}

export function projectHostQueue(channel: string, args: unknown[], reply: unknown): AgentInputProjection {
  if (!queueChannels.has(channel)) unsupported();
  const body = fields(reply, ['sessionId', 'pendingQueue', 'queuePaused', 'turnInProgress', 'clearBoundaryMs', 'queueHoldPerMessage']);
  const { sessionId, pendingQueue, queueHoldPerMessage } = body;
  if (typeof sessionId !== 'string' || !sessionId.trim() || sessionId !== args[0]
    || body.queuePaused !== true || body.turnInProgress !== false || !Array.isArray(pendingQueue)
    || (queueHoldPerMessage !== undefined && queueHoldPerMessage !== true)) unsupported();
  const clearBoundaryMs = normalizeAgentInputClearBoundaryMs(body.clearBoundaryMs);
  if (Object.hasOwn(body, 'clearBoundaryMs') && clearBoundaryMs === undefined) unsupported();
  const items = Array.from(pendingQueue, projectItem);
  if (new Set(items.map(item => item.clientId)).size !== items.length) unsupported();

  const projection = {
    sessionId, pendingQueue: items, queuePaused: true, turnInProgress: false,
    ...(clearBoundaryMs !== undefined && { clearBoundaryMs }),
    ...(queueHoldPerMessage === true && { queueHoldPerMessage: true }),
    steeringQueueClientIds: [], queueExpanded: false, queueInteractionLocks: [], queueEditLocks: [],
    queueAbortPending: false, continuationInFlightClientId: null, continuationTurnClientId: null,
    error: null, recovery: null, errorRetryText: null, credentialSwitchWait: null, usageLimitWait: null,
  };
  return projection;
}
