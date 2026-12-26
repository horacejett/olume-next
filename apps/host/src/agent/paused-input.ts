// OLUME 修改自 Cindy v0.1.192、v0.1.198（Copyright 2026 XD Inc.，Apache-2.0）Host agent/input-queue.mjs、桌面
// agentInputQueueSnapshots.ts 和 agent-input-coordinator.ts。仅处理隔离库中用户主动排队的纯文本。
import { and, eq, inArray } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { agentInputQueueSnapshots, messages, sessions } from '../../../desktop/src/main/localDb/schema.js';
import { MAKER_INVOKE } from '../../../desktop/src/main/maker-ipc/channels.js';
import { requireObject, requireString, throwIpcError } from '../../../desktop/src/main/utils/ipcValidate.js';
import {
  sanitizeQueuedMessageForPersistence, updateQueuedMessageText, type AgentInputQueuedMessage,
} from '../../../desktop/src/shared/agentInputQueue.js';
import { isSyntheticTriggerText } from '../../../desktop/src/shared/interruptedTurn.js';
import {
  mergeLocal, moveQueuedInput, readEditOptions, sanitizeSourceMessageClientId, type PausedInput,
} from './paused-input-edit.js';

// 对应 v0.1.198 的本机暂缓与合并操作，仅供已鉴权的本机隔离入口使用。
export const INPUT_SET_HOLD = 'maker:input:set-hold';
export const INPUT_MERGE = 'maker:input:merge';

const MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;
const QUEUE_USER_PAUSED = { type: 'queue-user-paused', version: 1 } as const;

// 上游 maker-shared 的 queue.ts、interaction.ts、syntheticTrigger.ts。
// 当前共享包还没有这两个判据，先在 Host 普通对话入口排除保留编号。
function isHiddenPendingQueueClientId(clientId: string) {
  return clientId.startsWith('question-reply:answered:') || clientId.startsWith('remote-exec-bg:');
}

function clientIdOf(value: unknown) {
  const id = requireString(value, 'clientId');
  if (isHiddenPendingQueueClientId(id)) throwIpcError('INVALID_PARAMS', '不能使用系统输入编号');
  return id;
}

function userText(value: unknown) {
  const text = requireString(value, 'text');
  if (isSyntheticTriggerText(text)) throwIpcError('INVALID_PARAMS', '仅支持用户输入的纯文本');
  return text;
}

function isQueueUserPausedSnapshotMarker(value: unknown): boolean {
  return !!value && typeof value === 'object'
    && Object.keys(value).length === 2
    && (value as typeof QUEUE_USER_PAUSED).type === QUEUE_USER_PAUSED.type
    && (value as typeof QUEUE_USER_PAUSED).version === 1;
}

function isRestorableQueuedMessage(value: unknown): value is PausedInput {
  if (!value || typeof value !== 'object') return false;
  const msg = value as AgentInputQueuedMessage;
  return (
    (!('held' in value) || value.held === true) &&
    typeof msg.clientId === 'string' && msg.clientId.length > 0 &&
    typeof msg.text === 'string' &&
    typeof msg.persistedContent === 'string' &&
    !!msg.chatMessage && typeof msg.chatMessage === 'object' &&
    !!msg.createOpts && typeof msg.createOpts === 'object' &&
    (msg.createOpts.agentKind === 'claude-code' ||
      msg.createOpts.agentKind === 'codex' ||
      msg.createOpts.agentKind === 'pi')
  );
}

function stampHostAcceptedAt(
  item: AgentInputQueuedMessage,
  clearBoundaryMs: number | null,
): AgentInputQueuedMessage {
  const minimumPostClearAt = clearBoundaryMs === null ? 0 : clearBoundaryMs + 1;
  return { ...item, hostAcceptedAtMs: Math.max(Date.now(), minimumPostClearAt) };
}

// 隔离 CLI 只处理普通对话。带有插件来源、附件、静默指令等其他语义的快照留给原宿主。
const plainFields = new Set([
  'clientId', 'text', 'persistedContent', 'chatMessage', 'createOpts', 'hostAcceptedAtMs',
  'model', 'workingDir', 'effort', 'permissionMode', 'held',
]);
const chatFields = new Set(['clientId', 'role', 'content', 'createdAt', 'isStreaming', 'slashCommandRanges']);

function isPlainInput(item: AgentInputQueuedMessage) {
  const { clientId, text, chatMessage } = item;
  return !!clientId.trim() && !isHiddenPendingQueueClientId(clientId)
    && !!text.trim() && !isSyntheticTriggerText(text)
    && chatMessage.role === 'user' && chatMessage.clientId === clientId && chatMessage.content === text
    && Object.keys(item).every(key => plainFields.has(key))
    && Object.keys(chatMessage).every(key => chatFields.has(key));
}

