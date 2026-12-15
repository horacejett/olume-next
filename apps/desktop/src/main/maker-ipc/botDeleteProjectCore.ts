import { createHash } from 'node:crypto';
import { promises as fs, type BigIntStats } from 'node:fs';
import path from 'node:path';

import { PROJECT_AUTOMATION_REL_SEGMENTS } from '../../shared/projectAutomationPaths.js';
import { normalizeWorkingDirForStorage } from '../../shared/workingDir.js';
import { isProjectAutomationsFile } from '../scheduler-host/project-automation-loader.js';
import { isRealPathWithinRoot, readBoundedFileNoFollow } from '../utils/readBoundedFile.js';
import { botProfileDir } from './botProfileFolder.js';

// Cindy #18026 的目录提升与定时任务解绑。此处只读，不创建、移动或清理任何目录。
function projectCreationFolderName(input: string): string {
  const name = input
    .split('')
    .map(char => char.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(char) ? '-' : char)
    .join('')
    .trim()
    .slice(0, 80)
    .replace(/[. ]+$/, "");
  return !name ||
    name === "." ||
    name === ".." ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
    ? "Project"
    : name;
}

async function entry(file: string) {
  return fs.lstat(file, { bigint: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
}

function workspaceEntryIdentity(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.birthtimeNs}`;
}

function numberedFolder(name: string, suffix: number): string {
  return suffix === 1 ? name : `${name}-${suffix}`;
}

async function allocateRetainedProjectDir(
  rootDir: string,
  displayName: string,
  assertCurrent: () => void,
): Promise<string> {
  const baseName = projectCreationFolderName(displayName || 'Project');
  for (let suffix = 1; ; suffix += 1) {
    assertCurrent();
    const candidate = path.join(rootDir, numberedFolder(baseName, suffix));
    if (!await entry(candidate)) return candidate;
  }
}

async function readOptionalFile(
  root: string,
  segments: readonly string[],
  limit = Number.MAX_SAFE_INTEGER,
): Promise<string | null> {
  // 先逐级确认真实目录。只检查最终文件会把指向其他账号的空目录链接当成无配置。
  let parent = root;
  for (const segment of segments.slice(0, -1)) {
    parent = path.join(parent, segment);
    const directory = await entry(parent);
    if (!directory) return null;
    if (!directory.isDirectory()) throw new Error('INVALID_RETAINED_PROJECT_FILE');
  }
  const file = path.join(root, ...segments);
  const stat = await entry(file);
  if (!stat) return null;
  if (!stat.isFile()) throw new Error('INVALID_RETAINED_PROJECT_FILE');
  const bytes = await readBoundedFileNoFollow(file, Math.min(Number(stat.size), limit), {
    containWithin: root, rejectHardLinks: true, nonBlocking: true, verifyContentStability: true,
  });
  if (!bytes) throw new Error('INVALID_RETAINED_PROJECT_FILE');
  return bytes.toString('utf8');
}

/** 只返回需要写入的新文本。无配置或已解绑时无需修改。 */
function detachTeammateModelFromProjectAutomations(raw: string | null): string | null {
  if (raw === null) return null;
  const parsed: unknown = JSON.parse(raw);
  if (!isProjectAutomationsFile(parsed)) throw new Error('INVALID_AUTOMATIONS');
  let changed = false;
  const nextSchedules = parsed.schedules.map((item) => {
    if (!('followTeammateModel' in item)) return item;
    changed = true;
    const rest = { ...item };
    delete rest.followTeammateModel;
    return rest;
  });
  return changed ? `${JSON.stringify({ ...parsed, schedules: nextSchedules }, null, 2)}\n` : null;
}

export interface RetentionWorkspaceInput {
  botId: string;
  projectRoot: string;
  /** 上一次预检的账号、档案、目标及原目录指纹，仅供对照重试。 */
  expectedWorkspaceIdentity?: string;
}

export async function inspectRetainedWorkspace(input: RetentionWorkspaceInput & {
  ownerRoot: string;
  ownerId: string;
  profileCreatedAt: number;
  displayName: string;
  assertCurrent: () => void;
}) {
  const { ownerRoot, botId, displayName, assertCurrent } = input;
  assertCurrent();
  const home = botProfileDir(ownerRoot, botId);
  if (!path.isAbsolute(input.projectRoot) || path.basename(home) !== botId) throw new Error('INVALID_RETAINED_PROJECT_DIR');
  // Cindy #18421 允许整体重定位数据目录，内部 owners 不得另行跳转。
  const selected = path.dirname(path.dirname(ownerRoot));
  const physical = await fs.realpath(selected);
  const profile = await entry(physical);
  const owners = path.join(physical, 'owners');
  if (!profile?.isDirectory() || !profile.ino || !(await entry(owners))?.isDirectory()) {
    throw new Error('BOT_PROFILE_ROOT_CHANGED');
  }
  const profileIdentity = workspaceEntryIdentity(profile);
  assertCurrent();
  const realHome = await fs.realpath(home);
  assertCurrent();
  if (realHome !== path.join(owners, path.basename(ownerRoot), 'bots', botId)) throw new Error('BOT_HOME_IS_REDIRECTED');

  // 预检可能跨多次数据库读取，返回计划前再核对选中路径及原物理目录。
  async function verifyProfile() {
    assertCurrent();
    const original = await entry(physical);
    const active = await fs.stat(selected, { bigint: true });
    if (!original?.isDirectory() || workspaceEntryIdentity(original) !== profileIdentity
      || workspaceEntryIdentity(active) !== profileIdentity || !(await entry(owners))?.isDirectory()
      || await fs.realpath(home) !== realHome) throw new Error('BOT_PROFILE_ROOT_CHANGED');
  }

  const root = await fs.realpath(input.projectRoot);
  assertCurrent();
  if (isRealPathWithinRoot(root, owners) || !(await entry(root))?.isDirectory()) {
    throw new Error('INVALID_RETAINED_PROJECT_DIR');
  }
  assertCurrent();
  const receipt = await readOptionalFile(realHome, ['.cindy-retained-project'], 16_384);
  // Windows 的存储路径采用正斜杠。只还原分隔符，保留后续对 .. 等异常路径的校验。
  const previousTarget = receipt?.replaceAll('/', path.sep) ?? null;
  assertCurrent();
  if (previousTarget !== null && (!path.isAbsolute(previousTarget) || path.dirname(previousTarget) !== root
    || path.resolve(previousTarget) !== previousTarget || isRealPathWithinRoot(previousTarget, owners))) {
    throw new Error('INVALID_RETAINED_PROJECT_DIR');
  }
  const oldProjectDir = path.join(home, 'workspace');
  const source = path.join(realHome, 'workspace');
  const current = await entry(source);
  assertCurrent();
  // 当前分支没有上游的工作区迁移锁与验证过的跳转记录，不跟随外部链接。
  if (current && !current.isDirectory()) throw new Error('BOT_WORKSPACE_IS_REDIRECTED');
  if (!current && !previousTarget) throw new Error('BOT_WORKSPACE_UNAVAILABLE');
  const retained = previousTarget ?? await allocateRetainedProjectDir(root, displayName, assertCurrent);
  assertCurrent();
  const target = await entry(retained);
  if (current && target) throw new Error('RETAINED_PROJECT_DIR_UNAVAILABLE');
  const workspace = current ? source : retained;
  const stat = current ?? target;
  if (!stat?.isDirectory() || !stat.dev || !stat.ino) throw new Error('RETAINED_PROJECT_DIR_UNAVAILABLE');
  // 同一目录可能被移动，同一 botId 可能被重建。重试前同时核对初次预检的上下文。
  const retainedProjectDir = normalizeWorkingDirForStorage(retained)!;
  const directoryIdentity = workspaceEntryIdentity(stat);
  const workspaceIdentity = createHash('sha256').update(JSON.stringify([
    input.ownerId, profileIdentity, realHome, botId, input.profileCreatedAt, retainedProjectDir, directoryIdentity,
  ])).digest('hex');
  const isRetry = !current || input.expectedWorkspaceIdentity !== undefined;
  if (isRetry && input.expectedWorkspaceIdentity !== workspaceIdentity) {
    throw new Error('RETAINED_PROJECT_IDENTITY_CHANGED');
  }
  assertCurrent();
  const raw = await readOptionalFile(workspace, PROJECT_AUTOMATION_REL_SEGMENTS);
  const verified = await entry(workspace);
  assertCurrent();
  if (!verified?.isDirectory() || workspaceEntryIdentity(verified) !== directoryIdentity) {
    throw new Error('RETAINED_PROJECT_IDENTITY_CHANGED');
  }
  return {
    verifyProfile,
    oldProjectDir,
    physicalProjectDir: source,
    retainedProjectDir,
    workspaceIdentity,
    automationContent: detachTeammateModelFromProjectAutomations(raw),
  };
}
