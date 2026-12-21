import type { openSession, OpenedSessionRow } from '../localDb/sessionOpening.js';
import type { TaskActionDeliveryGuard } from './taskActionAuthorization.js';
import type { RemoteSessionCreation, RemoteSessionCreated } from '../../shared/remoteSessionCreation.js';
import type { HandoffWorkingDirValidation } from './handoffWorkingDir.js';
import { runCancellableHandoffWorktree } from './handoffWorktree.js';

interface Failure { ok: false; errorCode: string; message: string }
type Execution = Pick<RemoteSessionCreated, 'agentKind' | 'model' | 'fastMode'>
  & {
    providerId?: string | null;
    effort?: RemoteSessionCreated['effort'];
  };

export function createRemoteSessionOpener(deps: {
  openSession: typeof openSession;
  openSessionCommit(row: OpenedSessionRow, assertCurrent: () => void): Promise<void>;
  captureOwner(): () => void;
  withSessionLock<T>(id: string, run: () => Promise<T>): Promise<T>;
  sessionExists(id: string): Promise<boolean>;
  resolveProject(input: { projectDir?: string | null; workingDir?: string }): Promise<{ ok: true; projectDir: string | null } | Failure>;
  validateDirectory(path: string): Promise<HandoffWorkingDirValidation>;
  resolveExecution(options: RemoteSessionCreation): Promise<Execution>;
  prepareWorktree(id: string, directory: string, signal?: AbortSignal): Promise<
    { ok: true; path: string; baseRef?: string } | Failure>;
  discardWorktree(id: string, path: string, assertOwner: () => void): Promise<unknown>;
  broadcastCreated(id: string): void;
}) {
  return async (
    id: string,
    input: RemoteSessionCreation,
    guard: TaskActionDeliveryGuard,
    options?: { signal?: AbortSignal },
  ): Promise<({ ok: true } & RemoteSessionCreated) | Failure> => {
    const signal = options?.signal;
    const cancelledFailure = (): Failure => ({
      ok: false,
      errorCode: 'REQUEST_CANCELLED',
      message: '任务创建已取消。',
    });
    if (signal?.aborted) return cancelledFailure();
    const assertOwner = deps.captureOwner();
    const check = async () => {
      assertOwner();
      try { await guard(); } catch {
        throw Object.assign(new Error('远程建档授权已失效。'), { code: 'TASK_ACTION_AUTHORIZATION_EXPIRED' });
      }
      assertOwner();
    };
    const open = async (): Promise<({ ok: true } & RemoteSessionCreated) | Failure> => {
      await check();
      if (signal?.aborted) return cancelledFailure();
      if (await deps.sessionExists(id)) return { ok: false, errorCode: 'DELIVERY_UNKNOWN',
        message: '该任务 ID 已存在，请查看历史记录和队列，不要重复创建。' };
      await check();
      const project = await deps.resolveProject(input);
      await check();
      if (!project.ok) return project;
      let workingDir = input.workingDir ?? project.projectDir ?? undefined;
      if (workingDir !== undefined) {
        const checked = await deps.validateDirectory(workingDir);
        await check();
        if (!checked.ok) return { ok: false, errorCode: 'INVALID_ARGS', message: checked.message };
        workingDir = checked.dir;
      }
      const execution = await deps.resolveExecution(input);
      await check();
      let worktreePath: string | null = null;
      let worktreeBaseRef: string | undefined;
      let persistenceStarted = false;
      try {
        if (signal?.aborted) return cancelledFailure();
        if (input.useWorktree) {
          if (!workingDir) return { ok: false, errorCode: 'INVALID_ARGS', message: '使用工作树需要在目标电脑上指定项目或工作目录。' };
          const directory = workingDir;
          const prepared = await runCancellableHandoffWorktree(
            () => deps.prepareWorktree(id, directory, signal),
            signal,
            (late) => deps.discardWorktree(id, late.path, assertOwner),
          );
          if (prepared.aborted) return cancelledFailure();
          const tree = prepared.result;
          if (!tree.ok) return tree;
          worktreePath = tree.path;
          workingDir = tree.path;
          worktreeBaseRef = tree.baseRef;
          await check();
          if (signal?.aborted) {
            await deps.discardWorktree(id, worktreePath, assertOwner).catch(() => undefined);
            return cancelledFailure();
          }
        }
        const { row } = await deps.openSession({ id, assertCurrent: assertOwner,
          body: {
            title: input.title,
            workspaceKind: project.projectDir === null ? 'dialogue' : 'project',
            workingDir,
            agentKind: execution.agentKind === 'claude-code' ? 'cc' : execution.agentKind,
            model: execution.model, providerId: execution.providerId,
            effort: execution.effort ?? '', fastMode: execution.fastMode,
            permissionMode: input.permissionMode,
          },
        }, async (row, assertCurrent) => {
          await check(); assertCurrent();
          if (signal?.aborted) throw Object.assign(new Error('任务创建已取消。'), { code: 'REQUEST_CANCELLED' });
          persistenceStarted = true;
          await deps.openSessionCommit({ ...row, worktreePath }, assertCurrent);
        });
        assertOwner();
        deps.broadcastCreated(id);
        return { ok: true, targetSessionId: id, targetTitle: row.title ?? null,
          agentKind: execution.agentKind, model: row.model, providerId: row.providerId ?? null,
          effort: (row.effort || null) as RemoteSessionCreated['effort'], fastMode: row.fastMode ?? false,
          projectDir: project.projectDir, workspaceKind: row.workspaceKind ?? (project.projectDir === null ? 'dialogue' : 'project'),
          workingDir: row.workingDir ?? '', worktreePath, worktreeBaseRef };
      } catch (error) {
        if (worktreePath && !persistenceStarted) await deps.discardWorktree(id, worktreePath, assertOwner).catch(() => undefined);
        if (!persistenceStarted && error && typeof error === 'object' && 'code' in error && error.code === 'REQUEST_CANCELLED') {
          return cancelledFailure();
        }
        if (persistenceStarted) return { ok: false, errorCode: 'DELIVERY_UNKNOWN',
          message: '任务可能已创建，请先查看该任务的历史记录和队列。' };
        throw error;
      }
    };
    try {
      return await deps.withSessionLock(id, open);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
      const errorCode = code === 'TASK_ACTION_AUTHORIZATION_EXPIRED' || code === 'PROVIDER_ROUTE_UNAVAILABLE'
        || code === 'BUDGET_MODEL_REQUIRES_API_MODE' || code === 'UNSUPPORTED_CAPABILITY' ? code : 'INVALID_ARGS';
      return { ok: false, errorCode, message: error instanceof Error ? error.message : '新建任务校验失败。' };
    }
  };
}
