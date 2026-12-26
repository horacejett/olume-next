// OLUME 修改自 Cindy v0.1.192 的 device-link.ts、session-reads.ts 与 createUserSession.ts（Apache-2.0）。
// 只在持有写入租约的独立 Host 内构造，复用当前 owner 的连接，禁止选择其他资料或运行模型。
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { and, desc, eq, inArray, isNull, ne, or, type SQL } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { hasPendingSessionInterruption } from '../../../packages/maker-shared/src/sessionActivity.js';
import type { TaskTagRequest } from '../../../packages/maker-shared/src/taskTags.js';
import { fuzzyTitleMatch } from '../../desktop/src/main/localDb/conversationSearch.pure.js';
import { sessionCreateToRow, sessionPatchToRow } from '../../desktop/src/main/localDb/mapper.js';
import { sessions } from '../../desktop/src/main/localDb/schema.js';
import { getSessionInterruptionBootAt } from '../../desktop/src/main/localDb/sessionInterruptionBoot.js';
import { normalizeDbAgentKind } from '../../desktop/src/shared/agentKindConversion.js';
import { SESSION_READ_BATCH_LIMIT } from '../../desktop/src/shared/sessionRead.js';
import { requireObject, requireString, throwIpcError } from '../../desktop/src/main/utils/ipcValidate.js';
import { MAKER_INVOKE } from '../../desktop/src/main/maker-ipc/channels.js';
import { dispatchPausedInput, INPUT_MERGE, INPUT_SET_HOLD } from './agent/paused-input.js';
import { operationId } from './agent/resident-tasks.js';
import { identity } from './agent/wave4/databaseScanGrants.js';
import { readHostCreateSessionOpts } from './create-session-request.js';
import { executeTaskTags, TASK_TAG_CHANNEL } from './task-tags.js';

interface TaskOwner {
  db: Database.Database;
  check(): void;
}

function titleOf(value: unknown) {
  const title = requireString(value, 'title');
  if (title.length > 200) throwIpcError('INVALID_PARAMS', '标题不能超过 200 个字符');
  return title.trim();
}

function taskId(value: unknown) {
  if (typeof value !== 'string' || !operationId.test(value)) throwIpcError('INVALID_PARAMS', '对话任务编号无效');
  return value;
}

function fields(value: unknown, keys: string[]) {
  const body = requireObject(value);
  if (Array.isArray(value) || Object.keys(body).some(key => !keys.includes(key))) {
    throwIpcError('INVALID_PARAMS', '不支持的任务参数');
  }
  return body;
}

// 本机可提供末尾的清空时间选项，daemon 仍只接受原有调用形状。
interface InputCall { arity: number; options?: boolean; localOnly?: boolean }
const inputCalls = new Map<string, InputCall>([
  [MAKER_INVOKE.INPUT_GET_PROJECTION, { arity: 1 }],
  [MAKER_INVOKE.INPUT_ENQUEUE, { arity: 2, options: true }],
  [MAKER_INVOKE.INPUT_REMOVE, { arity: 2, options: true }],
  [MAKER_INVOKE.INPUT_UPDATE_TEXT, { arity: 3, options: true }],
  [INPUT_SET_HOLD, { arity: 3, localOnly: true }],
  [MAKER_INVOKE.INPUT_MOVE, { arity: 3, options: true, localOnly: true }],
  [INPUT_MERGE, { arity: 2, options: true, localOnly: true }],
]);

export function isLocalInputCall(channel: string, args: unknown[]) {
  const call = inputCalls.get(channel);
  return !!call && (call.localOnly || args.length !== call.arity);
}

const summary = {
  id: sessions.id, title: sessions.title, status: sessions.status,
  createdAt: sessions.createdAt, updatedAt: sessions.updatedAt,
};
// v0.1.198 localDb/mapper.sessionToCamel、sessionInterruptionBoot.readBootInterruption。
// 本机隔离入口只读桌面展示所需列。完整投影还含路径、运行参数和消息，不在此入口查询。
const desktopColumns = {
  ...summary, workspaceKind: sessions.workspaceKind, agentKind: sessions.agentKind, source: sessions.source,
  clearedAt: sessions.clearedAt, pinnedAt: sessions.pinnedAt, archivedAt: sessions.archivedAt,
  userSendAt: sessions.userSendAt, lastActivityAt: sessions.lastActivityAt,
  activeTurnStartedAt: sessions.activeTurnStartedAt, lastTurnEndedAt: sessions.lastTurnEndedAt,
};

function msToIso(ms: number | null) {
  return ms === null ? null : new Date(ms).toISOString();
}

