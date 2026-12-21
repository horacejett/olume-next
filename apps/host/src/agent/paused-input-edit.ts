// OLUME 适配自 makecindy/cindy v0.1.198（Copyright 2026 XD Inc.，Apache-2.0）。
// Host assembly/maker-input-edit.ts、agent/input-queue.mjs 的本机 moveLocal 与 mergeLocal，
// 以及桌面 inputQueueEditCore、agent-input-coordinator、manualQueueMergeCore 的纯文本路径。
import { isDeepStrictEqual } from 'node:util';
import { requireObject, throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';
import {
  normalizeAgentInputClearBoundaryMs, type AgentInputQueuedMessage,
} from '../../../desktop/src/shared/agentInputQueue.js';

export interface PausedInput extends AgentInputQueuedMessage {
  held?: true;
}

// maker-shared/messageSource.ts、queue.ts。旧编号仍可编辑，新的锚点与暂缓必须能定向识别。
const MAX_SOURCE_MESSAGE_CLIENT_ID_LENGTH = 256;

export function sanitizeSourceMessageClientId(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_SOURCE_MESSAGE_CLIENT_ID_LENGTH) return undefined;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code <= 0x20 || code === 0x7f || code === 0x2028 || code === 0x2029) return undefined;
  }
  return trimmed;
}

type QueueMoveAnchor = { beforeClientId: string } | { afterClientId: string };

const QUEUE_MOVE_ANCHOR_STALE = 'QUEUE_MOVE_ANCHOR_STALE';

function validQueueMoveAnchorId(value: unknown): string | undefined {
  const id = sanitizeSourceMessageClientId(value);
  return id && id === value ? id : undefined;
}

function readQueueMoveAnchor(opts: Record<string, unknown>): QueueMoveAnchor | 'invalid' | undefined {
  const hasBefore = Object.hasOwn(opts, 'beforeClientId') && opts.beforeClientId !== undefined;
  const hasAfter = Object.hasOwn(opts, 'afterClientId') && opts.afterClientId !== undefined;
  if (!hasBefore && !hasAfter) return undefined;
  if (hasBefore && hasAfter) return 'invalid';
  const value = hasBefore ? opts.beforeClientId : opts.afterClientId;
  const id = validQueueMoveAnchorId(value);
  if (!id) return 'invalid';
  return hasBefore ? { beforeClientId: id } : { afterClientId: id };
}

function requireQueueMoveIndex(index: unknown): number {
  if (typeof index !== 'number' || !Number.isFinite(index)) throwIpcError('INVALID_PARAMS', 'targetIndex required');
  return index;
}

function readQueueMove(session: unknown, client: unknown, targetIndex: unknown) {
  const index = requireQueueMoveIndex(targetIndex);
  if (typeof session !== 'string' || !session.length) throwIpcError('INVALID_PARAMS', 'sessionId required');
  if (typeof client !== 'string' || !client.length) throwIpcError('INVALID_PARAMS', 'clientId required');
  return { sessionId: session, clientId: client, index };
}

function readQueueMerge(session: unknown, ids: unknown) {
  if (typeof session !== 'string' || !session.length) throwIpcError('INVALID_PARAMS', 'sessionId required');
  if (!Array.isArray(ids) || ids.length < 2) throwIpcError('INVALID_PARAMS', 'Expected adjacent queue items');
  const seen = new Set<string>();
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index];
    if (!Object.hasOwn(ids, index) || typeof id !== 'string' || !id || seen.has(id)) {
      throwIpcError('INVALID_PARAMS', 'Expected distinct client IDs');
    }
    seen.add(id);
  }
  return { sessionId: session, clientIds: [...seen] };
}

