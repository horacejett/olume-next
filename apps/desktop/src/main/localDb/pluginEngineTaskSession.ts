import { and, eq, isNotNull, isNull } from 'drizzle-orm';

import type {
  LocalPluginEngineSession,
  PluginEngineSessionBinding,
} from '../maker-host/localPluginEngineSession.js';
import { getCurrentDbClientSnapshot } from './client/current.js';
import { sessions } from './schema.js';
import { withSessionRouteLock } from './sessionRouteLock.js';

const APPROVAL_KEY = /^[a-f0-9]{64}$/;

/**
 * The task row uses the upstream ACP agent kind and native session columns.
 * Until the desktop execution adapter is installed, only trusted Main can
 * open a prepared hidden plugin row through this path.
 */
export async function openStoredPluginEngineTaskSession(
  taskId: string,
  deps: {
    currentOwner(): string | null;
    open(selection: {
      providerId: string;
      cwd: string;
      resume?: PluginEngineSessionBinding;
      signal?: AbortSignal;
    }): Promise<LocalPluginEngineSession>;
    signal?: AbortSignal;
  },
): Promise<LocalPluginEngineSession> {
  const owner = deps.currentOwner();
  const snapshot = getCurrentDbClientSnapshot();
  if (!owner || !snapshot || snapshot.userId !== owner) throw new Error('Plugin engine task owner database unavailable');
  const assertCurrent = () => {
    deps.signal?.throwIfAborted();
    if (getCurrentDbClientSnapshot() !== snapshot || deps.currentOwner() !== owner) {
      throw new Error('Plugin engine task owner changed');
    }
  };

  return withSessionRouteLock(taskId, async () => {
    assertCurrent();
    const db = snapshot.client.drizzle;
    const eligible = and(
      eq(sessions.id, taskId),
      eq(sessions.agentKind, 'acp'),
      eq(sessions.source, 'plugin'),
      eq(sessions.status, 'active'),
      isNotNull(sessions.hiddenAt),
      isNull(sessions.remoteHostId),
      isNull(sessions.agentDeviceId),
    );
    const task = await db.select({
      providerId: sessions.providerId,
      workingDir: sessions.workingDir,
      sdkSessionId: sessions.sdkSessionId,
      approvalKey: sessions.pluginEngineApprovalKey,
    }).from(sessions).where(eligible).get();
    assertCurrent();
    if (!task?.providerId || !task.workingDir) throw new Error('Plugin engine task unavailable');
    const { providerId, workingDir, sdkSessionId, approvalKey } = task;
    const stillSameTask = and(
      eligible,
      eq(sessions.providerId, providerId),
      eq(sessions.workingDir, workingDir),
      sdkSessionId === null ? isNull(sessions.sdkSessionId) : eq(sessions.sdkSessionId, sdkSessionId),
      approvalKey === null ? isNull(sessions.pluginEngineApprovalKey) : eq(sessions.pluginEngineApprovalKey, approvalKey),
    );
    let resume: PluginEngineSessionBinding | undefined;
    if (sdkSessionId !== null || approvalKey !== null) {
      if (!sdkSessionId?.trim() || !approvalKey || !APPROVAL_KEY.test(approvalKey)) {
        throw new Error('Stored plugin engine session approval is incomplete');
      }
      resume = { ownerId: owner, providerId, cwd: workingDir, sessionId: sdkSessionId, approvedPackage: approvalKey };
    }
    const session = await deps.open({ providerId, cwd: workingDir, resume, signal: deps.signal });
    try {
      assertCurrent();
      const { binding } = session;
      if (binding.ownerId !== owner || binding.providerId !== providerId
        || !binding.sessionId.trim() || !APPROVAL_KEY.test(binding.approvedPackage)) {
        throw new Error('Plugin engine returned an invalid task binding');
      }
      if (resume) {
        if (binding.sessionId !== resume.sessionId || binding.approvedPackage !== resume.approvedPackage
          || binding.cwd !== resume.cwd || session.outcome === 'new') {
          throw new Error('Plugin engine resumed a different task binding');
        }
        const latest = await db.select({ id: sessions.id }).from(sessions).where(stillSameTask).get();
        if (!latest) throw new Error('Plugin engine task changed while reopening');
      } else {
        if (session.outcome !== 'new') throw new Error('Plugin engine did not create a new task');
        const written = await db.update(sessions).set({
          sdkSessionId: binding.sessionId,
          pluginEngineApprovalKey: binding.approvedPackage,
          workingDir: binding.cwd,
        }).where(stillSameTask).run();
        if (written.changes !== 1) throw new Error('Plugin engine task changed while opening');
      }
      assertCurrent();
      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  });
}