function readQueue(db: BetterSQLite3Database, sessionId: string) {
  const row = db.select({ payload: agentInputQueueSnapshots.payload }).from(agentInputQueueSnapshots)
    .where(eq(agentInputQueueSnapshots.sessionId, sessionId)).get();
  if (!row) return [];
  // 不修复、不覆盖其他版本或损坏的队列。独立入口必须识别所有记录和暂停标记。
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.payload);
  } catch {
    throwIpcError('PRECONDITION_FAILED', '任务队列快照损坏');
  }
  if (!Array.isArray(parsed) || parsed.length < 2 || parsed.filter(isQueueUserPausedSnapshotMarker).length !== 1) {
    throwIpcError('PRECONDITION_FAILED', '无法确认队列已暂停');
  }
  const items = parsed.filter(isRestorableQueuedMessage);
  if (items.length + 1 !== parsed.length || !items.every(isPlainInput)) {
    throwIpcError('PRECONDITION_FAILED', '队列包含不支持的记录');
  }
  if (new Set(items.map(item => item.clientId)).size !== items.length) {
    throwIpcError('PRECONDITION_FAILED', '队列包含重复编号');
  }
  return items;
}

// v0.1.198 localDb/agentInputQueueSnapshots.ts 的普通消息分支。按批查询以免触及 SQL 参数上限。
function getPersistedInputClientIds(db: BetterSQLite3Database, sessionId: string, clientIds: string[]) {
  const persisted = new Set<string>();
  const batchSize = 900;
  for (let start = 0; start < clientIds.length; start += batchSize) {
    const ids = clientIds.slice(start, start + batchSize);
    const rows = db.select({ clientId: messages.clientId }).from(messages)
      .where(and(eq(messages.sessionId, sessionId), inArray(messages.clientId, ids))).all();
    for (const row of rows) persisted.add(row.clientId);
  }
  return persisted;
}

// agent-input-coordinator.ts 的恢复顺序。旧快照可能晚于清空或录入消息才落盘。
// 纯读不写回，下一次成功修改时随原有事务提交筛选后的队列。
function restoreQueue(db: BetterSQLite3Database, sessionId: string) {
  const session = db.select({ clearBoundaryMs: sessions.clearedAt }).from(sessions)
    .where(eq(sessions.id, sessionId)).get();
  if (!session) throwIpcError('NOT_FOUND', '任务不存在');
  const { clearBoundaryMs } = session;
  if (clearBoundaryMs !== null && (!Number.isFinite(clearBoundaryMs) || clearBoundaryMs < 0)) {
    throwIpcError('PRECONDITION_FAILED', '无法确认对话清除时间');
  }
  const snapshot = readQueue(db, sessionId);
  const persisted = getPersistedInputClientIds(db, sessionId, snapshot.map(item => item.clientId));
  const items = snapshot.filter(item => {
    if (persisted.has(item.clientId)) return false;
    if (clearBoundaryMs === null) return true;
    const accepted = item.hostAcceptedAtMs;
    return typeof accepted === 'number' && Number.isFinite(accepted) && accepted > clearBoundaryMs;
  });
  return { items, clearBoundaryMs };
}

function persist(db: BetterSQLite3Database, sessionId: string, items: AgentInputQueuedMessage[]) {
  if (!items.length) {
    db.delete(agentInputQueueSnapshots).where(eq(agentInputQueueSnapshots.sessionId, sessionId)).run();
    return;
  }
  const records = items.map(item => sanitizeQueuedMessageForPersistence(item));
  const payload = JSON.stringify([...records, QUEUE_USER_PAUSED]);
  if (payload.length > MAX_PAYLOAD_BYTES) throwIpcError('INVALID_PARAMS', '输入队列快照超过 16 MB');
  const now = Date.now();
  db.insert(agentInputQueueSnapshots)
    .values({ sessionId, payload, updatedAt: now })
    .onConflictDoUpdate({
      target: agentInputQueueSnapshots.sessionId,
      set: { payload, updatedAt: now },
    }).run();
}

function queuedInput(db: BetterSQLite3Database, sessionId: string, clientId: string, text: string) {
  const row = db.select({
    workingDir: sessions.workingDir, model: sessions.model, effort: sessions.effort,
    permissionMode: sessions.permissionMode, clearedAt: sessions.clearedAt,
    fastMode: sessions.fastMode, planMode: sessions.planModeEnabled,
  }).from(sessions).where(eq(sessions.id, sessionId)).get();
  if (!row?.workingDir) throwIpcError('NOT_FOUND', '任务目录不存在');
  const { model, workingDir, effort, permissionMode } = row;
  const createOpts = {
    agentKind: 'claude-code' as const, model, workingDir, effort, permissionMode,
    fastMode: row.fastMode, planMode: row.planMode,
  };
  return stampHostAcceptedAt({
    clientId, text, persistedContent: text, createOpts, model, workingDir, effort, permissionMode,
    chatMessage: { clientId, role: 'user', content: text },
  }, row.clearedAt);
}

