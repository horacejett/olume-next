import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { captureProjectRoot } from '@cindy/maker-core/project-root-identity';
import type { ProjectHistoryResult } from '../../../shared/projectHistory.js';
import { runDeviceLinkInvokeContext } from '../../device-link/invoke-context.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../../localDb/client/current.js';
import type { DbClient } from '../../localDb/client/DbClient.js';
import * as schema from '../../localDb/schema.js';

const state = vi.hoisted(() => ({
  root: '', hidden: [] as string[], account: 'owner', epoch: 1, pending: false, trusted: true,
  invalidate: () => {}, dialog: vi.fn<() => Promise<{ response: number }>>(),
}));
vi.mock('../../appSessionState.js', () => ({
  activeOwnerScopeKey: () => state.account + ':' + state.epoch,
  getActiveDataOwnerPushStamp: () => ({ dataOwnerId: state.account, ownerGeneration: state.epoch }),
  isAppSessionBoundaryPending: () => state.pending,
  ownerScopedUserDataPath: (filename: string) => state.root + '/' + filename,
  onAppSessionInvalidated: (listener: () => void) => { state.invalidate = listener; return () => {}; },
}));
vi.mock('../../security/trustedAppRenderer.js', () => ({
  assertTrustedAppRendererEvent: () => { if (!state.trusted) throw new Error('not trusted'); },
}));
vi.mock('../../sidebarSettingsStore.js', () => ({
  loadSidebarSettingsSnapshot: () => ({ dataOwnerId: state.account, hiddenProjectKeys: state.hidden }),
}));
vi.mock('../../logger.js', () => ({
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../i18n.js', () => ({ t: (key: string) => key }));
vi.mock('electron', () => ({
  ipcMain: {}, shell: {}, BrowserWindow: { fromWebContents: () => ({ isDestroyed: () => false }) },
  dialog: { showMessageBox: state.dialog },
}));
vi.mock('../WorktreeManager.js', () => ({}));
vi.mock('../worktreeStore.js', () => ({}));
vi.mock('../restore.js', () => ({}));
vi.mock('../WorktreePool.js', () => ({}));
vi.mock('../sessionRemovalRecycle.js', () => ({}));
vi.mock('../freshBase.js', () => ({}));

const channel = 'worktree:project-query';
const handlers = new Map<string, (event: unknown, arg: unknown) => Promise<ProjectHistoryResult>>();
const sqlite = new Database(':memory:');
const db: DbClient = {
  drizzle: drizzle(sqlite, { schema }), vecAvailable: false,
  query: async () => [], queryOne: async () => undefined, exec: async () => { throw new Error('禁止写入'); },
  tx: async () => { throw new Error('禁止写入'); }, dispose: async () => {},
};
let event = { sender: new EventEmitter(), senderFrame: {} };
let repo: string;
let first: string;
let tip: string;
let file: string;
const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], {
  encoding: 'utf8', env: {
    PATH: process.env.PATH, HOME: state.root, GIT_CONFIG_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  },
}).trim();

const open = (args: Record<string, unknown> = {}) => handlers.get(channel)!(event, {
  baseRepo: repo, branch: 'main', operation: 'snapshot_log', ...args,
});
async function start() {
  const page = await open({ limit: 1 });
  if (!page.ok) throw new Error('无法打开预览 ' + page.reason);
  return page;
}
async function grant() {
  const identity = await captureProjectRoot(repo);
  const key = process.platform === 'win32' ? path.resolve(repo).toLowerCase() : repo;
  await writeFile(file, JSON.stringify({ roots: { [key]: identity } }));
}

beforeAll(async () => {
  state.root = await mkdtemp(path.join(tmpdir(), 'olume-query-'));
  file = path.join(state.root, 'project-directories.json');
  repo = path.join(state.root, '工作目录');
  await mkdir(repo);
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  await writeFile(path.join(repo, 'one.txt'), 'first');
  await writeFile(path.join(repo, '.env'), 'PRIVATE_MARKER');
  git('add', '-f', '.');
  git('commit', '-qm', 'first');
  first = git('rev-parse', 'HEAD');
  git('branch', 'older');
  await writeFile(path.join(repo, 'one.txt'), 'second');
  git('commit', '-qam', 'second');
  tip = git('rev-parse', 'HEAD');
  await writeFile(path.join(repo, 'one.txt'), 'uncommitted');
  sqlite.exec('CREATE TABLE recent_workdirs (path TEXT PRIMARY KEY, last_used_at INTEGER NOT NULL)');
  const { registerWorktreeIpc } = await import('../index.js');
  registerWorktreeIpc({
    handle: (key: string, handler: (event: unknown, arg: unknown) => Promise<ProjectHistoryResult>) => {
      handlers.set(key, handler);
    },
  } as unknown as Electron.IpcMain);
});

beforeEach(async () => {
  event = { sender: new EventEmitter(), senderFrame: {} };
  state.account = 'owner';
  state.epoch++;
  state.hidden = [];
  state.pending = false;
  state.trusted = true;
  state.dialog.mockReset().mockResolvedValue({ response: 0 });
  setCurrentDbClient(db, state.account);
  sqlite.prepare('INSERT OR REPLACE INTO recent_workdirs VALUES (?, 1)').run(repo.replaceAll('\\', '/'));
  await grant();
});

afterAll(async () => {
  clearCurrentDbClient(db);
  sqlite.close();
  if (state.root) await rm(state.root, { recursive: true, force: true });
});

describe('新任务分支菜单的本机项目历史 IPC', () => {
  it('按快照翻页、查首个父提交的变更和所属分支，工作区与未提交内容不变', async () => {
    const refs = git('show-ref');
    const status = git('status', '--porcelain');
    const page = await start();
    expect(page).toMatchObject({ commit: tip, sha: tip, items: [{ sha: tip, subject: 'second' }], nextOffset: 1 });
    const { snapshotId } = page;
    expect(await open({ snapshotId, offset: page.nextOffset })).toMatchObject({
      commit: tip, items: [{ sha: first, subject: 'first' }], nextOffset: null,
    });
    expect(await open({ snapshotId, operation: 'snapshot_show', sha: first })).toStrictEqual({
      ok: true, snapshotId, commit: tip, sha: first, items: [{ path: 'one.txt', status: 'A' }], nextOffset: null,
    });
    expect(await open({ snapshotId, operation: 'snapshot_show' })).toMatchObject({ items: [{ path: 'one.txt', status: 'M' }] });
    expect(await open({ snapshotId, operation: 'snapshot_branches', sha: first })).toMatchObject({
      items: [{ branch: 'main' }, { branch: 'older' }],
    });
    expect(state.dialog).not.toHaveBeenCalled();
    expect(git('status', '--porcelain')).toBe(status);
    expect(git('show-ref')).toBe(refs);
    expect(await readFile(path.join(repo, 'one.txt'), 'utf8')).toBe('uncommitted');
  });

  it('分支移动后不漂移，不能查询固定提交的后代', async () => {
    const startPage = await open({ branch: 'older' });
    if (!startPage.ok) throw new Error('没有固定旧提交');
    const args = { branch: 'older', snapshotId: startPage.snapshotId };
    git('branch', '-f', 'older', tip);
    try {
      expect(await open(args)).toMatchObject({ commit: first, items: [{ sha: first, subject: 'first' }] });
      expect(await open({ ...args, sha: tip })).toEqual({ ok: false, reason: 'unavailable' });
    } finally {
      git('branch', '-f', 'older', first);
    }
  });

  it.each([
    { operation: 'snapshot_document' }, { operation: 'snapshot_read' }, { operation: 'checkout' },
    { branch: 'main~1' }, { sha: 'HEAD' }, { sha: '0'.repeat(40) }, { offset: -1 },
    { operation: 'snapshot_branches' }, { limit: 0 }, { owner: 'owner' }, { baseRepo: '../' },
  ])('拒绝非历史请求、外来身份及不受信路径 %j', async args => {
    expect(await open(args)).toEqual({ ok: false, reason: 'unavailable' });
    expect(state.dialog).not.toHaveBeenCalled();
  });

  it('仅本机已登记、可见的项目可查，排除不受信窗口和跨设备委托', async () => {
    state.trusted = false;
    expect(await open()).toMatchObject({ ok: false });
    state.trusted = true;
    expect(await runDeviceLinkInvokeContext({ channel, controllerDeviceId: 'other' }, () => open()))
      .toMatchObject({ ok: false });
    state.hidden = ['local:' + repo];
    expect(await open()).toMatchObject({ ok: false });
    state.hidden = [];
    sqlite.exec('DELETE FROM recent_workdirs');
    expect(await open()).toMatchObject({ ok: false });
    expect(state.dialog).not.toHaveBeenCalled();
  });

  it('旧项目确认前不读取历史，拒绝和确认均不写长期许可', async () => {
    await rm(file);
    expect(await open()).toEqual({ ok: false, reason: 'cancelled' });
    state.dialog.mockResolvedValue({ response: 1 });
    const { snapshotId } = await start();
    expect(await open({ snapshotId, operation: 'snapshot_show' })).toMatchObject({ ok: true });
    expect(state.dialog).toHaveBeenCalledTimes(2);
    await expect(readFile(file)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('原生确认期间切换账号，丢弃旧许可', async () => {
    await rm(file);
    state.dialog.mockImplementation(async () => {
      state.epoch++;
      state.invalidate();
      return { response: 1 };
    });
    expect(await open()).toEqual({ ok: false, reason: 'expired' });
  });

  it('同名目录或 Git 元数据被替换后不能继续查询，也不能静默改授新目录', async () => {
    const { snapshotId } = await start();
    const meta = path.join(repo, '.git');
    const moved = path.join(state.root, 'moved');
    await rename(meta, moved);
    try {
      await mkdir(meta);
      expect(await open({ snapshotId })).toMatchObject({ ok: false });
    } finally {
      await rm(meta, { recursive: true, force: true });
      await rename(moved, meta);
    }
    await rename(repo, moved);
    try {
      await mkdir(repo);
      expect(await open()).toMatchObject({ ok: false });
      expect(state.dialog).not.toHaveBeenCalled();
    } finally {
      await rm(repo, { recursive: true, force: true });
      await rename(moved, repo);
    }
  });

  it('其他窗口、其他分支、旧查询和已关闭的预览均无法复用快照', async () => {
    const { snapshotId } = await start();
    const original = event;
    event = { sender: new EventEmitter(), senderFrame: {} };
    expect(await open({ snapshotId })).toEqual({ ok: false, reason: 'expired' });
    event = original;
    expect(await open({ snapshotId, branch: 'older' })).toEqual({ ok: false, reason: 'expired' });
    const replacement = await start();
    await handlers.get('worktree:close-project-query')!(event, snapshotId);
    expect(await open({ snapshotId })).toEqual({ ok: false, reason: 'expired' });
    expect(await open({ snapshotId: replacement.snapshotId })).toMatchObject({ ok: true });
    await handlers.get('worktree:close-project-query')!(event, replacement.snapshotId);
    expect(await open({ snapshotId: replacement.snapshotId })).toEqual({ ok: false, reason: 'expired' });
  });

  it('首次加载时关闭窗口，确认结果不能再生成快照', async () => {
    await rm(file);
    const openId = randomUUID();
    state.dialog.mockImplementationOnce(async () => {
      await handlers.get('worktree:close-project-query')!(event, openId);
      return { response: 1 };
    });
    expect(await open({ openId })).toEqual({ ok: false, reason: 'expired' });
    expect(state.dialog).toHaveBeenCalledTimes(1);
  });

  it('预览创建后仅接受主进程快照编号，查询期间关闭后丢弃响应', async () => {
    const openId = randomUUID();
    const page = await open({ openId });
    if (!page.ok) throw new Error('无法打开预览');
    const { snapshotId } = page;
    expect(snapshotId).not.toBe(openId);
    await handlers.get('worktree:close-project-query')!(event, openId);
    expect(await open({ snapshotId })).toMatchObject({ ok: true });
    const pending = open({ snapshotId, operation: 'snapshot_show' });
    await handlers.get('worktree:close-project-query')!(event, snapshotId);
    expect(await pending).toEqual({ ok: false, reason: 'expired' });
  });

  it('加载期间数据库换代时不能在新账号重新发起原查询', async () => {
    const pending = open();
    setCurrentDbClient(db, state.account);
    expect(await pending).toMatchObject({ ok: false });
  });

  it('项目隐藏或授权撤销后，恢复原设置也不能重放旧查询', async () => {
    const firstPage = await start();
    state.hidden = ['local:' + repo];
    expect(await open({ snapshotId: firstPage.snapshotId })).toEqual({ ok: false, reason: 'expired' });
    state.hidden = [];
    expect(await open({ snapshotId: firstPage.snapshotId })).toEqual({ ok: false, reason: 'expired' });
    const { snapshotId } = await start();
    await rm(file);
    expect(await open({ snapshotId })).toEqual({ ok: false, reason: 'expired' });
    await grant();
    expect(await open({ snapshotId })).toEqual({ ok: false, reason: 'expired' });
  });

  it('页面内跳转保留预览，同地址重载及渲染进程退出都撤销原许可', async () => {
    const { snapshotId } = await start();
    const { sender } = event;
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: true });
    sender.emit('did-start-navigation', { isMainFrame: false, isSameDocument: false });
    expect(await open({ snapshotId })).toMatchObject({ ok: true });
    sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false });
    expect(await open({ snapshotId })).toEqual({ ok: false, reason: 'expired' });
    const again = await start();
    expect(sender.listenerCount('did-start-navigation')).toBe(1);
    sender.emit('render-process-gone');
    expect(await open({ snapshotId: again.snapshotId })).toEqual({ ok: false, reason: 'expired' });
  });

  it('即使重新进入同一账号也不复用旧数据库的预览', async () => {
    const { snapshotId } = await start();
    state.pending = true;
    expect(await open({ snapshotId })).toMatchObject({ ok: false });
    state.pending = false;
    setCurrentDbClient(db, state.account);
    expect(await open({ snapshotId })).toEqual({ ok: false, reason: 'expired' });
  });
});