export function readEditOptions(
  options: unknown, current: number | null, allowed: string[] = [],
): Record<string, unknown> {
  if (options === undefined) return {};
  const opts = requireObject(options, 'options');
  if (Array.isArray(opts) || Object.keys(opts).some(key => key !== 'expectedClearBoundaryMs' && !allowed.includes(key))) {
    throwIpcError('INVALID_PARAMS', '不支持的本机队列选项');
  }
  if (!Object.hasOwn(opts, 'expectedClearBoundaryMs')) return opts;
  const expected = normalizeAgentInputClearBoundaryMs(opts.expectedClearBoundaryMs);
  if (expected === undefined) throwIpcError('INVALID_PARAMS', '无效的清除时间');
  if (expected !== current) {
    throwIpcError('PRECONDITION_FAILED',
      `REMOTE_OPTIMISTIC_INPUT_CLEARED: expectedClearBoundaryMs=${expected ?? 'null'}; currentClearBoundaryMs=${current ?? 'null'}`);
  }
  return opts;
}

// 原生本机 IPC 仅接收清除时间，REST 还可用锚点指定当前队列中的相邻输入。
export function moveQueuedInput(items: PausedInput[], args: unknown[], clearBoundaryMs: number | null) {
  const { clientId, index } = readQueueMove(args[0], args[1], args[2]);
  const opts = readEditOptions(args[3], clearBoundaryMs, ['beforeClientId', 'afterClientId']);
  const anchor = readQueueMoveAnchor(opts);
  if (anchor === 'invalid') throwIpcError('INVALID_PARAMS', '需要唯一的相邻输入编号');
  let targetIndex = index;
  const fromIndex = items.findIndex((q) => q.clientId === clientId);
  if (fromIndex < 0) return false;
  if (anchor) {
    const before = 'beforeClientId' in anchor;
    const anchorId = before ? anchor.beforeClientId : anchor.afterClientId;
    const anchorIndex = items.findIndex((q) => q.clientId === anchorId);
    if (anchorIndex === fromIndex) throwIpcError('INVALID_PARAMS', 'a queued input cannot be anchored to itself');
    if (anchorIndex < 0) {
      throwIpcError('PRECONDITION_FAILED', `${QUEUE_MOVE_ANCHOR_STALE}: ${anchorId} is no longer queued`);
    }
    targetIndex = before ? anchorIndex : anchorIndex + 1;
  }
  let insertIndex = Math.max(0, Math.min(targetIndex, items.length));
  if (fromIndex < insertIndex) insertIndex -= 1;
  if (fromIndex === insertIndex) return false;
  const [entry] = items.splice(fromIndex, 1);
  if (!entry) return false;
  items.splice(insertIndex, 0, entry);
  return true;
}

// 仅对通过 isPlainInput 的已暂停对话操作，附件、来源、私有指令等在快照读取时已拒绝。
// 保留 shared/manualQueueMerge 和 queuedTurnBatch 中影响纯文本执行的所有匹配条件。
function canManuallyMergePair(first: PausedInput, item: PausedInput) {
  return !item.held && !item.chatMessage.slashCommandRanges?.length && !item.text.trimStart().startsWith('/')
    && first.model === item.model && first.effort === item.effort
    && first.permissionMode === item.permissionMode && first.workingDir === item.workingDir
    && JSON.stringify(first.createOpts) === JSON.stringify(item.createOpts)
    && isDeepStrictEqual(first.createOpts, item.createOpts);
}

export function mergeLocal(items: PausedInput[], args: unknown[], clearBoundaryMs: number | null) {
  const { clientIds } = readQueueMerge(args[0], args[1]);
  readEditOptions(args[2], clearBoundaryMs);
  const firstIndex = items.findIndex(item => item.clientId === clientIds[0]);
  const first = items[firstIndex];
  if (!first || clientIds.some((id, offset) => items[firstIndex + offset]?.clientId !== id)) {
    throwIpcError('PRECONDITION_FAILED', '只可按当前队列顺序合并连续输入');
  }
  const targets = items.slice(firstIndex, firstIndex + clientIds.length);
  if (targets.some(item => !canManuallyMergePair(first, item))) {
    throwIpcError('PRECONDITION_FAILED', '暂缓、命令或不同执行配置的输入不能合并');
  }
  // 不含附件，按旧版可读的纯文本记录落盘，保留首条输入的编号与接收时间。
  const text = targets.map(item => item.text).join('\n\n');
  items.splice(firstIndex, targets.length, {
    ...first, text, persistedContent: text, chatMessage: { ...first.chatMessage, content: text },
  });
}
