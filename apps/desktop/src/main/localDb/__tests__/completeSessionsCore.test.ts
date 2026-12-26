// 改编自 Cindy v0.1.206 的同名文件（Apache-2.0，Copyright 2026 XD Inc.）。
import { providerShareHostPeer, sharedTaskHostPeer } from '@cindy/device-link';
import { taskInboxSection } from '@cindy/maker-shared/live-task-priority';
import { registerInboxHookBinding, isBoundInboxSession } from '../../hook-control/inboxBinding.js';
import type Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createIpcError } from '../../../shared/ipc-errors.js';
import type { DbClient } from '../client/DbClient.js';
import { TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE } from '../archiveBusyGuard.js';
import {
  assertInboxCompletionTargetCurrent,
  assertRemoteInboxCompletionCurrent,
  completeSessionsInCore,
  markHandledInboxRunsRead,
  resolveInboxCompletionIntent,
} from '../completeSessionsCore.js';
import { sessions } from '../schema.js';
import { createTaskInboxFixture } from './taskInboxFixture.js';
import {
  queryFollowingSessionIds,
  queryVisibleOpenSessionTarget,
  queryVisibleTaskInboxRows,
} from '../taskInboxViewCore.js';

describe('resolveInboxCompletionIntent', () => {
  const context = {
    controllerDeviceId: 'desktop',
    channel: 'local-db:sessions:patch-meta',
    assertTaskActionAccess: vi.fn(),
  };
  const intent = { completeInbox: true };

  it('leaves ordinary metadata patches alone and returns the registered capability only for the standalone intent', () => {
    const complete = vi.fn();
    expect(resolveInboxCompletionIntent({ status: 'archived' }, null, undefined)).toBeNull();
    expect(resolveInboxCompletionIntent(intent, context, complete)).toEqual({
      controllerDeviceId: context.controllerDeviceId, complete, assertAccess: context.assertTaskActionAccess,
    });
    expect(complete).not.toHaveBeenCalled();
  });

  it.each([
    null,
    { ...context, controllerDeviceId: '' },
    { ...context, controllerDeviceId: 'all' },
    { ...context, controllerDeviceId: 'local' },
    { ...context, controllerDeviceId: 'office::desktop' },
    { ...context, controllerDeviceId: ' desktop ' },
    { ...context, channel: 'local-db:sessions:get' },
    { ...context, assertTaskActionAccess: undefined },
    { ...context, sharedTask: true },
    { ...context, controllerDeviceId: sharedTaskHostPeer('task', 'desktop') },
    { ...context, controllerDeviceId: providerShareHostPeer('share', 'desktop') },
  ])('rejects non-account callers before inspecting the intent or capability (%j)', source => {
    expect(() => resolveInboxCompletionIntent({ completeInbox: false }, source, undefined)).toThrow('[PERMISSION_DENIED]');
  });

  it.each([{ completeInbox: false }, { completeInbox: true, status: 'archived' }])('rejects malformed intents (%j)', patch => {
    expect(() => resolveInboxCompletionIntent(patch, context, undefined)).toThrow('[INVALID_PARAMS] Invalid inbox completion intent');
  });

  it('preserves the legacy unsupported-field response when the capability is absent', () => {
    expect(() => resolveInboxCompletionIntent(intent, context, undefined)).toThrow('[INVALID_PARAMS] field not allowed in patch-meta: completeInbox');
  });
});

