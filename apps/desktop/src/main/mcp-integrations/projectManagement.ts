import path from 'node:path';
import { getDbClient } from '../localDb/client/current.js';
import { listRecentWorkdirs } from '../localDb/ipc/recentWorkdirs.js';
import { listProjectAliases, upsertProjectAlias } from '../localDb/ipc/projectAliases.js';
import { recentWorkdirs } from '../localDb/schema.js';
import { loadSidebarSettingsSnapshot, setLocalProjectHidden } from '../sidebarSettingsStore.js';
import { projectKeyComparisonKey } from '../../shared/projectKeys.js';
import { throwIpcError } from '../utils/ipcValidate.js';
import {
  validateExistingLocalProjectDirectory,
  validateLocalProjectDirectory,
  withLocalProjectContext,
  type LocalProjectContext,
} from './createProject.js';

const identity = (directory: string) =>
  projectKeyComparisonKey(`local:${directory}`, process.platform);

/** Metadata edits remain usable even when a registered directory is temporarily offline. */
async function requireRegisteredProject(
  context: Pick<LocalProjectContext, 'client' | 'assertCurrent'>,
  directory: string,
): Promise<string> {
  const rows = await context.client.drizzle
    .select({ path: recentWorkdirs.path })
    .from(recentWorkdirs);
  context.assertCurrent();
  const match = rows.find((row) => identity(row.path) === identity(directory));
  if (!match)
    throwIpcError(
      'NOT_FOUND',
      'Project is not registered. Use list_projects to find it or create_project to add it.',
    );
  return match.path;
}

/** 远程 Host 没有本机 caller。复用已登记项目和可见性校验，账号由调用端持有。 */
export async function resolveHandoffProject(
  input: { projectDir?: string | null; workingDir?: string },
  assertCurrent: () => void,
) {
  assertCurrent();
  let selected = input.projectDir;
  if (selected === undefined && input.workingDir) {
    // 本分支把目录本身用作项目标识，只有精确匹配的可见项目可以自动归组。
    const rows = await getDbClient().drizzle.select({ path: recentWorkdirs.path }).from(recentWorkdirs);
    assertCurrent();
    const key = identity(path.normalize(input.workingDir));
    const visible = !loadSidebarSettingsSnapshot().hiddenProjectKeys.some(
      hidden => projectKeyComparisonKey(hidden, process.platform) === key,
    );
    selected = visible ? rows.find(row => identity(row.path) === key)?.path : null;
  }
  if (selected == null) return { ok: true as const, projectDir: null };
  const directory = validateLocalProjectDirectory(selected);
  if (!directory.ok) return directory;
  const projectDir = await requireRegisteredProject({ client: getDbClient(), assertCurrent }, directory.workingDir);
  const hidden = loadSidebarSettingsSnapshot().hiddenProjectKeys.some(
    (key) => projectKeyComparisonKey(key, process.platform) === identity(projectDir),
  );
  if (hidden)
    return {
      ok: false as const,
      errorCode: 'INVALID_ARGS',
      message:
        '项目已移除，请选择 list_projects 中的可见项目；确需恢复时显式调用 create_project。',
    };
  const checked = await validateExistingLocalProjectDirectory(projectDir);
  assertCurrent();
  if (!checked.ok) return checked;
  if (input.workingDir !== undefined && identity(path.normalize(input.workingDir)) !== identity(projectDir)) {
    return { ok: false as const, errorCode: 'INVALID_ARGS', message: '当前版本的工作目录须与所选项目一致。' };
  }
  return { ok: true as const, projectDir };
}

export async function listProjects(params: {
  callerSessionId: string;
  includeHidden: boolean;
  offset: number;
  limit: number;
}) {
  return withLocalProjectContext(params.callerSessionId, async (context) => {
    const [directories, aliases] = await Promise.all([
      listRecentWorkdirs(context.client),
      listProjectAliases(context.client),
    ]);
    context.assertCurrent();
    const hidden = new Set(
      loadSidebarSettingsSnapshot().hiddenProjectKeys.map((key) =>
        projectKeyComparisonKey(key, process.platform),
      ),
    );
    const names = new Map<string | null, string>();
    // Aliases arrive newest first; keep that choice for legacy Windows variants.
    for (const row of aliases) {
      const key = projectKeyComparisonKey(row.projectKey, process.platform);
      if (!names.has(key)) names.set(key, row.alias);
    }
    const projects = directories
      .map((row) => {
        const key = identity(row.path);
        const alias = names.get(key) ?? null;
        return {
          workingDir: row.path,
          directoryName: path.basename(row.path) || row.path,
          alias,
          hidden: hidden.has(key),
          exists: row.exists,
          lastUsedAt: row.lastUsedAt,
        };
      })
      .filter((row) => params.includeHidden || !row.hidden);
    const end = params.offset + params.limit;
    return {
      ok: true as const,
      projects: projects.slice(params.offset, end),
      total: projects.length,
      nextOffset: end < projects.length ? end : null,
    };
  });
}

export async function renameProject(params: {
  callerSessionId: string;
  workingDir: string;
  name: string;
}) {
  const directory = validateLocalProjectDirectory(params.workingDir);
  if (!directory.ok) return directory;
  return withLocalProjectContext(params.callerSessionId, async (context) => {
    const workingDir = await requireRegisteredProject(context, directory.workingDir);
    const saved = await upsertProjectAlias(
      `local:${workingDir}`,
      params.name,
      process.platform,
      context,
    );
    return {
      ok: true as const,
      workingDir,
      alias: saved?.alias ?? null,
    };
  });
}

export async function removeProject(params: { callerSessionId: string; workingDir: string }) {
  const directory = validateLocalProjectDirectory(params.workingDir);
  if (!directory.ok) return directory;
  return withLocalProjectContext(params.callerSessionId, async (context) => {
    const workingDir = await requireRegisteredProject(context, directory.workingDir);
    await setLocalProjectHidden(workingDir, true, context.owner);
    return { ok: true as const, workingDir, removed: true };
  });
}