// v0.1.198 maker-shared/messageSource.ts、queue.ts 和 inputQueueEditCore.ts。
// 保留原有入队编号兼容性，新暂缓和定向解除统一校验编号，非法目标不能退化为全部解除。
function holdTarget(value: unknown) {
  const id = sanitizeSourceMessageClientId(value);
  if (!id || id !== value || isHiddenPendingQueueClientId(id)) {
    throwIpcError('INVALID_PARAMS', '需要可单独解除暂缓的输入编号');
  }
  return id;
}

function setHold(items: PausedInput[], clientId: unknown, raw: unknown, clearBoundaryMs: number | null) {
  const options = readEditOptions(raw, clearBoundaryMs, clientId === null ? ['releaseClientId'] : []);

  // 移植 agent-input-coordinator 的 hold / releaseHold，仅变更标记，不启动派发。
  if (clientId !== null) {
    const id = holdTarget(clientId);
    const target = items.find(item => item.clientId === id);
    if (!target || target.held === true) return false;
    target.held = true;
    return true;
  }
  let target: PausedInput | undefined;
  if (Object.hasOwn(options, 'releaseClientId')) {
    const id = holdTarget(options.releaseClientId);
    target = items.find(item => item.clientId === id);
    if (target?.held !== true) return false;
  }
  let cleared = false;
  for (const item of target ? [target] : items) {
    if (item.held !== true) continue;
    delete item.held;
    cleared = true;
  }
  return cleared;
}

// 沿用任务服务的写事务，任何输入变化都不能启动模型。
export function dispatchPausedInput(
  db: BetterSQLite3Database, session: { id: string; status: string }, channel: string, args: unknown[],
  notePersisted: (sessionId: string) => void,
) {
  const { id } = session;
  const { items, clearBoundaryMs } = restoreQueue(db, id);
  function projection() {
    // 未清除的对话保持旧投影。只有暂缓操作声明单条暂缓能力。
    return {
      sessionId: id, queuePaused: true, turnInProgress: false,
      ...(clearBoundaryMs !== null && { clearBoundaryMs }),
      ...(channel === INPUT_SET_HOLD && items.length ? { queueHoldPerMessage: true } : {}),
      pendingQueue: items.map(({ clientId, text, held }) => ({ clientId, text, ...(held ? { held } : {}) })),
    };
  }
  if (channel === MAKER_INVOKE.INPUT_GET_PROJECTION) return projection();
  if (session.status !== 'active') throwIpcError('PRECONDITION_FAILED', '请先恢复已归档的对话');
  if (channel === INPUT_SET_HOLD) {
    if (!setHold(items, args[1], args[2], clearBoundaryMs)) return projection();
  } else if (channel === MAKER_INVOKE.INPUT_MOVE) {
    if (!moveQueuedInput(items, args, clearBoundaryMs)) return projection();
  } else if (channel === INPUT_MERGE) {
    mergeLocal(items, args, clearBoundaryMs);
  } else if (channel === MAKER_INVOKE.INPUT_ENQUEUE) {
    readEditOptions(args[2], clearBoundaryMs);
    const item = requireObject(args[1]);
    if (Object.keys(item).some(key => key !== 'clientId' && key !== 'text')) {
      throwIpcError('INVALID_PARAMS', '仅支持用户输入的纯文本');
    }
    const clientId = clientIdOf(item.clientId);
    const text = userText(item.text);
    if (items.some(row => row.clientId === clientId)
      || getPersistedInputClientIds(db, id, [clientId]).has(clientId)) return projection();
    items.push(queuedInput(db, id, clientId, text));
  } else {
    readEditOptions(channel === MAKER_INVOKE.INPUT_UPDATE_TEXT ? args[3] : args[2], clearBoundaryMs);
    const clientId = clientIdOf(args[1]);
    const index = items.findIndex(row => row.clientId === clientId);
    if (index < 0) throwIpcError('NOT_FOUND', '找不到待处理输入');
    if (channel === MAKER_INVOKE.INPUT_REMOVE) items.splice(index, 1);
    else if (channel === MAKER_INVOKE.INPUT_UPDATE_TEXT) {
      // 输入和引用都只作为文本，避免把 JSON 正文或链接解析为附件和跨设备上下文。
      const text = userText(args[2]);
      items[index] = { ...updateQueuedMessageText(items[index], text, []), persistedContent: text };
    } else throwIpcError('PERMISSION_DENIED', '不支持此队列操作');
  }
  persist(db, id, items);
  notePersisted(id);
  return projection();
}
