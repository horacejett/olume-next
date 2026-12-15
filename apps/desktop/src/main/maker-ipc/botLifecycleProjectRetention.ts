import { and, eq, ne, or, sql } from 'drizzle-orm';

import { normalizeWorkingDirForStorage } from '../../shared/workingDir.js';
import { getActiveAppSession, isAppSessionBoundaryPending, ownerScopedUserDataPath } from '../appSessionState.js';
import { getCurrentDbClientSnapshot } from '../localDb/client/current.js';
import type { DbClient } from '../localDb/client/DbClient.js';
import { botProfiles, botSessionLinks, schedules, sessions } from '../localDb/schema.js';
import { escapeLikePattern } from '../localDb/workingDirHistoryFilter.js';
import { planProjectScheduleBindings } from '../scheduler-host/project-automation-loader.js';
import { inspectRetainedWorkspace, type RetentionWorkspaceInput } from './botDeleteProjectCore.js';

// Cindy #18026 的 worker 重绑定规则。只能替换完整目录前缀，不能改相邻项目或 SSH 路径。
function rewriteDir(value: string | null, oldDir: string, retained: string): string | null {
  const normalized = normalizeWorkingDirForStorage(value);
  if (normalized === null) return null;
  const prefix = normalized.slice(0, oldDir.length);
  const matches = process.platform === 'win32' ? prefix.toLowerCase() === oldDir.toLowerCase() : prefix === oldDir;
  if (!matches) return null;
  if (normalized.length === oldDir.length) return retained;
  if (normalized[oldDir.length] !== '/') return null;
  const suffix = normalized.slice(oldDir.length);
  if (suffix.split('/').includes('..')) throw new Error('INVALID_PROJECT_SUBDIRECTORY');
  return retained + suffix;
}

async function readBotDeletionSessions(
  db: DbClient['drizzle'],
  botId: string,
  oldDirs: readonly string[],
  retainedProjectDir: string,
  assertCurrent: () => void,
) {
  const links = await db
    .select({
      sessionId: botSessionLinks.sessionId, source: sessions.source, status: sessions.status,
      worktreePath: sessions.worktreePath, remoteHostId: sessions.remoteHostId,
    })
    .from(botSessionLinks)
    .leftJoin(sessions, eq(sessions.id, botSessionLinks.sessionId))
    .where(eq(botSessionLinks.botId, botId));
  assertCurrent();
  if (links.some(row => !row.source)) throw new Error('BOT_SESSION_UNAVAILABLE');
  const sessionIds = new Set(links.map(row => row.sessionId));
  const ownedSessionIds = new Set(links.filter(row => row.source === 'bot').map(row => row.sessionId));
  const worktrees = new Map<string, string>();
  for (const row of links) {
    if (row.status !== 'deleted' && !row.remoteHostId && row.worktreePath) {
      worktrees.set(row.sessionId, row.worktreePath);
    }
  }
  const projectSessionIds: string[] = [];
  const sessionBindings: { id: string; from: string; to: string }[] = [];
  function destination(value: string | null) {
    for (const oldDir of oldDirs) {
      const to = rewriteDir(value, oldDir, retainedProjectDir);
      if (to) return to;
    }
    return null;
  }
  const patterns = oldDirs.map(dir => (process.platform === 'win32' ? '%' : '') + escapeLikePattern(dir) + '%');
  const candidatePaths = [sessions.workingDir, sessions.worktreePath].map(column => {
    const storedPath = process.platform === 'win32' ? sql`replace(${column}, ${'\\'}, '/')` : column;
    return or(...patterns.map(pattern => sql`${storedPath} LIKE ${pattern} ESCAPE '!'`));
  });
  const rows = await db.select({
    id: sessions.id,
    source: sessions.source,
    workingDir: sessions.workingDir,
    worktreePath: sessions.worktreePath,
    remoteHostId: sessions.remoteHostId,
    botId: botSessionLinks.botId,
  }).from(sessions)
    .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, sessions.id))
    .where(and(ne(sessions.status, 'deleted'), or(...candidatePaths)));
  assertCurrent();
  for (const row of rows) {
    if (row.remoteHostId) continue;
    const to = destination(row.workingDir);
    if (!to && !destination(row.worktreePath)) continue;
    if ((row.botId && row.botId !== botId) || (row.source === 'bot' && !ownedSessionIds.has(row.id))) {
      throw new Error('BOT_PROJECT_OWNERSHIP_CONFLICT');
    }
    if (!ownedSessionIds.has(row.id)) projectSessionIds.push(row.id);
    if (row.worktreePath) worktrees.set(row.id, row.worktreePath);
    if (to && row.workingDir) sessionBindings.push({ id: row.id, from: row.workingDir, to });
  }
  return {
    sessionIds: [...sessionIds],
    ownedSessionIds: [...ownedSessionIds],
    projectSessionIds,
    unlinkedProjectSessionIds: projectSessionIds.filter(id => !sessionIds.has(id)),
    sessionBindings,
    worktrees: Array.from(worktrees, ([id, path]) => ({ id, path })),
    // 只记录需随项目迁移的工作树路径，不修改 Git 元数据或 worktrees.json。
    worktreeBindings: [...worktrees].flatMap(([id, from]) => {
      const to = destination(from);
      return to ? [{ id, from, to }] : [];
    }),
  };
}

