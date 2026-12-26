import { and, eq } from 'drizzle-orm';
import type { XdtHelperMcpDeps } from '@cindy/mcps';
import { sessions, orcaTeams, orcaWorkers, botSessionLinks } from '../localDb/schema.js';
import { updateSessionInDb } from '../localDb/ipc/sessions.js';
import { bindingStore } from '../im/binding.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { assertTaskActionCurrent } from '../maker-ipc/taskActionAuthorization.js';
import {
  validateExistingLocalProjectDirectory,
  validateLocalProjectDirectory,
  withLocalProjectContext,
  type LocalProjectContext,
} from './createProject.js';

/** The caller supplies the same live running-state projection used by the sidebar. */
export function createMoveSession(
  isSessionRunning: (sessionId: string) => boolean,
): NonNullable<XdtHelperMcpDeps['moveSession']> {
  return async ({ callerSessionId, sessionId, workingDir }) => {
    if (callerSessionId === sessionId) {
      return {
        ok: false,
        errorCode: 'PRECONDITION_FAILED',
        message: 'Cannot move the calling task while it is running.',
      };
    }
    return moveSessionProject(
      isSessionRunning,
      callerSessionId,
      sessionId,
      workingDir,
      { assertCaller: assertTaskActionCurrent },
    );
  };
}

/** Trusted UI entry: identity/remote-control authority is checked by the host route.
 * Unlike a running agent, the UI may move its selected task itself.
 */
export function moveSessionProjectFromHost(
  isSessionRunning: (sessionId: string) => boolean,
  sessionId: string,
  workingDir: string | null,
  assertAuthority: () => void,
  beforeMutation?: (context: LocalProjectContext) => Promise<void>,
) {
  assertAuthority();
  return moveSessionProject(isSessionRunning, sessionId, sessionId, workingDir, { assertAuthority, beforeMutation });
}

export async function assertSessionMovable(
  client: DbClient,
  sessionId: string,
  isSessionRunning: (sessionId: string) => boolean,
  assertCurrent: () => void,
): Promise<void> {
  assertCurrent();
  const [target] = await client.drizzle
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  assertCurrent();
  if (!target) throwIpcError('NOT_FOUND', 'Task does not exist in this account.');
  if (target.remoteHostId)
    throwIpcError('UNSUPPORTED_CAPABILITY', 'Remote tasks cannot be moved.');
  if (target.status !== 'active')
    throwIpcError('PRECONDITION_FAILED', 'Only active tasks can be moved.');
  if (target.source === 'review')
    throwIpcError(
      'UNSUPPORTED_CAPABILITY',
      'Review task settings are fixed to the source task.',
    );
  const [botLink] = await client.drizzle
    .select({ botId: botSessionLinks.botId })
    .from(botSessionLinks)
    .where(eq(botSessionLinks.sessionId, sessionId))
    .limit(1);
  assertCurrent();
  if (target.source === 'bot' || botLink)
    throwIpcError('UNSUPPORTED_CAPABILITY', 'Bot tasks use their own managed workspace.');
  const workers = await client.drizzle
    .select({ sessionId: orcaWorkers.sessionId })
    .from(orcaWorkers)
    .innerJoin(orcaTeams, eq(orcaWorkers.teamId, orcaTeams.id))
    .where(and(eq(orcaTeams.leadSessionId, sessionId), eq(orcaTeams.status, 'active')));
  assertCurrent();
  if (
    isSessionRunning(sessionId) ||
    workers.some((worker) => isSessionRunning(worker.sessionId))
  ) {
    throwIpcError(
      'PRECONDITION_FAILED',
      'Running tasks or leads with running workers cannot be moved.',
    );
  }
  if (bindingStore.findByTarget(sessionId))
    throwIpcError('PRECONDITION_FAILED', 'IM-controlled tasks cannot be moved.');
}

async function moveSessionProject(
  isSessionRunning: (sessionId: string) => boolean,
  contextSessionId: string,
  sessionId: string,
  workingDir: string | null,
  guard: {
    assertAuthority?: () => void;
    beforeMutation?: (context: LocalProjectContext) => Promise<void>;
    assertCaller?: () => Promise<void>;
  },
) {
  const directory = workingDir === null ? null : validateLocalProjectDirectory(workingDir);
  if (directory && !directory.ok) return directory;
  const targetDir = directory?.workingDir ?? null;
  return withLocalProjectContext(contextSessionId, async (context) => {
    const assertCurrent = () => {
      context.assertCurrent();
      guard.assertAuthority?.();
    };
    assertCurrent();
    const assertMoveAllowed = async () => {
      assertCurrent();
      if (targetDir) {
        const physicalDirectory = await validateExistingLocalProjectDirectory(targetDir);
        if (!physicalDirectory.ok) throwIpcError('INVALID_PARAMS', physicalDirectory.message);
      }
      if (guard.beforeMutation) await guard.beforeMutation(context);
      await assertSessionMovable(context.client, sessionId, isSessionRunning, assertCurrent);
      if (guard.assertCaller) await guard.assertCaller();
      assertCurrent();
    };
    const patch =
      targetDir === null
        ? { workspaceKind: 'dialogue' }
        : { workspaceKind: 'project', workingDir: targetDir };
    const updated = await updateSessionInDb(sessionId, patch, undefined, {
      assertCurrent,
      beforeUpdate: assertMoveAllowed,
      beforeWrite: assertMoveAllowed,
      ...(guard.beforeMutation && { preSend: assertCurrent }),
    });
    return {
      ok: true,
      sessionId: updated.id,
      workingDir: updated.workingDir ?? null,
      workspaceKind: updated.workspaceKind ?? 'project',
    };
  });
}
