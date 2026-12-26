import { validateProjectDirectories } from './projectDirectoryValidation.js';
import { sessionTaskProjectDirectory } from '@cindy/maker-shared/worktree-paths';
import { eq } from 'drizzle-orm';
import type { EngineSession as Session } from '@cindy/maker-core';
import { resolveProjectDirectories } from '@cindy/maker-shared/project-alias-sync';
import { getDbClient } from './localDb/client/current.js';
import { sessions } from './localDb/schema.js';
import { assertProjectDirectoryIdentities, readProjectDirectories } from './projectDirectoryStore.js';
import { getActiveDataOwnerPushStamp, isAppSessionBoundaryPending } from './appSessionState.js';
import {
  libraryRootForRuntime,
  directoryGrantsForRuntime,
  excludeDirectoryGrantConflictsWithSlots,
} from './maker-ipc/extraDirsValidator.js';
import { throwIpcError } from './utils/ipcValidate.js';

type LocalTurnWrites = { activeDirs: string[]; projectDirs: Set<string> };
const inheritedSessions = new WeakMap<Session, LocalTurnWrites | null>();

export function createTaskWritableDirsUpdater(session: Session) {
  let turn: LocalTurnWrites | null | undefined;
  let beforeEdit: string[] = [];
  return async (dirs: string[]) => {
    const current = inheritedSessions.get(session);
    if (!current) return session.setWritableDirs(dirs);
    if (turn !== current) {
      turn = current;
      beforeEdit = current.activeDirs;
    }
    const retained = beforeEdit.filter(dir => current.projectDirs.has(dir) || dirs.includes(dir));
    await session.setWritableDirs(retained);
    current.activeDirs = retained;
  };
}

const parseLegacy = (raw: string | null) => {
  try {
    const parsed: unknown = JSON.parse(raw ?? '[]');
    return Array.isArray(parsed) &&
      parsed.every((value): value is string => typeof value === 'string')
      ? parsed
      : [];
  } catch {
    return [];
  }
};

export async function applyProjectDirectoriesForTurn(session: Session): Promise<void> {
  if (session.agentDeviceId) return;
  try {
    await prepareProjectDirectories(session);
  } catch (error) {
    // A failed validation or partial update must not leave the previous turn's
    // roots available to a running engine. Clear both axes, even if one fails.
    if (inheritedSessions.has(session)) {
      inheritedSessions.set(session, null);
      const remote = session.remoteHostId ? { hostId: session.remoteHostId, directories: [] } : undefined;
      try {
        if (session.capabilities.writableDirs?.supported) await session.setWritableDirs([], remote);
      } finally {
        if (session.capabilities.extraDirs.supported) await session.setExtraDirs([], null, remote);
      }
    }
    throw error;
  }
}

async function prepareProjectDirectories(session: Session): Promise<void> {
  const owner = getActiveDataOwnerPushStamp();
  const [row] = await getDbClient()
    .drizzle.select({
      workingDir: sessions.workingDir,
      remoteHostId: sessions.remoteHostId,
      workspaceKind: sessions.workspaceKind,
      source: sessions.source,
      extraDirs: sessions.extraDirs,
      writableDirs: sessions.writableDirs,
    })
    .from(sessions)
    .where(eq(sessions.id, session.id))
    .limit(1);
  if (!row || row.source === 'review') return;
  if ((session.remoteHostId ?? null) !== (row.remoteHostId ?? null))
    throwIpcError('PRECONDITION_FAILED', 'SSH project host changed');
  if (row.workspaceKind !== 'project' && !inheritedSessions.has(session)) return;
  const assertCurrent = () => {
    const current = getActiveDataOwnerPushStamp();
    if (
      isAppSessionBoundaryPending() ||
      current.dataOwnerId !== owner.dataOwnerId ||
      current.ownerGeneration !== owner.ownerGeneration
    )
      throwIpcError('PRECONDITION_FAILED', 'Project account changed');
  };
  assertCurrent();
  const directory = sessionTaskProjectDirectory(row);
  if (!directory && !inheritedSessions.has(session)) return;
  const key = row.remoteHostId
    ? `remote:${encodeURIComponent(row.remoteHostId)}:${directory}`
    : `local:${directory}`;
  const defaults = directory
    ? resolveProjectDirectories(
        { aliases: [], platform: process.platform, directories: readProjectDirectories() },
        key,
      )
    : undefined;
  if (!defaults && !inheritedSessions.has(session)) return;
  const projectDefaults = await validateProjectDirectories(key, row.workspaceKind === 'project' ? (defaults ?? []) : []);
  assertCurrent();
  await assertProjectDirectoryIdentities(key, projectDefaults, assertCurrent);
  // Task-level paths were saved without a host identity by the local picker.
  const legacyRead = row.remoteHostId ? [] : parseLegacy(row.extraDirs);
  const legacyWrite = row.remoteHostId ? [] : parseLegacy(row.writableDirs);
  const read = [
    ...new Set([
      ...legacyRead,
      ...projectDefaults.filter((item) => item.access === 'read').map((item) => item.path),
    ]),
  ];
  const projectWrites = new Set(projectDefaults.filter(item => item.access === 'write').map(item => item.path));
  const write = row.remoteHostId
    ? [...projectWrites]
    : await excludeDirectoryGrantConflictsWithSlots([...new Set(legacyWrite)], read, [...projectWrites]);
  assertCurrent();
  if (row.remoteHostId && ((write.length && !session.capabilities.writableDirs?.supported)
    || (read.length && !session.capabilities.extraDirs.supported))) {
    throwIpcError('UNSUPPORTED_CAPABILITY', 'SSH project directory access unavailable');
  }
  inheritedSessions.set(session, null);
  if (session.capabilities.writableDirs?.supported)
    await session.setWritableDirs(write, row.remoteHostId ? { hostId: row.remoteHostId, directories: write } : undefined);
  assertCurrent();
  if (session.capabilities.extraDirs.supported) {
    if (row.remoteHostId)
      await session.setExtraDirs(read, null, { hostId: row.remoteHostId, directories: read });
    else
      await session.setExtraDirs(directoryGrantsForRuntime(read).extraDirs, libraryRootForRuntime(read));
  }
  assertCurrent();
  inheritedSessions.set(session, !row.remoteHostId && projectDefaults.length > 0 ? {
    activeDirs: write,
    projectDirs: projectWrites,
  } : null);
}
