// Copyright 2026 XD Inc. Apache-2.0。改编自 makecindy/cindy v0.1.198 main.ts、
// agent/startupResumeDispatcher.ts、agent/goal-runtime.ts 和 localDb/sessionActiveTurn.ts。
// 任务只在临时 sessions 中保留轮次标记，执行既有的只读统计，不接受命令、路径或模型输入。
import type Database from 'better-sqlite3';
import { archiveCutoffForAge } from '../../../desktop/src/main/localDb/dbSlimmingScanCore.js';
import { MAKER_INVOKE } from '../../../desktop/src/main/maker-ipc/channels.js';
import type { IpcHandler } from '../../../desktop/src/main/maker-ipc/ipcHandlerRegistry.js';
import { registerStopAgentTaskHandler } from '../../../desktop/src/main/maker-ipc/stopAgentTaskHandler.js';
import { createIpcError } from '../../../desktop/src/shared/ipc-errors.js';
import { snapshotSessionBackgroundTasks } from './sessionBackgroundTasksSnapshot.js';
import { createStartupResumeCore, type StartupResumeCandidate, type StartupResumeDispatcher } from './startupResumeCore.js';
import { runHostDatabaseScan } from './wave4/databaseScanCore.js';
import { identity } from './wave4/databaseScanGrants.js';

const prefix = 'probe-resident-';
export const operationId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

interface ResidentOwner {
  db: Database.Database;
  observer: { file: string; identity: string };
  scope: string;
  generation: number;
  autoResume(): boolean;
  check(): void;
}

