import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PROJECT_AUTOMATION_REL_SEGMENTS } from '../../../shared/projectAutomationPaths.js';
import { normalizeWorkingDirForStorage } from '../../../shared/workingDir.js';
import { clearCurrentDbClient, setCurrentDbClient } from '../../localDb/client/current.js';
import type { DbClient } from '../../localDb/client/DbClient.js';
import * as schema from '../../localDb/schema.js';
import { botProfileDir } from '../botProfileFolder.js';
import { createCompanionHomeRegistry } from '../../companion-cloud/homes.js';
import { startCompanionCloud } from '../../companion-cloud/runtime.js';
import { fakeApi, memoryState } from '../../companion-cloud/__tests__/fakes.js';
import { prepareBotProjectRetention } from '../botLifecycleProjectRetention.js';

const h = vi.hoisted(() => ({ owner: 'owner-a', generation: 1, ownerRoot: '', pending: false }));
vi.mock('../../appSessionState.js', () => ({
  getActiveAppSession: () => ({ dataOwnerId: h.owner, generation: h.generation }),
  ownerScopedUserDataPath: () => h.ownerRoot,
  isAppSessionBoundaryPending: () => h.pending,
}));
vi.mock('../../localDb/dialogueWorkspace.js', () => ({ dialogueWorkspaceRoots: () => [] }));

