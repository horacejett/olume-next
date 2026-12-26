import fs from 'node:fs/promises';
import { lstatSync, renameSync, rmdirSync, type BigIntStats } from 'node:fs';
import path from 'node:path';
import { isRealPathWithinRoot } from './utils/readBoundedFile.js';
import { pinDirectory } from './utils/pinnedDirectory.js';
import { captureDirectory } from './utils/captureDirectory.js';
import type { ControlResult } from '@cindy/mcps';
import { isIpcErrorCode } from '../shared/ipc-errors.js';
import { workingDirEquals } from '../shared/workingDir.js';
import type { CreateProjectFromTaskResult, PreparedProjectFromTask, ProjectsRootState } from '../shared/projectsRoot.js';
import { createLogger } from './logger.js';
import { throwIpcError } from './utils/ipcValidate.js';

const log = createLogger('create-project-from-task');

// eslint-disable-next-line no-control-regex -- 排除不适合作为目录名的控制字符
const INVALID_NAME_CHAR = /[<>:"/\\|?*\u0000-\u001f]/;
// eslint-disable-next-line no-control-regex -- 从任务标题生成跨平台目录名
const INVALID_NAME_CHARS = /[<>:"/\\|?*\u0000-\u001f]/g;
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const MAX_NAME_LENGTH = 120;

export function validateProjectFolderName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (
    !name ||
    name.length > MAX_NAME_LENGTH ||
    name === '.' ||
    name === '..' ||
    INVALID_NAME_CHAR.test(name) ||
    /[. ]$/.test(name) ||
    WINDOWS_RESERVED_NAME.test(name)
  ) {
    throwIpcError('INVALID_PARAMS', 'Invalid project folder name.');
  }
  return name;
}

export function suggestProjectFolderName(title: string | null): string {
  const name = (title ?? '')
    .replace(INVALID_NAME_CHARS, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
    .replace(/[. ]+$/, '');
  return name && !WINDOWS_RESERVED_NAME.test(name) ? name : '';
}

interface MovedEntry {
  from: string;
  to: string;
  identity: BigIntStats;
  copied: boolean;
}

function checkEntry(file: string, identity: BigIntStats) {
  const entry = lstatSync(file, { bigint: true });
  if (!identity.ino || entry.dev !== identity.dev || entry.ino !== identity.ino || entry.birthtimeNs !== identity.birthtimeNs)
    throwIpcError('PRECONDITION_FAILED', 'Task entry changed.');
}

async function copyAcrossVolumes(from: string, to: string, check: () => void) {
  check();
  await fs.cp(from, to, {
    filter: () => { check(); return true; },
    recursive: true,
    errorOnExist: true,
    force: false,
    preserveTimestamps: true,
    verbatimSymlinks: true,
  });
}

async function moveEntry(from: string, to: string, check: () => void): Promise<MovedEntry> {
  check();
  const identity = lstatSync(from, { bigint: true });
  try {
    await fs.rename(from, to);
    return { from, to, identity, copied: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error;
  }
  const checkSource = () => { check(); checkEntry(from, identity); };
  try {
    await copyAcrossVolumes(from, to, checkSource);
  } catch (error) {
    checkSource();
    await fs.rm(to, { recursive: true, force: true });
    throw error;
  }
  checkSource();
  const copy = lstatSync(to, { bigint: true });
  await fs.rm(from, { recursive: true, force: true }).catch((error: NodeJS.ErrnoException) => {
    log.warn('moved entry left a source copy behind', { code: error.code });
  });
  return { from, to, identity: copy, copied: true };
}

async function restoreEntries(moved: MovedEntry[], check: () => void) {
  for (const { from, to, identity, copied } of moved.reverse()) {
    try {
      const verify = () => { check(); checkEntry(to, identity); };
      verify();
      if (lstatSync(from, { bigint: true, throwIfNoEntry: false }))
        throwIpcError('ALREADY_EXISTS', 'Task entry already exists.');
      if (copied) {
        await copyAcrossVolumes(to, from, verify);
        verify();
        await fs.rm(to, { recursive: true });
      } else {
        renameSync(to, from);
      }
    } catch (error) {
      log.warn('could not move an entry back after a failed project creation', { code: (error as NodeJS.ErrnoException).code });
    }
  }
}

function unwrap<T extends object>(result: ControlResult<T, string>): T {
  if (result.ok) return result;
  throwIpcError(isIpcErrorCode(result.errorCode) ? result.errorCode : 'INTERNAL', result.message);
}

export interface TaskForProjectCreation {
  title: string | null;
  projectDir?: string | null;
  workingDir: string | null;
  workspaceKind: string | null;
}

export interface CreateProjectFromTaskDeps {
  withTaskLock<T>(sessionId: string, run: () => Promise<T>): Promise<T>;
  readTask(sessionId: string): Promise<TaskForProjectCreation>;
  assertMovable(sessionId: string): Promise<void>;
  isManagedDialogueWorkspace(workingDir: string, sessionId: string): boolean;
  validateProjectDirectory(directory: string): Promise<ControlResult<{ workingDir: string }, string>>;
  registerProject(sessionId: string, directory: string, check?: () => void): Promise<
    ControlResult<{ workingDir: string }, string> & { writeDispatched?: boolean }
  >;
  hideProject(directory: string, check?: () => void): Promise<void>;
  moveTask(sessionId: string, directory: string, check?: () => void): Promise<ControlResult<CreateProjectFromTaskResult['session'], string>>;
}

export interface ProjectActionScope {
  document: object;
  chooseDirectory?(): Promise<string | null>;
  assertCurrent(): void;
  assertDelivery(): void;
}

export async function createProjectFromTask(
  deps: CreateProjectFromTaskDeps,
  input: { sessionId: string; name: string; parentDir: string; createParent: boolean },
  scope?: ProjectActionScope,
): Promise<CreateProjectFromTaskResult> {
  const name = validateProjectFolderName(input.name);
  const parent = captureDirectory(input.parentDir);
  let pinned = parent;
  let child: typeof parent | undefined;
  let sourceIdentity: typeof parent | undefined;
  const checkDirectories = () => {
    parent.check();
    if (pinned !== parent) pinned.check();
    child?.check();
    sourceIdentity?.check();
  };
  const check = () => {
    scope?.assertCurrent();
    checkDirectories();
  };
  check();
  return deps.withTaskLock(input.sessionId, async () => {
    check();
    await deps.assertMovable(input.sessionId);
    check();
    const task = await deps.readTask(input.sessionId);
    const source =
      task.workspaceKind === 'dialogue' && task.workingDir && deps.isManagedDialogueWorkspace(task.workingDir, input.sessionId)
        ? task.workingDir
        : null;
    check();
    if (source) {
      sourceIdentity = captureDirectory(source);
      if (isRealPathWithinRoot(parent.physical, sourceIdentity.physical)) {
        throwIpcError('PRECONDITION_FAILED', '请选择对话目录以外的项目位置。');
      }
      if (!lstatSync(source).isDirectory() || !lstatSync(path.dirname(source)).isDirectory()) {
        throwIpcError('PRECONDITION_FAILED', '对话目录已更改，请检查后重试。');
      }
    }
    if (input.createParent) await fs.mkdir(input.parentDir, { recursive: true });
    check();
    pinned = captureDirectory(input.parentDir);
    const target = path.join(input.parentDir, name);
    try {
      await fs.mkdir(target);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') throwIpcError('ALREADY_EXISTS', 'A folder with this name already exists.');
      if (code === 'ENOENT') throwIpcError('PRECONDITION_FAILED', 'The project location is unavailable.');
      throw error;
    }
    checkDirectories();
    child = captureDirectory(target);
    const moved: MovedEntry[] = [];
    let taskPin: ReturnType<typeof pinDirectory> | undefined;
    let projectPin: ReturnType<typeof pinDirectory> | undefined;
    let registrationUnconfirmed = false;
    let registered: string | null = null;
    let movingTask = false;
    try {
      check();
      const { workingDir } = unwrap(await deps.validateProjectDirectory(target));
      check();
      if (sourceIdentity) {
        lstatSync(sourceIdentity.physical, { bigint: true });
        taskPin = pinDirectory(sourceIdentity.physical, sourceIdentity.physical, { allowChildChanges: true });
        projectPin = pinDirectory(pinned.physical, child.physical, { allowChildChanges: true });
        check();
        for (const name of await fs.readdir(taskPin.path)) {
          const entry = await moveEntry(path.join(taskPin.path, name), path.join(projectPin.path, name), check);
          moved.push(entry);
          check();
          checkEntry(entry.to, entry.identity);
        }
      }
      check();
      registrationUnconfirmed = true;
      const result = await deps.registerProject(input.sessionId, workingDir, ...(scope ? [check] : []));
      registrationUnconfirmed = !result.ok && (result.writeDispatched ?? !!scope);
      registered = unwrap(result).workingDir;
      check();
      movingTask = true;
      const { workingDir: cwd, projectDir } = unwrap(await deps.moveTask(input.sessionId, registered, ...(scope ? [check] : [])));
      scope?.assertDelivery();
      return { workingDir: registered, session: { workingDir: cwd, projectDir }, movedEntries: moved.length };
    } catch (error) {
      if (registrationUnconfirmed) throw error;
      if (movingTask && registered) {
        scope?.assertDelivery();
        const directory = registered;
        const committed = await deps.readTask(input.sessionId).then(
          (task) => task.workspaceKind === 'project' && workingDirEquals(task.projectDir ?? task.workingDir, directory)
            ? { workingDir: task.workingDir, projectDir: task.projectDir ?? null }
            : false,
          () => null,
        );
        scope?.assertDelivery();
        if (committed) return { workingDir: directory, session: committed, movedEntries: moved.length };
        if (committed === null) {
          log.warn('task move outcome unknown; keeping files in the new project folder');
          throw error;
        }
      }
      const checkRecovery = registered ? check : checkDirectories;
      checkRecovery();
      await restoreEntries(moved, checkRecovery);
      if (registered) {
        check();
        await deps.hideProject(registered, ...(scope ? [check] : [])).catch((hideError: unknown) => {
          log.warn('could not remove the project after a failed creation', { error: String(hideError) });
        });
      }
      projectPin?.close();
      projectPin = undefined;
      checkRecovery();
      try {
        rmdirSync(child.physical);
      } catch (cleanupError) {
        log.warn('项目创建失败，保留无法清理的目录', { code: (cleanupError as NodeJS.ErrnoException).code });
      }
      throw error;
    } finally {
      projectPin?.close();
      taskPin?.close();
    }
  });
}

export function projectTaskId(value: unknown) {
  if (typeof value !== 'string' || !value || value.length > 256) {
    throwIpcError('INVALID_PARAMS', 'sessionId must be a task id.');
  }
  return value;
}

export function createProjectFromTaskHandlers(deps: {
  service: CreateProjectFromTaskDeps;
  resolveRoot(): Promise<ProjectsRootState>;
  chooseDirectory(): Promise<string | null>;
  writeRoot(directory: string, check?: () => void): Promise<void>;
}) {
  const standalone = {};
  const pickedDirectories = new WeakMap<object, Map<string, () => void>>();
  const picks = (document: object) => {
    let dirs = pickedDirectories.get(document);
    if (!dirs) {
      dirs = new Map();
      pickedDirectories.set(document, dirs);
    }
    return dirs;
  };
  const pathKey = (dir: string) => {
    const normalized = path.normalize(dir);
    return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  };
  async function chooseParent(scope?: ProjectActionScope): Promise<string | null> {
    scope?.assertCurrent();
    const selected = await (scope?.chooseDirectory ?? deps.chooseDirectory)();
    scope?.assertCurrent();
    if (!selected) return null;
    const identity = captureDirectory(selected);
    picks(scope?.document ?? standalone).set(pathKey(selected), () => {
      scope?.assertCurrent();
      identity.check();
    });
    return path.normalize(selected);
  }
  return {
    prepare: async (sessionId: unknown): Promise<PreparedProjectFromTask> => {
      const id = projectTaskId(sessionId);
      const [task, root] = await Promise.all([deps.service.readTask(id), deps.resolveRoot()]);
      return {
        suggestedName: suggestProjectFolderName(task.title),
        root,
        movesFiles:
          task.workspaceKind === 'dialogue' &&
          !!task.workingDir &&
          deps.service.isManagedDialogueWorkspace(task.workingDir, id),
      };
    },
    chooseParent: () => chooseParent(),
    chooseParentForDocument: chooseParent,
    pickedDirectory: (directory: string, scope: ProjectActionScope) =>
      picks(scope.document).get(pathKey(directory)),
    create: async (input: unknown, writeRoot = deps.writeRoot, scope?: ProjectActionScope) => {
      scope?.assertCurrent();
      const value = (input ?? {}) as Record<string, unknown>;
      const sessionId = projectTaskId(value.sessionId);
      if (typeof value.parentDir !== 'string') throwIpcError('INVALID_PARAMS', 'parentDir is required.');
      const parentDir = path.normalize(value.parentDir);
      const root = await deps.resolveRoot();
      const isRoot = pathKey(parentDir) === pathKey(root.path);
      scope?.assertCurrent();
      const picked = picks(scope?.document ?? standalone).get(pathKey(parentDir));
      picked?.();
      if (!isRoot && !picked) {
        throwIpcError('INVALID_PARAMS', 'Choose the project location with the folder picker.');
      }
      const result = await createProjectFromTask(deps.service, {
        sessionId,
        name: typeof value.name === 'string' ? value.name : '',
        parentDir,
        createParent: isRoot && root.source === 'default',
      }, scope);
      if (value.remember === true && !(isRoot && root.source === 'setting')) {
        try {
          scope?.assertCurrent();
          if (scope) await writeRoot(parentDir, scope.assertCurrent);
          else await writeRoot(parentDir);
        } catch (error) {
          log.warn('项目已创建，但未保存默认目录', { code: (error as NodeJS.ErrnoException).code });
        }
      }
      scope?.assertDelivery();
      return result;
    },
  };
}