/** 只读预检，不触发停用、删除、目录移动、重绑或工作树回收。此结果不能用作删除授权。 */
export async function prepareBotProjectRetention(input: RetentionWorkspaceInput & { assertCurrent?: () => void }) {
  const { botId, projectRoot, expectedWorkspaceIdentity, assertCurrent: assertEligible } = input;
  const owner = getActiveAppSession();
  const snapshot = getCurrentDbClientSnapshot();
  if (!owner.dataOwnerId || !snapshot || snapshot.userId !== owner.dataOwnerId || isAppSessionBoundaryPending()) {
    throw new Error('BOT_PROJECT_OWNER_UNAVAILABLE');
  }
  const ownerRoot = ownerScopedUserDataPath();
  const assertCurrent = () => {
    assertEligible?.();
    const active = getActiveAppSession();
    if (isAppSessionBoundaryPending() || active.dataOwnerId !== owner.dataOwnerId || active.generation !== owner.generation
      || getCurrentDbClientSnapshot() !== snapshot || ownerScopedUserDataPath() !== ownerRoot) {
      throw new Error('BOT_PROJECT_OWNER_CHANGED');
    }
  };
  const db = snapshot.client.drizzle;
  const readProfile = async () => {
    assertCurrent();
    const [profile] = await db.select({
      createdAt: botProfiles.createdAt, updatedAt: botProfiles.updatedAt,
      displayName: botProfiles.displayName, status: botProfiles.status,
    }).from(botProfiles).where(eq(botProfiles.id, botId)).limit(1);
    assertCurrent();
    if (!profile || profile.status === 'deleting') throw new Error('BOT_PROFILE_UNAVAILABLE');
    return profile;
  };

  const profile = await readProfile();
  const { verifyProfile, physicalProjectDir, ...project } = await inspectRetainedWorkspace({
    botId, projectRoot, expectedWorkspaceIdentity, ownerRoot, ownerId: owner.dataOwnerId,
    profileCreatedAt: profile.createdAt, displayName: profile.displayName, assertCurrent,
  });
  assertCurrent();
  // 历史记录可能存选中路径，也可能存物理路径。保留原始 from 供后续精确核对。
  const oldDirs = [...new Set([project.oldProjectDir, physicalProjectDir].map(dir => normalizeWorkingDirForStorage(dir)!))];
  const tasks = await readBotDeletionSessions(db, botId, oldDirs, project.retainedProjectDir, assertCurrent);
  const scheduleRows = await db.select({
    id: schedules.id, workingDir: schedules.workingDir, targetSessionId: schedules.targetSessionId,
    targetId: sessions.id, targetHost: sessions.remoteHostId, targetBot: botSessionLinks.botId,
    targetSource: sessions.source, targetStatus: sessions.status,
  }).from(schedules)
    .leftJoin(sessions, eq(sessions.id, schedules.targetSessionId))
    .leftJoin(botSessionLinks, eq(botSessionLinks.sessionId, schedules.targetSessionId));
  assertCurrent();
  const scheduleBindings = planProjectScheduleBindings(
    scheduleRows, oldDirs, project.retainedProjectDir, tasks.sessionBindings,
  );
  const moving = new Set(scheduleBindings.map(row => row.id));
  for (const row of scheduleRows) {
    if (!moving.has(row.id) || row.targetSessionId === null) continue;
    const requiresBotLink = row.targetSource === 'bot' || row.targetBot !== null;
    if (!row.targetId || row.targetHost || row.targetStatus === 'deleted'
      || (requiresBotLink && row.targetBot !== botId)) {
      throw new Error('BOT_SCHEDULE_TARGET_CONFLICT');
    }
  }
  const current = await readProfile();
  await verifyProfile();
  assertCurrent();
  if (current.createdAt !== profile.createdAt || current.updatedAt !== profile.updatedAt
    || current.displayName !== profile.displayName || current.status !== profile.status) {
    throw new Error('BOT_PROFILE_CHANGED');
  }

  return {
    botId,
    keepLocalProject: true,
    keepTaskHistory: true,
    preserveProjectSessions: true,
    recycleWorktrees: false,
    ...project,
    ...tasks,
    scheduleBindings,
  } as const;
}