// Cindy #18026 的工作区提升、定时任务重绑及重试用例。只有此合成夹具写入磁盘和 SQLite。
describe('保留 BOT 项目预检', () => {
  let root: string;
  let projectRoot: string;
  let workspace: string;
  let configFile: string;
  let receipt: string;
  let sqlite: Database.Database;
  let client: DbClient;

  const prepare = () => prepareBotProjectRetention({ botId: 'bot-1', projectRoot });

  beforeEach(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'olume-keep-project-')));
    Object.assign(h, { owner: 'owner-a', generation: 1, ownerRoot: path.join(root, 'owners', 'a_%!'), pending: false });
    projectRoot = path.join(root, 'Projects');
    const home = botProfileDir(h.ownerRoot, 'bot-1');
    workspace = path.join(home, 'workspace');
    configFile = path.join(workspace, ...PROJECT_AUTOMATION_REL_SEGMENTS);
    receipt = path.join(home, '.cindy-retained-project');
    await fs.mkdir(path.dirname(configFile), { recursive: true });
    await fs.mkdir(path.join(projectRoot, 'Aria'), { recursive: true });
    await fs.writeFile(path.join(workspace, 'notes.md'), 'keep me');
    await fs.mkdir(path.join(workspace, '.worktrees', 'w'), { recursive: true });
    await fs.writeFile(path.join(workspace, '.worktrees', 'w', 'uncommitted.txt'), 'draft');
    await fs.mkdir(path.join(root, 'worktrees', 'l'), { recursive: true });
    await fs.writeFile(path.join(root, 'worktrees', 'l', 'external.txt'), 'outside');
    await fs.writeFile(configFile, JSON.stringify({
      version: 1, extension: 'untouched',
      schedules: [
        { id: 's-1', name: 'Daily', followTeammateModel: true, prompt: 'check', cronExpr: '0 9 * * *' },
        { id: 's-2', name: 'Pinned', model: 'm-1', prompt: 'run', cronExpr: '0 8 * * *' },
      ],
    }));

    sqlite = new Database(':memory:');
    sqlite.exec(`
      CREATE TABLE bot_profiles (id TEXT PRIMARY KEY, display_name TEXT, status TEXT, created_at INTEGER, updated_at INTEGER);
      INSERT INTO bot_profiles VALUES ('bot-1', 'Aria', 'archived', 1, 2);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, source TEXT, status TEXT, working_dir TEXT, worktree_path TEXT, remote_host_id TEXT);
      CREATE TABLE bot_session_links (bot_id TEXT, session_id TEXT UNIQUE, role TEXT);
      INSERT INTO bot_session_links VALUES ('bot-1','canonical','canonical'), ('bot-1','linked','history'), ('bot-1','external','delegation');
      CREATE TABLE schedules (id TEXT PRIMARY KEY, working_dir TEXT, target_session_id TEXT, status TEXT, model TEXT, use_worktree INTEGER);
      CREATE TABLE messages (session_id TEXT, content TEXT);
      INSERT INTO messages VALUES ('canonical','history'), ('project-task','notes');
    `);
    const insert = sqlite.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?)');
    insert.run('canonical', 'bot', 'archived', workspace, null, null);
    insert.run('linked', 'desktop', 'active', workspace, path.join(root, 'worktrees', 'l'), null);
    insert.run('external', 'desktop', 'active', path.join(root, 'external'), null, null);
    insert.run('project-task', 'desktop', 'active', path.join(workspace, 'sub'), path.join(workspace, '.worktrees', 'w'), null);
    insert.run('other-project', 'desktop', 'active', workspace + '-extra', null, null);
    insert.run('remote', 'desktop', 'active', workspace, null, 'ssh');
    insert.run('gone', 'desktop', 'deleted', workspace, null, null);
    sqlite.prepare("INSERT INTO schedules VALUES ('daily', ?, 'linked', 'paused', 'm-1', 1)").run(workspace);
    sqlite.prepare("INSERT INTO schedules VALUES ('another', ?, null, 'active', null, 0)").run(workspace + '-extra');
    const unexpected = async (): Promise<never> => { throw new Error('unexpected DB mutation'); };
    client = { drizzle: drizzle(sqlite, { schema }), exec: unexpected, query: unexpected, queryOne: unexpected,
      tx: unexpected, vecAvailable: false, dispose: async () => {} };
    setCurrentDbClient(client, h.owner);
  });

  afterEach(async () => {
    clearCurrentDbClient();
    sqlite.close();
    await fs.rm(root, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('重连后只读核对已绑定的保留选择，重复回执不会触碰项目、定时任务或再次退役', async () => {
    const { state } = memoryState();
    state.update('bot-1', 'actor-1', row => { row.demoted = true; });
    const before = sqlite.serialize();
    const { api, calls } = fakeApi(() => [{
      key: 'companion.deleted.v2:actor-1', value: { actorId: 'actor-1', disposition: 'keep_project' },
    }]);
    const reports: Array<Awaited<ReturnType<typeof prepareBotProjectRetention>>> = [];
    const runtime = startCompanionCloud({
      api, current: () => true, endpoint: 'https://isolated.invalid', humanActorId: 'owner-a', selfDeviceId: 'desk',
      initialKick: false, bots: () => [],
      actors: () => [{ id: 'actor-1', externalId: 'bot-1', kind: 'bot', name: 'Aria', disabled: true, homeDeviceId: null }],
      host: {
        homes: createCompanionHomeRegistry(), openState: () => state, readValues: async () => [],
        canonicalSession: async () => null, rowsAfter: async () => [], latestRows: async () => [],
        deliverToCanonical: async () => ({ ok: true }),
        onRetiredCopy: async (botId, disposition, assertCurrent) => {
          if (disposition !== 'keep_project') throw new Error('UNEXPECTED_DISPOSITION');
          reports.push(await prepareBotProjectRetention({ botId, projectRoot, assertCurrent }));
        },
      },
    });
    try {
      const local = [{ id: 'bot-1', status: 'archived' }];
      runtime.reconcile(local);
      runtime.reconcile(local);
      await vi.waitFor(() => expect(reports).toHaveLength(1));
      runtime.reconcile(local);
      expect(reports[0]).toMatchObject({ keepTaskHistory: true, recycleWorktrees: false,
        scheduleBindings: [expect.objectContaining({ id: 'daily', targetSessionId: 'linked' })] });
      expect(calls.map(call => call.method)).toEqual(['GET']);
      expect(sqlite.serialize()).toEqual(before);
      expect(await fs.readFile(path.join(workspace, 'notes.md'), 'utf8')).toBe('keep me');
      await expect(fs.access(receipt)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally { runtime.dispose(); }
  });

  it('区分真实归属、关联、未链接项目任务，保留文件和工作树，预检不改任何数据', async () => {
    const before = sqlite.serialize();
    const config = await fs.readFile(configFile, 'utf8');
    const plan = await prepare();
    const next = normalizeWorkingDirForStorage(path.join(projectRoot, 'Aria-2'));
    expect(plan).toMatchObject({
      keepLocalProject: true, keepTaskHistory: true, preserveProjectSessions: true,
      recycleWorktrees: false, retainedProjectDir: next, ownedSessionIds: ['canonical'],
      unlinkedProjectSessionIds: ['project-task'],
    });
    expect([...plan.sessionIds].sort()).toEqual(['canonical', 'external', 'linked']);
    expect([...plan.projectSessionIds].sort()).toEqual(['linked', 'project-task']);
    expect(plan.sessionBindings.map(row => row.id).sort()).toEqual(['canonical', 'linked', 'project-task']);
    expect(plan.worktrees).toEqual(expect.arrayContaining([
      { id: 'linked', path: path.join(root, 'worktrees', 'l') },
      { id: 'project-task', path: path.join(workspace, '.worktrees', 'w') },
    ]));
    expect(plan.worktreeBindings).toEqual([{
      id: 'project-task', from: path.join(workspace, '.worktrees', 'w'), to: next + '/.worktrees/w',
    }]);
    expect(plan.scheduleBindings).toEqual([{ id: 'daily', targetSessionId: 'linked', from: workspace, to: next }]);
    expect(JSON.parse(plan.automationContent!)).toEqual({
      version: 1, extension: 'untouched',
      schedules: [
        { id: 's-1', name: 'Daily', prompt: 'check', cronExpr: '0 9 * * *' },
        { id: 's-2', name: 'Pinned', model: 'm-1', prompt: 'run', cronExpr: '0 8 * * *' },
      ],
    });
    expect(sqlite.serialize()).toEqual(before);
    expect(await fs.readFile(configFile, 'utf8')).toBe(config);
    expect(await fs.readdir(projectRoot)).toEqual(['Aria']);
    await expect(fs.lstat(receipt)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('合成工作区已提升、DB 仍忙时可按回执重试，保留原任务、历史、模型、暂停和作业绑定', async () => {
    const first = await prepare();
    const target = first.retainedProjectDir;
    await fs.writeFile(receipt, target);
    expect((await prepare()).retainedProjectDir).toBe(target);
    await fs.rename(workspace, target);
    await fs.writeFile(path.join(target, ...PROJECT_AUTOMATION_REL_SEGMENTS), first.automationContent!);
    await expect(prepare()).rejects.toThrow('IDENTITY_CHANGED');
    const resume = () => prepareBotProjectRetention({
      botId: 'bot-1', projectRoot, expectedWorkspaceIdentity: first.workspaceIdentity,
    });
    const retry = await resume();
    expect(retry.retainedProjectDir).toBe(target);
    expect(retry.automationContent).toBeNull();
    expect(retry.sessionBindings).toEqual(first.sessionBindings);
    const replay = sqlite.transaction((fail: boolean) => {
      for (const { id, from, to } of retry.sessionBindings) {
        sqlite.prepare('UPDATE sessions SET working_dir=? WHERE id=? AND working_dir=?').run(to, id, from);
      }
      for (const { id, from, to } of retry.worktreeBindings) {
        sqlite.prepare('UPDATE sessions SET worktree_path=? WHERE id=? AND worktree_path=?').run(to, id, from);
      }
      if (fail) throw new Error('Database busy');
      for (const { id, from, to } of retry.scheduleBindings) {
        sqlite.prepare('UPDATE schedules SET working_dir=? WHERE id=? AND working_dir=?').run(to, id, from);
      }
    });
    expect(() => replay(true)).toThrow('Database busy');
    expect(await resume()).toEqual(retry);
    replay(false);
    const done = await resume();
    expect(done.sessionBindings).toEqual([]);
    expect(done.scheduleBindings).toEqual([]);
    expect(done.worktreeBindings).toEqual([]);
    expect(await fs.readFile(path.join(target, '.worktrees', 'w', 'uncommitted.txt'), 'utf8')).toBe('draft');
    expect(await fs.readFile(path.join(root, 'worktrees', 'l', 'external.txt'), 'utf8')).toBe('outside');
    expect(sqlite.prepare("SELECT * FROM sessions WHERE id='project-task'").get()).toMatchObject({
      status: 'active', working_dir: target + '/sub', worktree_path: target + '/.worktrees/w',
    });
    expect(sqlite.prepare("SELECT * FROM schedules WHERE id='daily'").get()).toMatchObject({
      id: 'daily', working_dir: target, target_session_id: 'linked', status: 'paused', model: 'm-1', use_worktree: 1,
    });
    expect(sqlite.prepare('SELECT content FROM messages').all()).toEqual([{ content: 'history' }, { content: 'notes' }]);
    expect(await fs.readFile(path.join(target, 'notes.md'), 'utf8')).toBe('keep me');
    expect((await fs.readdir(projectRoot)).sort()).toEqual(['Aria', 'Aria-2']);
  });

  it.each(['owner', 'generation', 'db', 'boundary', 'same-bot-id'])('读取中身份变化后放弃计划 %s', async change => {
    const read = fs.realpath;
    vi.spyOn(fs, 'realpath').mockImplementationOnce(async file => {
      if (change === 'owner') h.owner = 'owner-b';
      if (change === 'generation') h.generation++;
      if (change === 'db') setCurrentDbClient(client, h.owner);
      if (change === 'boundary') h.pending = true;
      if (change === 'same-bot-id') sqlite.exec("UPDATE bot_profiles SET created_at = 99 WHERE id='bot-1'");
      return read(file);
    });
    await expect(prepare()).rejects.toThrow();
    expect(await fs.readFile(path.join(workspace, 'notes.md'), 'utf8')).toBe('keep me');
  });

  it('数据库所有人与当前账号不匹配时拒绝预检', async () => {
    setCurrentDbClient(client, 'owner-b');
    await expect(prepare()).rejects.toThrow('OWNER');
  });

  it('主机在读取过程中撤销资格时放弃预检', async () => {
    let retired = true;
    const read = fs.realpath;
    vi.spyOn(fs, 'realpath').mockImplementationOnce(async file => {
      retired = false;
      return read(file);
    });
    const assertCurrent = () => { if (!retired) throw new Error('ACTOR_CHANGED'); };
    await expect(prepareBotProjectRetention({ botId: 'bot-1', projectRoot, assertCurrent })).rejects.toThrow('ACTOR_CHANGED');
  });

  it('即使回执和目录存在，也拒绝身份不同的同名目录', async () => {
    const first = await prepare();
    const retained = first.retainedProjectDir;
    await fs.writeFile(receipt, retained);
    await fs.rename(workspace, workspace + '-old');
    await fs.mkdir(retained);
    await expect(prepareBotProjectRetention({
      botId: 'bot-1', projectRoot, expectedWorkspaceIdentity: first.workspaceIdentity,
    })).rejects.toThrow('IDENTITY_CHANGED');
  });

  it.each(['owner', 'same-bot-id', 'target'])('旧预检不能跨账号、档案或目标目录重放 %s', async change => {
    const first = await prepare();
    const target = change === 'target' ? path.join(projectRoot, 'Other') : first.retainedProjectDir;
    await fs.rename(workspace, target);
    if (change === 'owner') {
      h.owner = 'owner-b';
      h.ownerRoot = path.join(root, 'owners', 'b');
      setCurrentDbClient(client, h.owner);
      receipt = path.join(botProfileDir(h.ownerRoot, 'bot-1'), '.cindy-retained-project');
      await fs.mkdir(path.dirname(receipt), { recursive: true });
    }
    if (change === 'same-bot-id') sqlite.exec("UPDATE bot_profiles SET created_at = 99 WHERE id='bot-1'");
    await fs.writeFile(receipt, target);
    await expect(prepareBotProjectRetention({
      botId: 'bot-1', projectRoot, expectedWorkspaceIdentity: first.workspaceIdentity,
    })).rejects.toThrow('IDENTITY_CHANGED');
  });

  it('没有配置文件时仍识别已存的定时任务，不新建配置或重新分配任务 ID', async () => {
    await fs.unlink(configFile);
    const plan = await prepare();
    expect(plan.automationContent).toBeNull();
    expect(plan.scheduleBindings.map(row => row.id)).toEqual(['daily']);
    await expect(fs.lstat(configFile)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('独立工作目录的会话仍保留项目下的工作树，SSH 同路径不参与重绑', async () => {
    const worktree = path.join(workspace, '.worktrees', 'separate');
    sqlite.prepare("INSERT INTO sessions VALUES ('separate','desktop','active',?,?,null)")
      .run(path.join(root, 'external'), worktree);
    sqlite.prepare("UPDATE sessions SET worktree_path=? WHERE id='remote'").run(worktree);
    const plan = await prepare();
    expect(plan.unlinkedProjectSessionIds).toContain('separate');
    expect(plan.sessionBindings.some(row => row.id === 'separate')).toBe(false);
    expect(plan.worktreeBindings).toContainEqual({
      id: 'separate', from: worktree, to: plan.retainedProjectDir + '/.worktrees/separate',
    });
    expect(plan.worktreeBindings.some(row => row.id === 'remote')).toBe(false);
  });

  it('同名项目的其它 BOT 或远程目标会话不能被定时任务重绑', async () => {
    sqlite.exec("UPDATE schedules SET target_session_id='remote' WHERE id='daily'");
    await expect(prepare()).rejects.toThrow('SCHEDULE_TARGET');
    sqlite.exec("INSERT INTO bot_session_links VALUES ('bot-2', 'other-project', 'history')");
    sqlite.exec("UPDATE schedules SET target_session_id='other-project' WHERE id='daily'");
    await expect(prepare()).rejects.toThrow('SCHEDULE_TARGET');
  });

  it('子目录内的作业跟随绑定任务，保留子路径且不认领无关的嵌套作业', async () => {
    const sub = path.join(workspace, 'sub');
    sqlite.prepare("UPDATE schedules SET working_dir=?, target_session_id='project-task' WHERE id='daily'").run(sub);
    sqlite.prepare("INSERT INTO schedules VALUES ('nested', ?, null, 'active', null, 0)").run(sub);
    const plan = await prepare();
    expect(plan.scheduleBindings).toEqual([{
      id: 'daily', targetSessionId: 'project-task', from: sub, to: plan.retainedProjectDir + '/sub',
    }]);
  });

  it('根目录作业保留同账号普通任务的已有目标，不移动外部会话', async () => {
    sqlite.exec("UPDATE schedules SET target_session_id='other-project' WHERE id='daily'");
    const plan = await prepare();
    expect(plan.scheduleBindings).toEqual([{
      id: 'daily', targetSessionId: 'other-project', from: workspace, to: plan.retainedProjectDir,
    }]);
    expect(plan.sessionBindings.some(row => row.id === 'other-project')).toBe(false);
  });

  it.each(['deleted', 'orphan-bot'])('定时任务指向已删除或无法证明归属的 BOT 任务时拒绝预检 %s', async fault => {
    if (fault === 'deleted') sqlite.exec("UPDATE schedules SET target_session_id='gone' WHERE id='daily'");
    if (fault === 'orphan-bot') {
      sqlite.exec("UPDATE sessions SET source='bot' WHERE id='other-project'");
      sqlite.exec("UPDATE schedules SET target_session_id='other-project' WHERE id='daily'");
    }
    await expect(prepare()).rejects.toThrow('SCHEDULE_TARGET');
  });

  it('已删除的关联任务不提供工作树绑定', async () => {
    sqlite.prepare("UPDATE sessions SET status='deleted', worktree_path=? WHERE id='linked'")
      .run(path.join(workspace, '.worktrees', 'gone'));
    sqlite.exec("UPDATE schedules SET target_session_id=null WHERE id='daily'");
    const plan = await prepare();
    expect(plan.worktreeBindings.map(row => row.id)).toEqual(['project-task']);
    expect(plan.worktrees.map(row => row.id)).toEqual(['project-task']);
  });

  it('允许重定位整个数据目录，拒绝其中单独重定向的 owners 目录', async () => {
    const alias = path.join(root, 'alias');
    const link = process.platform === 'win32' ? 'junction' : 'dir';
    const before = await prepare();
    await fs.symlink(root, alias, link);
    h.ownerRoot = path.join(alias, 'owners', path.basename(h.ownerRoot));
    const relocated = await prepare();
    expect(relocated.workspaceIdentity).toBe(before.workspaceIdentity);
    expect(relocated.sessionBindings).toEqual(before.sessionBindings);
    expect(relocated.scheduleBindings).toEqual(before.scheduleBindings);
    expect(relocated.worktreeBindings).toEqual(before.worktreeBindings);
    const owners = path.join(root, 'owners');
    const moved = path.join(root, 'other-owners');
    await fs.rename(owners, moved);
    await fs.symlink(moved, owners, link);
    await expect(prepare()).rejects.toThrow('BOT_PROFILE_ROOT_CHANGED');
  });

  it('重定位后子目录作业与任务可分别使用选中路径和物理路径，保留各自原值', async () => {
    const selected = path.join(root, 'configured');
    await fs.symlink(root, selected, process.platform === 'win32' ? 'junction' : 'dir');
    h.ownerRoot = path.join(selected, 'owners', path.basename(h.ownerRoot));
    const from = path.join(botProfileDir(h.ownerRoot, 'bot-1'), 'workspace', 'sub');
    sqlite.prepare("UPDATE schedules SET working_dir=?, target_session_id='project-task' WHERE id='daily'").run(from);
    sqlite.prepare("INSERT INTO schedules VALUES ('sibling', ?, 'project-task', 'active', null, 0)").run(from + '-other');
    const plan = await prepare();
    const to = plan.retainedProjectDir + '/sub';
    expect(plan.scheduleBindings).toEqual([{ id: 'daily', targetSessionId: 'project-task', from, to }]);
    expect(plan.sessionBindings).toContainEqual({ id: 'project-task', from: path.join(workspace, 'sub'), to });
  });

  it('同路径重建数据目录后，原工作区未变也不能重用旧的预检身份', async () => {
    const profile = path.join(root, 'profile');
    const owners = path.join(root, 'owners');
    await fs.mkdir(profile);
    await fs.rename(owners, path.join(profile, 'owners'));
    h.ownerRoot = path.join(profile, 'owners', path.basename(h.ownerRoot));
    const first = await prepare();
    const original = path.join(root, 'original');
    await fs.rename(profile, original);
    await fs.mkdir(profile);
    await fs.rename(path.join(original, 'owners'), path.join(profile, 'owners'));
    await expect(prepareBotProjectRetention({
      botId: 'bot-1', projectRoot, expectedWorkspaceIdentity: first.workspaceIdentity,
    })).rejects.toThrow('IDENTITY_CHANGED');
  });

  it('读取计划途中数据目录改指时拒绝沿用刚读取的配置', async () => {
    const alias = path.join(root, 'selected');
    const other = path.join(root, 'other');
    const link = process.platform === 'win32' ? 'junction' : 'dir';
    await fs.mkdir(other);
    await fs.symlink(root, alias, link);
    h.ownerRoot = path.join(alias, 'owners', path.basename(h.ownerRoot));
    const read = fs.realpath;
    vi.spyOn(fs, 'realpath').mockImplementation(async file => {
      const value = await read(file);
      if (file === projectRoot) {
        await fs.unlink(alias);
        await fs.symlink(other, alias, link);
      }
      return value;
    });
    await expect(prepare()).rejects.toThrow('BOT_PROFILE_ROOT_CHANGED');
    expect(await fs.readdir(other)).toEqual([]);
  });

  it('跨账号的父目录链接在配置文件不存在时也不能通过预检', async () => {
    const other = path.join(root, 'owners', 'b', 'empty');
    const parent = path.dirname(configFile);
    await fs.mkdir(other, { recursive: true });
    await fs.rename(parent, parent + '-old');
    await fs.symlink(other, parent, process.platform === 'win32' ? 'junction' : 'dir');
    await expect(prepare()).rejects.toThrow('INVALID_RETAINED_PROJECT_FILE');
    expect(await fs.readdir(other)).toEqual([]);
  });

  it.each(['missing', 'redirect', 'foreign', 'receipt', 'collision', 'broken-config', 'hardlink', 'other-bot', 'parent-link', 'escape', 'invalid-config'])(
    '输入异常时保留原件，不能回退为清理模式 %s', async fault => {
      const other = path.join(root, 'owners', 'b', 'other');
      await fs.mkdir(other, { recursive: true });
      const external = path.join(other, 'notes.md');
      await fs.writeFile(external, 'private');
      if (fault === 'missing') await fs.rename(workspace, workspace + '-old');
      if (fault === 'redirect') {
        await fs.rename(workspace, workspace + '-old');
        await fs.symlink(other, workspace, process.platform === 'win32' ? 'junction' : 'dir');
      }
      if (fault === 'foreign') projectRoot = other;
      if (fault === 'receipt') await fs.writeFile(receipt, other);
      if (fault === 'collision') await fs.writeFile(receipt, path.join(projectRoot, 'Aria'));
      if (fault === 'broken-config') await fs.writeFile(configFile, '{');
      if (fault === 'hardlink') {
        await fs.unlink(configFile);
        await fs.link(external, configFile);
      }
      if (fault === 'escape') {
        sqlite.prepare("UPDATE sessions SET working_dir=? WHERE id='project-task'").run(workspace + '/../other');
      }
      if (fault === 'invalid-config') await fs.writeFile(configFile, '{"version":1,"schedules":[{}]}');
      if (fault === 'parent-link') {
        await fs.rename(path.join(workspace, '.cindy'), path.join(other, '.cindy'));
        await fs.symlink(path.join(other, '.cindy'), path.join(workspace, '.cindy'), process.platform === 'win32' ? 'junction' : 'dir');
      }
      if (fault === 'other-bot') sqlite.exec("INSERT INTO bot_session_links VALUES ('bot-2', 'project-task', 'history')");
      const before = sqlite.serialize();
      await expect(prepare()).rejects.toThrow();
      expect(sqlite.serialize()).toEqual(before);
      expect(await fs.readFile(external, 'utf8')).toBe('private');
      expect(await fs.readdir(path.join(root, 'Projects'))).toEqual(['Aria']);
    });
});