function desktopSession(row: Pick<typeof sessions.$inferSelect, keyof typeof desktopColumns>) {
  const session = {
    ...row,
    agentKind: normalizeDbAgentKind(row.agentKind),
    createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(),
    clearedAt: msToIso(row.clearedAt), pinnedAt: msToIso(row.pinnedAt), archivedAt: msToIso(row.archivedAt),
    userSendAt: msToIso(row.userSendAt), lastActivityAt: msToIso(row.lastActivityAt),
  };
  const started = row.activeTurnStartedAt;
  const interrupted = started !== null && started < getSessionInterruptionBootAt()
    && hasPendingSessionInterruption({ ...session, interruptedTurnStartedAt: started });
  return { ...session, interruptedTurnStartedAt: interrupted ? started : null };
}

function listLimit(limit: unknown, fallback: number) {
  return typeof limit === 'number' && Number.isFinite(limit) && limit > 0
    ? Math.min(Math.max(Math.floor(limit), 1), 1000)
    : fallback;
}

const visible = and(
  eq(sessions.workspaceKind, 'dialogue'), eq(sessions.source, 'desktop'), isNull(sessions.hiddenAt),
);

export function createIsolatedTaskService(owner: TaskOwner, root: string, onQueueCommitted?: (sessionId: string) => void) {
  const db = drizzle(owner.db);
  const original = identity(root, true);
  function check() {
    owner.check();
    if (identity(root, true) !== original) throwIpcError('PRECONDITION_FAILED', '任务目录已更换');
  }
  function get(id: unknown) {
    const row = db.select(summary).from(sessions).where(and(visible, eq(sessions.id, taskId(id)))).get();
    if (!row || row.status === 'deleted') throwIpcError('NOT_FOUND', '找不到对话任务');
    return row;
  }
  function desktopRows(where: SQL | undefined, limit: number) {
    check();
    const rows = db.select(desktopColumns).from(sessions).where(where)
      .orderBy(desc(sessions.updatedAt), desc(sessions.id)).limit(limit).all();
    check();
    return rows.map(desktopSession);
  }

  function desktopGet(id: unknown) {
    const [row] = desktopRows(and(visible, ne(sessions.status, 'deleted'), eq(sessions.id, taskId(id))), 1);
    if (!row) throwIpcError('NOT_FOUND', '找不到对话任务');
    return row;
  }

  // v0.1.198 localDb/ipc/sessions.ts。直接读库，没有可绕过的缓存或合并请求。
  function desktopList(input: unknown) {
    const { limit, status, options } = fields(input, ['limit', 'status', 'options']);
    if (options !== undefined) {
      const { fresh } = fields(options, ['fresh']);
      if (fresh !== undefined && typeof fresh !== 'boolean') throwIpcError('INVALID_PARAMS', '刷新选项无效');
    }
    if (status !== undefined && status !== 'all' && status !== 'active' && status !== 'archived') {
      throwIpcError('INVALID_PARAMS', '任务状态无效');
    }
    const match = status === 'active' || status === 'archived' ? eq(sessions.status, status) : ne(sessions.status, 'deleted');
    return desktopRows(and(visible, match), listLimit(limit, 20));
  }

  // Copyright 2026 XD Inc. Apache-2.0。移植 v0.1.198 session-reads.ts、sessionBatchReads.ts
  // 与 sessionQueries.selectSessionsByIds 的去重和顺序。批读只返回本机单读的摘要，不返回路径或消息。
  async function getMany(value: unknown, readPending: () => Promise<unknown>, desktop: boolean) {
    if (!Array.isArray(value) || value.length > SESSION_READ_BATCH_LIMIT) {
      throwIpcError('INVALID_PARAMS', '批量会话编号无效');
    }
    const ids = [...new Set(value.map(id => requireString(id, 'sessionId')))];
    if (!ids.length) return [];
    const ordinary: string[] = [];
    const previews: string[] = [];
    const prefix = 'probe-resident-';
    for (const id of ids) {
      if (id.startsWith(prefix)) {
        taskId(id.slice(prefix.length));
        previews.push(id);
      } else {
        ordinary.push(taskId(id));
      }
    }
    // 预览的权限由本代 Host 的 taskStore 与启动快照共同决定，调用端不能提供候选清单。
    const pending = previews.length ? await readPending() : [];
    if (!Array.isArray(pending)) throwIpcError('PRECONDITION_FAILED', '无法核对预览归属');
    const where = or(
      and(visible, ne(sessions.status, 'deleted'), inArray(sessions.id, ordinary)),
      inArray(sessions.id, previews.filter(id => pending.includes(id))),
    );
    check();
    const rows = desktop ? desktopRows(where, ids.length) : db.select(summary).from(sessions).where(where).all();
    check();
    const result = new Map(rows.map(row => [row.id, row]));
    return ids.flatMap(id => {
      const row = result.get(id);
      return row ? [row] : [];
    });
  }

  function list(body: Record<string, unknown>, query?: string) {
    const status = body.status ?? 'active';
    if (status !== 'active' && status !== 'archived') throwIpcError('INVALID_PARAMS', '任务状态无效');
    const cap = listLimit(body.limit, 1000);
    const rows = db.select(summary).from(sessions).where(and(visible, eq(sessions.status, status)))
      .orderBy(desc(sessions.updatedAt), desc(sessions.id));
    if (!query) return rows.limit(cap).all();
    return rows.all().flatMap(row => {
      const match = fuzzyTitleMatch(row.title, query);
      return match ? [{ ...row, match }] : [];
    }).sort((a, b) => b.match.score - a.match.score).slice(0, cap);
  }

  function dispatch(channel: string, args: unknown[], allocate: (id: string, now: number) => string,
    notePersisted: (sessionId: string) => void) {
    const call = inputCalls.get(channel);
    const arity = call?.arity ?? (channel === 'local-db:sessions:patch-meta' ? 2 : 1);
    if (!Array.isArray(args) || (args.length !== arity && !(call?.options && args.length === arity + 1))) {
      throwIpcError('INVALID_PARAMS', '任务参数数量无效');
    }
    const [input, patch] = args;
    if (call) return dispatchPausedInput(db, get(input), channel, args, notePersisted);
    switch (channel) {
      case MAKER_INVOKE.CREATE_SESSION: {
        const title = titleOf(requireObject(input).title);
        const opts = readHostCreateSessionOpts(input, allocate);
        const row = sessionCreateToRow(opts.id, { ...opts, title, agentKind: 'cc' }, Date.now());
        db.insert(sessions).values(row).run();
        return { sessionId: opts.id };
      }
      case 'local-db:sessions:get':
        return get(input);
      case 'local-db:sessions:list':
        return list(fields(input, ['status', 'limit']));
      case 'local-db:conversations:search': {
        const body = fields(input, ['query', 'status', 'limit']);
        return list(body, requireString(body.query, 'query'));
      }
      case 'local-db:sessions:patch-meta': {
        const { id } = get(input);
        const raw = fields(patch, ['title', 'status']);
        if (Object.keys(raw).length !== 1) throwIpcError('INVALID_PARAMS', '每次仅支持修改一个字段');
        const status = raw.status;
        if (status !== undefined && status !== 'active' && status !== 'archived') {
          throwIpcError('INVALID_PARAMS', '仅支持归档和恢复');
        }
        const values = sessionPatchToRow(status ? { status } : { title: titleOf(raw.title) });
        db.update(sessions).set(values).where(eq(sessions.id, id)).run();
        return get(id);
      }
      case TASK_TAG_CHANNEL: {
        const request = requireObject(input);
        if ('toolCaller' in request || 'callerSessionId' in request || 'newId' in request) {
          throwIpcError('INVALID_PARAMS', '不允许指定标签调用身份');
        }
        if (Array.isArray(request.sessionIds)) request.sessionIds.forEach(get);
        return executeTaskTags(owner.db, request as unknown as TaskTagRequest);
      }
      default:
        throwIpcError('PERMISSION_DENIED', '该通道不支持隔离任务');
    }
  }

  // 每个请求在同一个同步事务中复核身份。新工作目录在回滚时只允许删除本次新建的空目录。
  const run = owner.db.transaction((channel: string, args: unknown[], allocate: (id: string, now: number) => string) => {
    check();
    let changed: string | undefined;
    const result = dispatch(channel, args, allocate, id => { changed = id; });
    check();
    return { result, changed };
  });
  async function invoke(srcDeviceId: string, channel: string, args: unknown[]) {
    if (srcDeviceId !== 'isolated-cli') throwIpcError('PERMISSION_DENIED', '调用端未授权');
    let created: string | undefined;
    let committed: ReturnType<typeof run>;
    try {
      committed = run.immediate(channel, args, (id) => {
        const dir = path.join(root, 'dialogue-' + taskId(id));
        if (fs.existsSync(dir)) throwIpcError('INVALID_PARAMS', '任务编号已存在');
        fs.mkdirSync(dir, { mode: 0o700 });
        created = dir;
        return dir;
      });
    } catch (error) {
      if (created && identity(root, true) === original) fs.rmdirSync(created);
      throw error;
    }
    // 事务提交后才允许广播，避免只读查询、幂等重试和回滚触发重复刷新。
    if (committed.changed) onQueueCommitted?.(committed.changed);
    return committed.result;
  }
  // 保持 daemon 的字符串分发白名单不变，批读仅从认证后的本机 IPC 入口调用。
  return Object.assign(invoke, { desktopList, desktopGet, getMany });
}
