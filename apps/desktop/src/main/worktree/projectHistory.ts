import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { BrowserWindow, dialog, type IpcMainInvokeEvent, type WebContents, type WebFrameMain } from 'electron';
import { z } from 'zod';
import {
  assertProjectRoot, assertProjectRootSync, captureProjectRoot, resolvePersistedProjectRoot, sameProjectRootIdentity,
  type ProjectRootIdentity,
} from '@cindy/maker-core/project-root-identity';
import type { ProjectHistoryRequest, ProjectHistoryResult } from '../../shared/projectHistory.js';
import { projectKeyComparisonKey } from '../../shared/projectKeys.js';
import {
  activeOwnerScopeKey, getActiveDataOwnerPushStamp, isAppSessionBoundaryPending, onAppSessionInvalidated,
} from '../appSessionState.js';
import { isDeviceLinkInvoke } from '../device-link/invoke-context.js';
import { t } from '../i18n.js';
import { getCurrentDbClientSnapshot, type CurrentDbClientSnapshot } from '../localDb/client/current.js';
import {
  hasRecentWorkdir, normalizeRecentWorkdirPath, registrationGeneration,
} from '../localDb/ipc/recentWorkdirsCore.js';
import { readAtResourceRootGrants } from '../projectDirectoryStore.js';
import { assertTrustedAppRendererEvent } from '../security/trustedAppRenderer.js';
import { loadSidebarSettingsSnapshot } from '../sidebarSettingsStore.js';

// 仅公开 #24940 的三种历史操作。文件内容、任意 Git 参数、写入和检出均不经此 IPC。
const commitId = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const requestSchema = z.object({
  baseRepo: z.string().min(1),
  branch: z.string().min(1),
  operation: z.enum(['snapshot_log', 'snapshot_show', 'snapshot_branches']),
  openId: z.uuid().optional(),
  snapshotId: z.uuid().optional(),
  sha: commitId.optional(),
  offset: z.number().int().nonnegative().optional(),
  limit: z.number().int().positive().optional(),
}).strict();

const itemSchemas = {
  snapshot_log: z.object({ sha: commitId, subject: z.string() }),
  snapshot_show: z.object({ path: z.string(), status: z.enum(['A', 'M', 'D']) }),
  snapshot_branches: z.object({ branch: z.string() }),
};

interface Preview {
  id: string;
  scope: string;
  epoch: number;
  registration: ReturnType<typeof registrationGeneration>;
  repo: string;
  branch: string;
  root: ProjectRootIdentity;
  metadata: ProjectRootIdentity;
  registered: boolean;
  commit: string;
}

// 分支弹层在同一页面只有一个。新打开、关闭、主框架更换或切号都令旧查询失效。
interface Page {
  frame: WebFrameMain;
  openId?: string;
  preview?: Preview;
}
let pages = new WeakMap<WebContents, Page>();
const observed = new WeakSet<WebContents>();
let observingSession = false;

function observeWindow(sender: WebContents): void {
  if (observed.has(sender)) return;
  if (!observingSession) {
    onAppSessionInvalidated(() => { pages = new WeakMap(); });
    observingSession = true;
  }
  // 同地址重载时 Electron 可能沿用 WebFrameMain。页内锚点跳转不影响当前预览。
  const revoke = () => { pages.delete(sender); };
  sender.on('did-start-navigation', (details, _url, same, main) => {
    if ((details.isMainFrame ?? main) && !(details.isSameDocument ?? same)) revoke();
  });
  sender.on('render-process-gone', revoke);
  sender.once('destroyed', revoke);
  observed.add(sender);
}

function normalizeRepo(value: string): string | null {
  if (!path.isAbsolute(value) || /^[\\/]{2}/.test(value) || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
    || value.split(/[\\/]/).some(part => part === '.' || part === '..')) return null;
  if (process.platform !== 'win32' && value.includes('\\')) return null;
  const repo = normalizeRecentWorkdirPath(value);
  if (!repo || repo !== value.replaceAll('\\', '/') || path.parse(repo).root === repo) return null;
  return repo;
}

