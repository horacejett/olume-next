import {
  projectAliasesForSessionList,
  type CachedProjectAliases,
} from '@cindy/maker-shared/project-alias-sync';

import { sessionTaskProjectDirectory } from '@cindy/maker-shared/worktree-paths';

/** 长文本字段（标题、预览和路径）统一截断。 */
export const MAX_CACHED_TEXT_CHARS = 240;

interface ProjectCacheSession {
  workingDir?: unknown;
  workspaceKind?: unknown;
  remoteHostId?: unknown;
  cachedProjectMuteExcluded?: boolean;
  taskProjectDir?: unknown;
  projectDir?: unknown;
  companion?: unknown;
}

// 去掉主机和任务归属字段后，必须仍能从工作目录还原同一项目，否则不能套用同名目录的静音。
export function excludeCachedProjectMute(session: ProjectCacheSession): boolean {
  if (session.cachedProjectMuteExcluded === true || session.remoteHostId) return true;
  const workingDir = session.workingDir;
  if (typeof workingDir !== 'string' || !workingDir) return false;
  if (workingDir.length > MAX_CACHED_TEXT_CHARS) return true;
  const companion = session.companion as { taskProjectDir?: unknown } | null;
  const override = session.taskProjectDir ?? companion?.taskProjectDir ?? session.projectDir;
  return override != null && override !== sessionTaskProjectDirectory({ workingDir });
}

// 仅保存已入选任务的本机项目静音键，不随列表持久化 SSH 主机、别名、图标和编辑能力。
export function sessionListProjectMutes(
  raw: unknown,
  sessions: readonly ProjectCacheSession[],
): CachedProjectAliases | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const { platform, mutedProjects } = raw as { platform?: unknown; mutedProjects?: unknown };
  if (platform !== 'darwin' && platform !== 'win32' && platform !== 'linux') return undefined;
  if (!Array.isArray(mutedProjects) || !mutedProjects.length) return undefined;
  const validMutes = mutedProjects.filter((key): key is string =>
    typeof key === 'string' && key.startsWith('local:') && key.length <= MAX_CACHED_TEXT_CHARS + 'local:'.length);
  if (!validMutes.length) return undefined;
  const projects = sessions.flatMap(session => {
    const dir = session.workingDir;
    if (session.workspaceKind === 'dialogue' || typeof dir !== 'string' || !dir || excludeCachedProjectMute(session)) return [];
    return [{ workingDir: dir }];
  });
  return projectAliasesForSessionList({ aliases: [], platform, mutedProjects: validMutes }, projects);
}
