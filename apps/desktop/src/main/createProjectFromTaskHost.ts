import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { isTeammateProjectPath } from '@cindy/maker-shared/teammate-project';
import { getActiveDataOwnerPushStamp } from './appSessionState.js';
import {
  createProjectFromTaskHandlers,
  projectTaskId,
  type CreateProjectFromTaskDeps,
  type ProjectActionScope,
} from './createProjectFromTask.js';
import { isManagedDialogueWorkspace } from './localDb/dialogueWorkspace.js';
import { sessions } from './localDb/schema.js';
import { withSessionRouteLock } from './localDb/sessionRouteLock.js';
import {
  validateExistingLocalProjectDirectory,
  validateLocalProjectDirectory,
  withLocalProjectContext,
  type LocalProjectContext,
} from './mcp-integrations/createProject.js';
import { assertSessionMovable, moveSessionProjectFromHost } from './mcp-integrations/moveSession.js';
import { hasStaleProjectRoot } from './projectDirectoryStore.js';
import { resolveCurrentProjectsRoot } from './projectRootHandlers.js';
import { writeProjectsRootDirectory } from './projects-root-settings.js';
import { hasRecentWorkdir, upsertRecentWorkdir } from './localDb/ipc/recentWorkdirsCore.js';
import { captureDataOwnerBroadcastScope } from './device-link/broadcast-tap.js';
import { broadcastProjectAliasesChanged } from './localDb/ipc/projectAliases.js';
import { loadSidebarSettingsSnapshot, setLocalProjectHidden } from './sidebarSettingsStore.js';
import { throwIpcError } from './utils/ipcValidate.js';
import { captureDirectory } from './utils/captureDirectory.js';
import { get as getWorktree } from './worktree/worktreeStore.js';
import { isIpcErrorCode } from '../shared/ipc-errors.js';
import { projectKeyComparisonKey } from '../shared/projectKeys.js';
import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../shared/sessionSource.js';
import { WORKTREE_MOVE_BLOCKED_CODE, WORKTREE_MOVE_BLOCKED_MESSAGE } from '../shared/worktreeMoveGuardError.js';

function assertWorktreeMovable(sessionId: string) {
  if (getWorktree(sessionId)?.path) {
    throwIpcError(WORKTREE_MOVE_BLOCKED_CODE, WORKTREE_MOVE_BLOCKED_MESSAGE);
  }
}

async function assertProjectIdentity(directory: string) {
  if (isTeammateProjectPath(directory)) throwIpcError('INVALID_PARAMS', '该目录不能用于普通任务。');
  if (await hasStaleProjectRoot(directory)) {
    throwIpcError('WRITABLE_DIRECTORY_TARGET_CHANGED', '项目目录已更改，请重新添加项目。');
  }
}

async function assertVisibleProject(context: LocalProjectContext, directory: string) {
  await assertProjectIdentity(directory);
  context.assertCurrent();
  const key = projectKeyComparisonKey(`local:${directory}`, process.platform);
  const registered = await hasRecentWorkdir(directory, context.client);
  context.assertCurrent();
  if (!registered) {
    const [existing] = await context.client.drizzle
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(
        eq(sessions.workingDir, directory),
        eq(sessions.workspaceKind, 'project'),
        isNull(sessions.remoteHostId),
        isNull(sessions.hiddenAt),
        ne(sessions.status, 'deleted'),
        inArray(sessions.source, DESKTOP_TASK_LIST_SESSION_SOURCES),
        or(isNull(sessions.orcaRole), ne(sessions.orcaRole, 'worker')),
        isNull(sessions.orcaRemoteLead),
      ))
      .limit(1);
    context.assertCurrent();
    if (!existing) throwIpcError('NOT_FOUND', '请选择现有项目或通过文件夹选择器添加目录。');
  }
  const hidden = loadSidebarSettingsSnapshot().hiddenProjectKeys.some(
    (item) => projectKeyComparisonKey(item, process.platform) === key,
  );
  if (hidden) throwIpcError('INVALID_PARAMS', '项目已移除，请选择可见项目。');
}