function primaryGrant(repo: string): ProjectRootIdentity | undefined {
  return readAtResourceRootGrants([repo]).find(entry => !entry.attachmentScope)?.root;
}

async function confirmHistory(event: IpcMainInvokeEvent, repo: string): Promise<boolean> {
  const parent = BrowserWindow.fromWebContents(event.sender);
  if (!parent || parent.isDestroyed()) return false;
  const title = t('newChat.projectHistory.confirmTitle');
  const response = await dialog.showMessageBox(parent, {
    type: 'question', title, message: title,
    detail: t('newChat.projectHistory.confirmDetail') + '\n\n' + repo,
    buttons: [t('projectSettings.cancel'), t('newChat.projectHistory.confirm')],
    cancelId: 0, defaultId: 0,
  });
  return response.response === 1;
}

function stillRegistered(registration: Preview['registration'], repo: string): boolean {
  let entry = registration;
  while (entry.removal) {
    if (path.relative(entry.removal.path, repo) === '') return false;
    entry = entry.removal.next;
  }
  return true;
}

async function registeredProject(repo: string, db: CurrentDbClientSnapshot): Promise<boolean> {
  if (!await hasRecentWorkdir(repo, db.client)) return false;
  const key = projectKeyComparisonKey('local:' + repo, process.platform);
  const sidebar = loadSidebarSettingsSnapshot();
  return !!key && sidebar.dataOwnerId === db.userId &&
    !sidebar.hiddenProjectKeys.some(value => projectKeyComparisonKey(value, process.platform) === key);
}

function guardGit(current: () => boolean, metadata: ProjectRootIdentity) {
  return () => {
    if (!current()) throw new Error('项目预览已失效');
    // 实际启动之前核验 .git 和包括项目本身在内的整条父目录链。
    assertProjectRootSync(metadata);
  };
}

async function checkPreview(preview: Preview, db: CurrentDbClientSnapshot, current: () => boolean) {
  if (!current() || !await registeredProject(preview.repo, db) || !current()) return false;
  const saved = primaryGrant(preview.repo);
  if (preview.registered !== !!saved) return false;
  if (saved && !sameProjectRootIdentity(await resolvePersistedProjectRoot(saved), preview.root)) return false;
  await assertProjectRoot(preview.metadata);
  await assertProjectRoot(preview.root);
  return current();
}