function taskStore(db: Database.Database, check: () => void) {
  // 与 sessionActiveTurn.listInterruptedPendingRows 共用轮次和清除判据，只识别本入口创建的合成记录。
  const visible = `id GLOB 'probe-resident-*' AND title = '隔离后台预览'
    AND status = 'active' AND hidden_at IS NULL AND source = 'desktop'
    AND remote_host_id IS NULL AND agent_device_id IS NULL
    AND orca_role IS NULL AND orca_remote_lead IS NULL
    AND active_turn_started_at > COALESCE(last_turn_ended_at, 0)
    AND active_turn_started_at > COALESCE(cleared_at, 0)`;
  const query = `
    SELECT id AS sessionId, active_turn_started_at AS interruptedAt, NULL AS activity
      FROM sessions WHERE ${visible}`;
  const pending = db.prepare<[], StartupResumeCandidate>(query);
  const candidate = db.prepare<[string], StartupResumeCandidate>(query + ' AND id = ?');
  // v198 的 goalOwnsAutomaticRecovery 与队列归属判断。合成预览不派发已有消息。
  const managedElsewhere = db.prepare(`SELECT 1 FROM session_goals
    WHERE session_id = ? AND status IN ('active', 'usageLimited')
    UNION ALL SELECT 1 FROM agent_input_queue_snapshots WHERE session_id = ? LIMIT 1`);
  const create = db.prepare(`INSERT INTO sessions
    (id, title, status, active_turn_started_at, created_at, updated_at)
    VALUES (?, '隔离后台预览', 'active', ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
  const end = db.prepare(`UPDATE sessions SET last_turn_ended_at = MAX(active_turn_started_at, ?)
    WHERE id = ? AND active_turn_started_at = ? AND ${visible}`);
  const write = db.transaction((sessionId: string, interruptedAt?: number) => {
    check();
    const now = Date.now();
    if (interruptedAt === undefined) create.run(sessionId, now, now, now);
    else if (!end.run(now, sessionId, interruptedAt).changes) {
      throw createIpcError('OWNER_CHANGED', '后台任务轮次已更换');
    }
    check();
  });
  function list() {
    check();
    return pending.all().filter(row => operationId.test(row.sessionId.slice(prefix.length)));
  }
  return {
    list,
    find(id: string) {
      check();
      return candidate.get(id);
    },
    managedElsewhere(id: string) {
      check();
      return !!managedElsewhere.get(id, id);
    },
    start: (id: string) => write.immediate(id),
    finish: (id: string, interruptedAt: number) => write.immediate(id, interruptedAt),
  };
}

export function createResidentTasks(owner: ResidentOwner, declared = true) {
  const { db, observer } = owner;
  const physical = identity(db.name);
  let closed = false;
  let corrupt = false;
  function check() {
    if (closed || corrupt || identity(observer.file) !== observer.identity) {
      throw createIpcError('PRECONDITION_FAILED', '后台任务已失去写入权限');
    }
    owner.check();
  }
  const store = taskStore(db, check);
  const workers = new Map<string, ReturnType<typeof launch>>();
  function launch(sessionId: string, interruptedAt: number, onAbandoned?: () => void) {
    const controller = new AbortController();
    const start = Promise.withResolvers<{ type: 'running'; workerPid: number }>();
    let collect: (() => void) | undefined;
    const result = runHostDatabaseScan({
      dbFilePath: db.name, archivedBeforeMs: archiveCutoffForAge(Date.now(), '7-days'), includeActiveTasks: false,
    }, physical, controller.signal, check, () => { corrupt = true; }, {
      observer,
      ready(workerPid, release) {
        collect = release;
        start.resolve({ type: 'running', workerPid });
      },
    });
    const done = result.then(() => {}, error => {
      start.reject(error);
      workers.delete(sessionId);
      if (!controller.signal.aborted) onAbandoned?.();
    });
    let finishing = false;
    return {
      ready: start.promise, interruptedAt,
      async cancel() {
        controller.abort();
        await done;
        if (workers.get(sessionId) === this) workers.delete(sessionId);
      },
      async collect() {
        if (finishing) throw createIpcError('PRECONDITION_FAILED', '正在领取任务结果');
        finishing = true;
        try {
          await start.promise;
          check();
          // 子进程只能领取一次。写入轮次结束标记被临时阻塞时，保留结果供同一身份重试。
          collect?.();
          collect = undefined;
          const row = await result;
          check();
          if (controller.signal.aborted) throw createIpcError('OWNER_CHANGED', '后台任务已停止');
          if (store.find(sessionId)?.interruptedAt !== interruptedAt) {
            workers.delete(sessionId);
            throw createIpcError('OWNER_CHANGED', '后台任务轮次已更换');
          }
          store.finish(sessionId, interruptedAt);
          workers.delete(sessionId);
          return { type: 'completed', result: row };
        } finally { finishing = false; }
      },
    };
  }
  function ensureWorker({ sessionId, interruptedAt }: StartupResumeCandidate, onAbandoned?: () => void) {
    check();
    let worker = workers.get(sessionId);
    if (!worker) {
      worker = launch(sessionId, interruptedAt, onAbandoned);
      workers.set(sessionId, worker);
    }
    if (worker.interruptedAt !== interruptedAt) throw createIpcError('OWNER_CHANGED', '后台任务轮次已更换');
    return worker.ready;
  }
  // 每次获得写入租约后固定启动边界。迟到的能力声明不能接管新建任务或同名新轮次。
  const bootAt = Date.now();
  const boot = new Map(store.list()
    .filter(row => row.interruptedAt < bootAt)
    .map(row => [row.sessionId, row.interruptedAt]));
  const pending = () => store.list().filter(row => boot.get(row.sessionId) === row.interruptedAt);
  function eligible(id: string) {
    const row = store.find(id);
    if (!row || boot.get(id) !== row.interruptedAt || workers.has(id) || store.managedElsewhere(id)) return;
    return row;
  }
  let cancelResume: ((sessionId: string) => void) | undefined;
  // 适配上游 Dispatcher 的本地分支。只读预览没有联网、额度等待、模型消息或调度器回执。
  const dispatcher: StartupResumeDispatcher = {
    bindSessionCancellation(cancel) { cancelResume = cancel; },
    async receipt() { return null; },
    async isEligible(id) { return !!eligible(id); },
    async isStopped(id) { return !store.find(id); },
    async probeConnectivity() { return true; },
    async resume(id, _item, current, onAbandoned) {
      if (!current()) return 'superseded';
      const row = eligible(id);
      if (!row) return 'rejected';
      try {
        await ensureWorker(row, onAbandoned);
      } catch {
        // 本地进程失败时已确认关闭，没有未送达的远端回执，可以立即交还手动列表。
        return current() ? 'rejected' : 'superseded';
      }
      return current() ? 'accepted' : 'superseded';
    },
    async park() { return 'rejected'; },
    async releaseRestored() { return 'ineligible'; },
  };
  const resume = createStartupResumeCore({
    dispatcher,
    scope: () => owner.scope, db: () => closed ? null : db, holdGeneration: () => owner.generation,
    isHeld: () => closed, isEnabled: owner.autoResume, isDeclared: () => declared, canStart: () => !closed,
    async listCandidates() { return pending().filter(row => !workers.has(row.sessionId)); },
    async listStartupCandidates(group, current) { return group === 'ordinary' && current() ? pending() : []; },
    async readInterruption(id) { return store.find(id)?.interruptedAt ?? null; },
    publishPatch() {}, log() {},
    setTimer: (fn, delayMs) => setTimeout(fn, delayMs).unref(),
    clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
  });

  // 沿用 maker-background-task-control 的单任务停止注册，不接入分离式 Agent 或外部 IPC。
  const handlers = new Map<string, IpcHandler>();
  registerStopAgentTaskHandler({ handle: (channel, handler) => { handlers.set(channel, handler); } }, {
    getLiveSession(sessionId) {
      return { async stopBackgroundTask(taskId) {
        if (sessionId !== prefix + taskId) return;
        cancelResume?.(sessionId);
        const worker = workers.get(sessionId);
        const interruptedAt = worker?.interruptedAt ?? store.find(sessionId)?.interruptedAt;
        await worker?.cancel();
        if (interruptedAt !== undefined) store.finish(sessionId, interruptedAt);
      } };
    },
  });
  const stopTask = handlers.get(MAKER_INVOKE.STOP_AGENT_TASK)!;
  function declareStartupResume() {
    check();
    if (declared) return;
    declared = true;
    resume.start();
  }
  if (declared) resume.start();
  async function handle(type: string, id?: string) {
    check();
    if (type === 'startup-summary') return resume.summary();
    if (type === 'interrupted-pending') return pending().map(row => row.sessionId);
    if (type === 'interrupted-candidates') return resume.candidates();
    if (type === 'list') {
      await resume.settled();
      check();
      return { type: 'tasks', ...snapshotSessionBackgroundTasks({
        listBackgroundTasks: () => Array.from(workers.keys(), sessionId => ({
          taskId: sessionId.slice(prefix.length), title: '隔离后台预览',
        })),
        countPendingWakeContinuations: () => store.list().filter(row => !workers.has(row.sessionId)).length,
      }) };
    }
    if (!id || !operationId.test(id)) throw createIpcError('INVALID_PARAMS', '后台任务编号无效');
    const sessionId = prefix + id;
    if (type === 'start') {
      store.start(sessionId);
      const row = store.find(sessionId);
      if (!row) return { type: 'finished' };
      return ensureWorker(row);
    }
    if (type === 'cancel') {
      await stopTask(undefined, sessionId, id);
      return { type: 'cancelled' };
    }
    if (type === 'collect') {
      const task = workers.get(sessionId);
      if (!task) throw createIpcError('PRECONDITION_FAILED', '没有运行中的后台任务');
      return task.collect();
    }
    throw createIpcError('INVALID_PARAMS', '后台任务请求无效');
  }
  async function drain() {
    closed = true;
    resume.cancel();
    await Promise.all(Array.from(workers.values(), worker => worker.cancel()));
    workers.clear();
  }
  return { handle, drain, declareStartupResume };
}