export function createLocalProjectFromTaskHandlers(deps: {
  isSessionBusy(sessionId: string): boolean;
  chooseDirectory(): Promise<string | null>;
}) {
  const inTaskContext = async <T extends object>(
    sessionId: string,
    run: Parameters<typeof withLocalProjectContext<T>>[1],
  ): Promise<T> => {
    const result = await withLocalProjectContext(sessionId, run);
    if (result.ok) return result;
    throwIpcError(isIpcErrorCode(result.errorCode) ? result.errorCode : 'INTERNAL', result.message);
  };
  const service: CreateProjectFromTaskDeps = {
    withTaskLock: withSessionRouteLock,
    readTask: (sessionId) =>
      inTaskContext(sessionId, async ({ client, assertCurrent }) => {
        const [row] = await client.drizzle
          .select({ title: sessions.title, workingDir: sessions.workingDir, workspaceKind: sessions.workspaceKind })
          .from(sessions)
          .where(eq(sessions.id, sessionId))
          .limit(1);
        assertCurrent();
        if (!row) throwIpcError('NOT_FOUND', 'Task does not exist in this account.');
        return { ok: true as const, ...row };
      }),
    assertMovable: async (sessionId) => {
      await inTaskContext(sessionId, async ({ client, assertCurrent }) => {
        assertWorktreeMovable(sessionId);
        await assertSessionMovable(client, sessionId, deps.isSessionBusy, assertCurrent);
        return { ok: true as const };
      });
    },
    isManagedDialogueWorkspace,
    async validateProjectDirectory(directory) {
      const checked = await validateExistingLocalProjectDirectory(directory);
      if (checked.ok) await assertProjectIdentity(checked.workingDir);
      return checked;
    },
    async registerProject(sessionId, workingDir, guard) {
      let writeDispatched = false;
      const result = await withLocalProjectContext<{ workingDir: string }>(sessionId, async ({ client, owner, assertCurrent }) => {
        const recipient = captureDataOwnerBroadcastScope();
        const check = () => { assertCurrent(); guard?.(); };
        check();
        const registered = await upsertRecentWorkdir(workingDir, Date.now(), process.platform, client, check, () => {
          writeDispatched = true;
        });
        check();
        if (!registered) return { ok: false, errorCode: 'INTERNAL', message: 'Project registration failed' };
        await setLocalProjectHidden(workingDir, false, owner, check);
        check();
        broadcastProjectAliasesChanged(recipient);
        return { ok: true, workingDir };
      });
      return { ...result, writeDispatched };
    },
    hideProject: async (directory, check) => {
      await setLocalProjectHidden(directory, true, getActiveDataOwnerPushStamp(), check);
    },
    async moveTask(sessionId, directory, check) {
      const result = await moveSessionProjectFromHost(deps.isSessionBusy, sessionId, directory, () => {
        check?.();
        assertWorktreeMovable(sessionId);
      }, (context) => assertVisibleProject(context, directory));
      return result.ok ? { ...result, projectDir: null } : result;
    },
  };
  const handlers = createProjectFromTaskHandlers({
    service,
    resolveRoot: resolveCurrentProjectsRoot,
    chooseDirectory: deps.chooseDirectory,
    writeRoot: writeProjectsRootDirectory,
  });
  return {
    ...handlers,
    async move(id: unknown, directory: unknown, scope: ProjectActionScope) {
      scope.assertCurrent();
      const sessionId = projectTaskId(id);
      if (directory !== null && typeof directory !== 'string') {
        throwIpcError('INVALID_PARAMS', '请选择项目或移回对话。');
      }
      const validated = directory === null ? null : validateLocalProjectDirectory(directory);
      if (validated && !validated.ok) throwIpcError('INVALID_PARAMS', validated.message);
      const target = validated?.workingDir ?? null;
      const picked = target && handlers.pickedDirectory(target, scope);
      let identity: ReturnType<typeof captureDirectory> | undefined;
      const check = () => {
        scope.assertCurrent();
        if (target) assertWorktreeMovable(sessionId);
        if (picked) picked();
        identity?.check();
      };
      const result = await moveSessionProjectFromHost(deps.isSessionBusy, sessionId, target, check, async (context) => {
        if (!target) return;
        if (picked) await assertProjectIdentity(target);
        else await assertVisibleProject(context, target);
        identity ??= captureDirectory(target);
        check();
      });
      scope.assertDelivery();
      if (!result.ok) {
        throwIpcError(isIpcErrorCode(result.errorCode) ? result.errorCode : 'INTERNAL', result.message);
      }
      return { workingDir: result.workingDir, workspaceKind: result.workspaceKind };
    },
  };
}