async function queryHistory(
  event: IpcMainInvokeEvent, frame: WebFrameMain, db: CurrentDbClientSnapshot, request: ProjectHistoryRequest,
): Promise<ProjectHistoryResult> {
  const { branch, operation, openId, snapshotId, sha, offset, limit } = request;
  const repo = normalizeRepo(request.baseRepo);
  const unavailable = { ok: false, reason: 'unavailable' } as const;
  const expired = { ok: false, reason: 'expired' } as const;
  if (!repo || (openId && snapshotId)) return unavailable;
  // 首次点击只允许从菜单分支固定版本，不能让调用方任意指定仓内对象。
  if (!snapshotId && (operation !== 'snapshot_log' || sha || offset)) return unavailable;
  const { sender } = event;
  const page: Page | undefined = snapshotId ? pages.get(sender) : { frame, openId };
  if (!page || frame !== page.frame) return expired;
  if (!snapshotId) {
    observeWindow(sender);
    pages.set(sender, page);
  }
  const scope = activeOwnerScopeKey();
  const registration = registrationGeneration(db.client);
  const current = () => {
    assertTrustedAppRendererEvent(event);
    return pages.get(sender) === page && event.senderFrame === frame && !isAppSessionBoundaryPending()
      && scope === activeOwnerScopeKey() && getCurrentDbClientSnapshot() === db
      && db.userId === getActiveDataOwnerPushStamp().dataOwnerId && stillRegistered(registration, repo);
  };
  const expire = () => {
    if (pages.get(sender) === page) pages.delete(sender);
    return expired;
  };
  let preview = page.preview;
  if (snapshotId) {
    if (!preview || preview.id !== snapshotId || preview.repo !== repo || preview.branch !== branch) return expired;
    if (preview.scope !== scope || preview.epoch !== db.clientEpoch || !stillRegistered(preview.registration, repo)) {
      return expire();
    }
  } else {
    if (!current() || !await registeredProject(repo, db) || !current()) return unavailable;
    const saved = primaryGrant(repo);
    // 旧项目只有最近目录记录。确认只在本次预览有效，不补写授权或其他设置。
    const root = saved ? await resolvePersistedProjectRoot(saved) : await captureProjectRoot(repo);
    if (!current()) return expired;
    if (!saved && !await confirmHistory(event, root.canonical)) return { ok: false, reason: 'cancelled' };
    if (!current()) return expired;
    await assertProjectRoot(root);
    const metadata = await captureProjectRoot(path.join(root.canonical, '.git'));
    if (!current() || !await registeredProject(repo, db) || !current()) return expired;
    const { resolveProjectSnapshotCommit } = await import('./projectSnapshotCore.js');
    const commit = await resolveProjectSnapshotCommit(root.canonical, branch, guardGit(current, metadata));
    preview = {
      id: randomUUID(), repo, branch, commit, root, metadata, scope, epoch: db.clientEpoch,
      registration, registered: !!saved,
    };
    if (!current()) return expired;
  }

  if (!await checkPreview(preview, db, current).catch(() => false)) return expire();
  const { id, commit, root, metadata } = preview;
  const [{ runProjectQuery }, { readProjectSnapshot }] = await Promise.all([
    import('@cindy/maker-core'), import('./projectSnapshotCore.js'),
  ]);
  const result = await runProjectQuery({
    operation, arguments_json: JSON.stringify({ sha, offset, limit }),
  }, {
    sessionId: id, readOnlyTools: true, isCurrent: current,
    snapshot: {
      commit,
      read: (name, args) => readProjectSnapshot(root.canonical, commit, name, args, guardGit(current, metadata)),
    },
  });
  if (!await checkPreview(preview, db, current).catch(() => false)) return expire();
  if (!result) return unavailable;
  const response = z.object({
    commit: z.literal(commit), sha: z.literal(sha ?? commit), items: z.array(itemSchemas[operation]),
    nextOffset: z.number().int().nonnegative().nullable(),
  }).parse(JSON.parse(result));
  page.openId = undefined;
  page.preview = preview;
  return { ok: true, snapshotId: id, ...response };
}

export async function worktreeProjectQuery(event: IpcMainInvokeEvent, input: unknown): Promise<ProjectHistoryResult> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success || isDeviceLinkInvoke()) return { ok: false, reason: 'unavailable' };
  try {
    assertTrustedAppRendererEvent(event);
    const db = getCurrentDbClientSnapshot();
    const frame = event.senderFrame;
    if (!frame || !db || isAppSessionBoundaryPending() || getActiveDataOwnerPushStamp().dataOwnerId !== db.userId) {
      return { ok: false, reason: 'expired' };
    }
    return await queryHistory(event, frame, db, parsed.data);
  } catch {
    // 错误只跨进程传固定分类，不携带本机路径、Git 输出或系统异常原文。
    return { ok: false, reason: parsed.data.snapshotId ? 'expired' : 'unavailable' };
  }
}

export function closeWorktreeProjectQuery(event: IpcMainInvokeEvent, id: unknown): void {
  if (isDeviceLinkInvoke() || typeof id !== 'string') return;
  assertTrustedAppRendererEvent(event);
  const { sender, senderFrame } = event;
  const page = pages.get(sender);
  if (!page || page.frame !== senderFrame) return;
  if (page.openId === id || page.preview?.id === id) pages.delete(sender);
}