describe('completeSessionsInCore + taskInboxViewCore DB queries', () => {
  let sqlite: Database.Database;
  let db: DbClient['drizzle'];

  beforeEach(() => {
    sqlite = createTaskInboxFixture();
    db = drizzle(sqlite) as unknown as DbClient['drizzle'];
  });

  afterEach(() => {
    sqlite.close();
  });

  function insertSession(
    id: string,
    overrides: Partial<{
      title: string;
      status: string;
      source: string;
      working_dir: string | null;
      pinned_at: number | null;
      last_activity_at: number | null;
      user_send_at: number | null;
      hidden_at: number | null;
      orca_role: string | null;
      remote_host_id: string | null;
    }> = {},
  ) {
    const now = Date.parse('2026-12-11T08:00:00.000Z');
    sqlite
      .prepare(
        `INSERT INTO sessions (
          id, title, status, source, working_dir, pinned_at, last_activity_at, user_send_at,
          hidden_at, orca_role, remote_host_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        overrides.title ?? `Task ${id}`,
        overrides.status ?? 'active',
        overrides.source ?? 'desktop',
        overrides.working_dir ?? '/repo',
        overrides.pinned_at ?? null,
        overrides.last_activity_at ?? now,
        overrides.user_send_at ?? now - 1000,
        overrides.hidden_at ?? null,
        overrides.orca_role ?? null,
        overrides.remote_host_id ?? null,
        now - 10_000,
        now,
      );
  }

  it('returns the same active conversation to the inbox after ten completions and follow-ups', async () => {
    insertSession('conversation', { source: 'feishu', working_dir: '/repo/.cindy-worktrees/change' });
    const release = registerInboxHookBinding(id => id === 'conversation');
    const archiveSession = vi.fn(async () => ({ title: null, workingDir: '/repo' }));
    const section = async () => {
      const [row] = await db.select().from(sessions);
      expect(row).toMatchObject({ id: 'conversation', status: 'active', workingDir: '/repo/.cindy-worktrees/change' });
      return taskInboxSection({
        status: row.status, imInboxBound: isBoundInboxSession(row),
        inboxHandledAt: row.inboxHandledAt ? new Date(row.inboxHandledAt).toISOString() : null,
        lastActivityAt: new Date(row.lastActivityAt!).toISOString(),
      }, { waiting: false, running: false }, Date.now());
    };
    try {
      for (let turn = 0; turn < 10; turn++) {
        const result = await completeSessionsInCore(['conversation'], {
          db, archiveSession,
          patchInboxHandled: async (id, activity) => {
            const stamp = Date.parse(activity!);
            const changed = sqlite.prepare('UPDATE sessions SET inbox_handled_at = ? WHERE id = ? AND last_activity_at = ?')
              .run(stamp, id, stamp);
            expect(changed.changes).toBe(1);
            return { title: null, workingDir: '/repo/.cindy-worktrees/change', inboxHandledAt: activity };
          },
        });
        expect(result.changed[0]?.mode).toBe('handled');
        expect(await section()).toBe('archived');
        sqlite.prepare('UPDATE sessions SET last_activity_at = last_activity_at + 1000 WHERE id = ?').run('conversation');
        expect(await section()).toBe('inbox');
      }
      expect(archiveSession).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });

  it('明确绑定的会话保持活跃，普通任务归档', async () => {
    for (const id of ['official', 'personal']) insertSession(id, { source: 'feishu' });
    insertSession('ordinary');
    insertSession('slack');
    const readSlack = async () => {
      const [row] = await queryVisibleTaskInboxRows(db, { sessionIds: ['slack'], includeContent: false });
      return isBoundInboxSession(row);
    };
    sqlite.exec('ALTER TABLE sessions ADD COLUMN im_channel TEXT');
    sqlite.prepare("UPDATE sessions SET im_channel = ? WHERE id = ?").run('slack', 'slack');
    sqlite.prepare("UPDATE sessions SET feishu_open_id = ?, feishu_bot_app_id = ? WHERE id = ?")
      .run('sender', 'app', 'personal');
    expect(await readSlack()).toBe(false);
    const release = registerInboxHookBinding(id => id === 'official' || id === 'slack');
    try {
      expect(await readSlack()).toBe(true);
      const receipt = { title: null, workingDir: '/repo' };
      const result = await completeSessionsInCore(['official', 'personal', 'ordinary', 'slack'], {
        db,
        patchInboxHandled: async (_id, activity) => ({ ...receipt, inboxHandledAt: activity }),
        archiveSession: async () => receipt,
      });
      expect(result.changed.map(row => row.mode)).toEqual(['handled', 'handled', 'archived', 'handled']);
    } finally {
      release();
    }
  });

  it('marks worktree tasks handled with markSilent instead of archiving and reopens on new activity', async () => {
    insertSession('wt-task', { working_dir: '/repo/.cindy-worktrees/feat-x' });
    sqlite.prepare('UPDATE sessions SET worktree_path = ? WHERE id = ?').run('/repo/.cindy-worktrees/feat-x', 'wt-task');
    const archiveSession = vi.fn(async () => ({ title: null, workingDir: '/repo/.cindy-worktrees/feat-x' }));
    const handledOpts: Array<{ markSilent?: boolean } | undefined> = [];
    const result = await completeSessionsInCore(['wt-task'], {
      db,
      archiveSession,
      patchInboxHandled: async (id, activity, options) => {
        handledOpts.push(options);
        const stamp = Date.parse(activity!);
        sqlite.prepare("UPDATE sessions SET inbox_handled_at = ?, last_turn_inbox_policy = 'silent' WHERE id = ?")
          .run(stamp, id);
        return { title: 'Task wt-task', workingDir: '/repo/.cindy-worktrees/feat-x', inboxHandledAt: activity };
      },
    });
    expect(result.changed).toEqual([
      {
        sessionId: 'wt-task',
        title: 'Task wt-task',
        workingDir: '/repo/.cindy-worktrees/feat-x',
        mode: 'handled',
        inboxHandledAt: expect.any(String),
      },
    ]);
    expect(handledOpts).toEqual([{ markSilent: true }]);
    expect(archiveSession).not.toHaveBeenCalled();
    const [row] = await db.select().from(sessions);
    expect(
      taskInboxSection(
        {
          status: row!.status,
          worktreePath: row!.worktreePath,
          lastTurnInboxPolicy: row!.lastTurnInboxPolicy,
          inboxHandledAt: row!.inboxHandledAt ? new Date(row!.inboxHandledAt).toISOString() : null,
          lastActivityAt: new Date(row!.lastActivityAt!).toISOString(),
        },
        { waiting: false, running: false },
        Date.now(),
      ),
    ).toBe('archived');
  });

  it('重新出示回执前复核任务身份、处理时间、新活动、水位和共享状态', async () => {
    insertSession('done', { pinned_at: 1, last_activity_at: 2 });
    sqlite.exec("UPDATE sessions SET inbox_handled_at = 4 WHERE id = 'done'");
    const item = {
      sessionId: 'done', title: 'Task done', workingDir: '/repo', mode: 'handled' as const,
      inboxHandledAt: new Date(4).toISOString(),
    };
    const verify = () => assertRemoteInboxCompletionCurrent(db, 'done', item);
    await expect(verify()).resolves.toBeUndefined();
    await expect(assertRemoteInboxCompletionCurrent(db, 'done', { ...item, sessionId: 'another' })).rejects.toThrow();
    await expect(assertRemoteInboxCompletionCurrent(db, 'done', { ...item, mode: 'archived' })).rejects.toThrow();
    for (const mutation of [
      "UPDATE sessions SET title = 'renamed'",
      "UPDATE sessions SET working_dir = '/different'",
      "UPDATE sessions SET inbox_handled_at = 5",
      "UPDATE sessions SET inbox_handled_at = NULL",
      "UPDATE sessions SET last_activity_at = 6",
      "UPDATE sessions SET status = 'archived'",
      "UPDATE sessions SET hidden_at = 8",
      "UPDATE sessions SET agent_kind = 'acp'",
      "INSERT INTO shared_task_events(shared_task_id, session_id, terminal) VALUES ('shared', 'done', 0)",
    ]) {
      sqlite.exec('SAVEPOINT incoming');
      sqlite.exec(mutation);
      await expect(verify()).rejects.toThrow();
      sqlite.exec('ROLLBACK TO incoming; RELEASE incoming');
    }
  });

  it('resolves following session IDs from direct schedules and active local Orca worker schedules', async () => {
    insertSession('direct-followed');
    insertSession('lead-1', { orca_role: 'lead' });
    insertSession('worker-local', { orca_role: 'worker' });
    insertSession('worker-remote', { orca_role: 'worker' });
    insertSession('lead-remote-only', { orca_role: 'lead' });

    sqlite.prepare(`INSERT INTO orca_teams (id, lead_session_id, status) VALUES (?, ?, ?)`).run('team-1', 'lead-1', 'active');
    sqlite.prepare(`INSERT INTO orca_teams (id, lead_session_id, status) VALUES (?, ?, ?)`).run('team-2', 'lead-remote-only', 'active');
    sqlite
      .prepare(`INSERT INTO orca_workers (id, team_id, session_id, status, execution_device_id) VALUES (?, ?, ?, ?, ?)`)
      .run('w-1', 'team-1', 'worker-local', 'active', null);
    sqlite
      .prepare(`INSERT INTO orca_workers (id, team_id, session_id, status, execution_device_id) VALUES (?, ?, ?, ?, ?)`)
      .run('w-2', 'team-2', 'worker-remote', 'active', 'studio');

    sqlite
      .prepare(`INSERT INTO schedules (id, status, target_session_id) VALUES (?, ?, ?)`)
      .run('sch-direct', 'active', 'direct-followed');
    sqlite
      .prepare(`INSERT INTO schedules (id, status, target_session_id) VALUES (?, ?, ?)`)
      .run('sch-worker-local', 'active', 'worker-local');
    sqlite
      .prepare(`INSERT INTO schedules (id, status, target_session_id) VALUES (?, ?, ?)`)
      .run('sch-worker-remote', 'active', 'worker-remote');
    sqlite
      .prepare(`INSERT INTO schedules (id, status, target_session_id) VALUES (?, ?, ?)`)
      .run('sch-paused', 'paused', 'paused-session');

    const following = await queryFollowingSessionIds(db);
    expect(following.has('direct-followed')).toBe(true);
    expect(following.has('worker-local')).toBe(true);
    expect(following.has('lead-1')).toBe(true);
    expect(following.has('lead-remote-only')).toBe(false);
    expect(following.has('paused-session')).toBe(false);
  });

  it('keeps pinned and followed tasks active via inboxHandled CAS while archiving ordinary tasks', async () => {
    const activityMs = Date.parse('2026-12-11T08:00:00.000Z');
    insertSession('pinned-1', { pinned_at: activityMs - 5000, last_activity_at: activityMs });
    insertSession('followed-1', { last_activity_at: activityMs });
    insertSession('ordinary-1', { last_activity_at: activityMs });
    insertSession('already-archived', { status: 'archived' });
    sqlite.prepare(`INSERT INTO schedules (id, status, target_session_id) VALUES (?, ?, ?)`).run('sch-1', 'active', 'followed-1');

    const patchInboxHandled = vi.fn(async (id: string) => ({
      title: `Task ${id}`,
      workingDir: '/repo',
      inboxHandledAt: '2026-12-11T08:05:00.000Z',
    }));
    const onMarkedHandled = vi.fn();
    const archiveSession = vi.fn(async (id: string) => ({ title: `Task ${id}`, workingDir: '/repo' }));

    const result = await completeSessionsInCore(
      ['pinned-1', 'followed-1', 'ordinary-1', 'already-archived'],
      {
        db,
        callerSessionId: 'pinned-1',
        patchInboxHandled,
        onMarkedHandled,
        archiveSession,
      },
    );

    expect(result.error).toBeUndefined();
    expect(result.changed).toEqual([
      {
        sessionId: 'pinned-1',
        title: 'Task pinned-1',
        workingDir: '/repo',
        mode: 'handled',
        inboxHandledAt: '2026-12-11T08:05:00.000Z',
      },
      {
        sessionId: 'followed-1',
        title: 'Task followed-1',
        workingDir: '/repo',
        mode: 'handled',
        inboxHandledAt: '2026-12-11T08:05:00.000Z',
      },
      {
        sessionId: 'ordinary-1',
        title: 'Task ordinary-1',
        workingDir: '/repo',
        mode: 'archived',
      },
      {
        sessionId: 'already-archived',
        title: 'Task already-archived',
        workingDir: '/repo',
        mode: 'archived',
      },
    ]);
    expect(patchInboxHandled).toHaveBeenCalledWith('pinned-1', '2026-12-11T08:00:00.000Z');
    expect(patchInboxHandled).toHaveBeenCalledWith('followed-1', '2026-12-11T08:00:00.000Z');
    expect(onMarkedHandled).toHaveBeenCalledTimes(2);
    expect(archiveSession).toHaveBeenCalledExactlyOnceWith('ordinary-1', '2026-12-11T08:00:00.000Z');
  });

  it('rejects deleted, canonical companion, and unpinned callerSessionId up front without mutating', async () => {
    insertSession('ok-1');
    insertSession('deleted-1', { status: 'deleted' });
    insertSession('caller-ordinary');
    insertSession('canonical-bot', { source: 'bot', pinned_at: 1000 });
    sqlite
      .prepare(`INSERT INTO bot_session_links (session_id, bot_id, role) VALUES (?, ?, ?)`)
      .run('canonical-bot', 'bot-1', 'canonical');

    const patchInboxHandled = vi.fn();
    const archiveSession = vi.fn();

    await expect(
      completeSessionsInCore(['ok-1', 'deleted-1'], { db, patchInboxHandled, archiveSession }),
    ).resolves.toMatchObject({ changed: [], error: {
      sessionId: 'deleted-1', beforeWrites: true, cause: { code: 'PRECONDITION_FAILED' },
    } });

    await expect(
      completeSessionsInCore(['ok-1', 'caller-ordinary'], {
        db,
        callerSessionId: 'caller-ordinary',
        patchInboxHandled,
        archiveSession,
      }),
    ).resolves.toMatchObject({ changed: [], error: {
      sessionId: 'caller-ordinary', beforeWrites: true, cause: { code: 'PRECONDITION_FAILED' },
    } });

    await expect(
      completeSessionsInCore(['ok-1', 'canonical-bot'], { db, patchInboxHandled, archiveSession }),
    ).resolves.toMatchObject({ changed: [], error: {
      sessionId: 'canonical-bot', beforeWrites: true, cause: { code: 'PRECONDITION_FAILED' },
    } });

    expect(patchInboxHandled).not.toHaveBeenCalled();
    expect(archiveSession).not.toHaveBeenCalled();
  });

  // 单测入口用真实内存库。即使危险目标排在普通任务后面，预检也必须保证零副作用。
  it('整批拒绝不可见、受管、来源不明和临时接管的任务', async () => {
    insertSession('first');
    insertSession('hidden', { hidden_at: 1000 });
    insertSession('worker', { orca_role: 'worker' });
    insertSession('ssh', { remote_host_id: 'server' });
    insertSession('remote-agent');
    sqlite.exec("UPDATE sessions SET agent_device_id = 'other-device' WHERE id = 'remote-agent'");
    insertSession('linked');
    sqlite.exec("INSERT INTO bot_session_links (session_id) VALUES ('linked')");
    insertSession('remote');
    sqlite.prepare("UPDATE sessions SET orca_remote_lead = '{}' WHERE id = 'remote'").run();
    const sources = ['review', 'side-chat', 'plugin', 'plugin-page', 'shared', 'unknown', 'feishu', 'feishu-hook'];
    for (const source of sources) insertSession(source, { source });
    insertSession('missing-source');
    sqlite.exec("UPDATE sessions SET source = NULL WHERE id = 'missing-source'");
    insertSession('half-route', { source: 'slack', pinned_at: 10 });
    sqlite.exec("UPDATE sessions SET im_bot_context_id = 'team' WHERE id = 'half-route'");
    insertSession('invalid-route', { source: 'slack' });
    sqlite.exec("UPDATE sessions SET im_bot_context_id = 'team', im_user_id = ' ' WHERE id = 'invalid-route'");
    insertSession('takeover');
    sqlite.exec("INSERT INTO im_bindings (target_session_id) VALUES ('takeover')");
    insertSession('ambiguous');
    sqlite.exec("UPDATE sessions SET im_user_id = 'legacy-user' WHERE id = 'ambiguous'");
    const patchInboxHandled = vi.fn();
    const archiveSession = vi.fn();
    const blocked = [
      'hidden', 'worker', 'remote', 'ssh', 'remote-agent', 'linked', ...sources, 'missing-source',
      'half-route', 'invalid-route', 'takeover', 'ambiguous', 'missing',
    ];
    for (const id of blocked) {
      const result = await completeSessionsInCore(['first', id], { db, patchInboxHandled, archiveSession });
      expect(result, id).toMatchObject({ changed: [], error: { sessionId: id, beforeWrites: true } });
    }
    expect(archiveSession).not.toHaveBeenCalled();
    expect(patchInboxHandled).not.toHaveBeenCalled();
  });

  it('锁内复核拒绝新增活动、置顶、关注、隐藏和接管，保留首项并停止后续操作', async () => {
    insertSession('first');
    insertSession('next');
    insertSession('last');
    sqlite.exec("UPDATE sessions SET last_activity_at = NULL WHERE id = 'next'");
    const activity = '2026-12-11T07:59:59.000Z';
    const recheck = () => assertInboxCompletionTargetCurrent(db, 'next', 'archived', activity);
    await expect(recheck()).resolves.toMatchObject({ row: { id: 'next', status: 'active' } });
    for (const mutation of [
      "UPDATE sessions SET user_send_at = user_send_at + 1 WHERE id = 'next'",
      "UPDATE sessions SET worktree_path = '/repo/wt' WHERE id = 'next'",
      "UPDATE sessions SET pinned_at = 1 WHERE id = 'next'",
      "UPDATE sessions SET hidden_at = 1 WHERE id = 'next'",
      "INSERT INTO schedules (status, target_session_id) VALUES ('active', 'next')",
      "INSERT INTO im_bindings (target_session_id) VALUES ('next')",
    ]) {
      sqlite.exec('SAVEPOINT waiting');
      sqlite.exec(mutation);
      await expect(recheck(), mutation).rejects.toMatchObject({
        code: mutation.includes('hidden_at') ? 'NOT_FOUND' : 'PRECONDITION_FAILED',
      });
      sqlite.exec('ROLLBACK TO waiting; RELEASE waiting');
    }

    const committed: string[] = [];
    const result = await completeSessionsInCore(['first', 'next', 'last'], {
      db,
      beforeMutation: async id => {
        if (id === 'next') sqlite.exec("UPDATE sessions SET pinned_at = 1 WHERE id = 'next'");
      },
      patchInboxHandled: vi.fn(),
      archiveSession: async (id, expected) => {
        await assertInboxCompletionTargetCurrent(db, id, 'archived', expected);
        committed.push(id);
        return { title: '已归档', workingDir: null };
      },
    });
    expect(committed).toEqual(['first']);
    expect(result).toMatchObject({
      changed: [{ sessionId: 'first', title: '已归档' }],
      error: { sessionId: 'next', cause: { code: 'PRECONDITION_FAILED' } },
    });
    await expect(assertInboxCompletionTargetCurrent(db, 'next', 'handled', activity)).resolves.toMatchObject({ row: { id: 'next', pinnedAt: 1 } });
    sqlite.exec("UPDATE sessions SET pinned_at = NULL WHERE id = 'next'");
    await expect(assertInboxCompletionTargetCurrent(db, 'next', 'handled', activity))
      .rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
  });

  it('共享未关闭的目标整批拒绝，所有共享均关闭后才可打开和完成', async () => {
    for (const id of ['first', 'shared']) insertSession(id);
    const archiveSession = vi.fn(async () => ({ title: null, workingDir: null }));
    const deps = { db, archiveSession, patchInboxHandled: vi.fn() };
    const complete = () => completeSessionsInCore(['first', 'shared'], deps);
    sqlite.exec(`INSERT INTO shared_task_events (session_id, shared_task_id, terminal) VALUES
      ('shared', 'old', 0), ('shared', 'old', 1), ('shared', 'new', 0)`);
    expect(await queryVisibleOpenSessionTarget(db, 'shared')).toBeNull();
    expect(await complete()).toMatchObject({ changed: [], error: { sessionId: 'shared', beforeWrites: true } });
    sqlite.exec("INSERT INTO shared_task_events (session_id, shared_task_id, terminal) VALUES ('shared', 'new', 1)");
    expect(await completeSessionsInCore(['first', 'shared'], { ...deps, isShared: id => id === 'shared' }))
      .toMatchObject({ changed: [], error: { sessionId: 'shared', beforeWrites: true } });
    expect(archiveSession).not.toHaveBeenCalled();
    expect(await queryVisibleOpenSessionTarget(db, 'shared')).toMatchObject({ id: 'shared' });
    expect((await complete()).changed).toHaveLength(2);
  });

  it('正在运行的普通任务不能被归档，撤销或失败后不继续处理', async () => {
    insertSession('running');
    insertSession('last');
    const archiveSession = vi.fn();
    const result = await completeSessionsInCore(['running', 'last'], {
      db, isBusyForArchive: id => id === 'running', archiveSession, patchInboxHandled: vi.fn(),
    });
    expect(result).toMatchObject({
      changed: [], error: { sessionId: 'running', cause: { code: 'PRECONDITION_FAILED' } },
    });
    expect(archiveSession).not.toHaveBeenCalled();
  });

  it('does not fall back to archiving a lead when reading its worker bindings fails', async () => {
    insertSession('lead', { orca_role: 'lead' });
    insertSession('worker', { orca_role: 'worker' });
    sqlite.prepare('INSERT INTO schedules (id, status, target_session_id) VALUES (?, ?, ?)')
      .run('worker-schedule', 'active', 'worker');
    sqlite.exec('DROP TABLE orca_workers');
    const patchInboxHandled = vi.fn();
    const archiveSession = vi.fn();

    await expect(completeSessionsInCore(['lead'], { db, patchInboxHandled, archiveSession })).rejects.toThrow();
    expect(patchInboxHandled).not.toHaveBeenCalled();
    expect(archiveSession).not.toHaveBeenCalled();
  });

  it('stops batch on busy pinned task or CAS conflict and returns partial changed items', async () => {
    insertSession('pinned-1', { pinned_at: 1000 });
    insertSession('pinned-busy', { pinned_at: 1000 });
    insertSession('pinned-cas', { pinned_at: 1000 });

    const onMarkedHandled = vi.fn();
    const busyRes = await completeSessionsInCore(['pinned-1', 'pinned-busy'], {
      db,
      isBusyForArchive: (id) => id === 'pinned-busy',
      patchInboxHandled: vi.fn(async (id) => ({ title: id, workingDir: null, inboxHandledAt: '2026-12-11T08:05:00.000Z' })),
      onMarkedHandled,
      archiveSession: vi.fn(),
    });
    expect(busyRes.changed.map((c) => c.sessionId)).toEqual(['pinned-1']);
    expect(busyRes.error?.sessionId).toBe('pinned-busy');
    expect((busyRes.error?.cause as Error).message).toContain(TASK_BUSY_ARCHIVE_BLOCKED_MESSAGE);
    expect(onMarkedHandled).toHaveBeenCalledExactlyOnceWith('pinned-1');

    const casRes = await completeSessionsInCore(['pinned-1', 'pinned-cas'], {
      db,
      patchInboxHandled: vi.fn(async (id) => {
        if (id === 'pinned-cas') throw createIpcError('PRECONDITION_FAILED', 'Inbox activity changed before completion');
        return { title: id, workingDir: null, inboxHandledAt: '2026-12-11T08:05:00.000Z' };
      }),
      onMarkedHandled,
      archiveSession: vi.fn(),
    });
    expect(casRes.changed.map((c) => c.sessionId)).toEqual(['pinned-1']);
    expect(casRes.error?.sessionId).toBe('pinned-cas');
    expect((casRes.error?.cause as Error).message).toContain('Inbox activity changed before completion');
  });

  it('filters visible open_session targets excluding deleted, hidden, and worker sessions', async () => {
    insertSession('open-ok', { title: 'Openable' });
    insertSession('open-archived', { status: 'archived', title: 'Archived' });
    insertSession('open-deleted', { status: 'deleted' });
    insertSession('open-hidden', { hidden_at: 1000 });
    insertSession('open-worker', { orca_role: 'worker' });

    expect(await queryVisibleOpenSessionTarget(db, 'open-ok')).toMatchObject({ id: 'open-ok', title: 'Openable' });
    expect(await queryVisibleOpenSessionTarget(db, 'open-archived')).toMatchObject({ id: 'open-archived' });
    expect(await queryVisibleOpenSessionTarget(db, 'open-deleted')).toBeNull();
    expect(await queryVisibleOpenSessionTarget(db, 'open-hidden')).toBeNull();
    expect(await queryVisibleOpenSessionTarget(db, 'open-worker')).toBeNull();
  });
});

it('只标记同任务的未读终态运行，同一自动化只返回一次，撤销后停止写入', async () => {
  const list = async () => [
    { sessionId: 'other', runId: 'other', status: 'success' },
    { sessionId: 'task', runId: 'live', status: 'running' },
    { sessionId: 'task', runId: 'seen', status: 'success', readAt: 10 },
    { sessionId: 'task', runId: 'finished', status: 'success' },
    { sessionId: 'task', runId: 'failed', status: 'failed' },
    { sessionId: 'task', runId: 'aborted', status: 'aborted' },
    { sessionId: 'task', runId: 'interrupted', status: 'interrupted' },
  ];
  const mark = vi.fn(async (runId: string) => runId === 'interrupted' ? null : 'schedule');
  const schedules = await markHandledInboxRunsRead('task', () => {}, { list, mark });
  expect([...schedules]).toEqual(['schedule']);
  expect(mark.mock.calls.flat()).toEqual(['finished', 'failed', 'aborted', 'interrupted']);

  mark.mockClear();
  const assertCommit = () => {
    if (mark.mock.calls.length) throw new Error('账号已切换');
  };
  await expect(markHandledInboxRunsRead('task', assertCommit, { list, mark })).rejects.toThrow('账号已切换');
  expect(mark).toHaveBeenCalledExactlyOnceWith('finished');
});
