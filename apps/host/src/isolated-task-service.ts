// OLUME 修改自 Cindy v0.1.192 的 device-link.ts、session-reads.ts 与 createUserSession.ts（Apache-2.0）。
// 只在持有写入租约的独立 Host 内构造，复用当前 owner 的连接，禁止选择其他资料或运行模型。
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { TaskTagRequest } from '../../../packages/maker-shared/src/taskTags.js';
import { fuzzyTitleMatch } from '../../desktop/src/main/localDb/conversationSearch.pure.js';
import { sessionCreateToRow, sessionPatchToRow } from '../../desktop/src/main/localDb/mapper.js';
import { sessions } from '../../desktop/src/main/localDb/schema.js';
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
const visible = and(
  eq(sessions.workspaceKind, 'dialogue'), eq(sessions.source, 'desktop'), isNull(sessions.hiddenAt),
);

export function createIsolatedTaskService(owner: TaskOwner, root: string) {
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
  function list(body: Record<string, unknown>, query?: string) {
    const status = body.status ?? 'active';
    if (status !== 'active' && status !== 'archived') throwIpcError('INVALID_PARAMS', '任务状态无效');
    const cap = typeof body.limit === 'number' && Number.isFinite(body.limit) && body.limit > 0
      ? Math.min(Math.max(Math.floor(body.limit), 1), 1000)
      : 1000;
    const rows = db.select(summary).from(sessions).where(and(visible, eq(sessions.status, status)))
      .orderBy(desc(sessions.updatedAt), desc(sessions.id));
    if (!query) return rows.limit(cap).all();
    return rows.all().flatMap(row => {
      const match = fuzzyTitleMatch(row.title, query);
      return match ? [{ ...row, match }] : [];
    }).sort((a, b) => b.match.score - a.match.score).slice(0, cap);
  }

  function dispatch(channel: string, args: unknown[], allocate: (id: string, now: number) => string) {
    const call = inputCalls.get(channel);
    const arity = call?.arity ?? (channel === 'local-db:sessions:patch-meta' ? 2 : 1);
    if (!Array.isArray(args) || (args.length !== arity && !(call?.options && args.length === arity + 1))) {
      throwIpcError('INVALID_PARAMS', '任务参数数量无效');
    }
    const [input, patch] = args;
    if (call) return dispatchPausedInput(db, get(input), channel, args);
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
    const result = dispatch(channel, args, allocate);
    check();
    return result;
  });
  return async (srcDeviceId: string, channel: string, args: unknown[]) => {
    if (srcDeviceId !== 'isolated-cli') throwIpcError('PERMISSION_DENIED', '调用端未授权');
    let created: string | undefined;
    try {
      return run.immediate(channel, args, (id) => {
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
  };
}
