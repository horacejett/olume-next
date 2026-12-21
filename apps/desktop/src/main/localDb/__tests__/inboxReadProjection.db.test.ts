import { createTaskInboxFixture } from './taskInboxFixture.js';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { imRouteColumns, isBoundInboxSession } from '../../hook-control/inboxBinding.js';
import { scheduleUnreadSessionStatus } from '../../scheduler-host/scheduleUnread.js';
import { scheduledPreviewRun } from '../scheduledGroupPreview.js';
import { selectVisiblePluginSessionStatusIds } from '../sessionVisibility.js';
import * as schema from '../schema.js';

vi.mock('../../scheduler-host/cindyGroupDeliveryStore.js', () => ({
  readGroupRunDeliveries: () => () => undefined,
}));

let raw: ReturnType<typeof createTaskInboxFixture>;
const { sessions } = schema;
beforeEach(() => { raw = createTaskInboxFixture(); });
afterEach(() => { raw.close(); });

it('按来源、账号可见性与请求范围限制可查询的任务状态', async () => {
  raw.exec(`
    INSERT INTO sessions (id, status, source) VALUES
      ('local','active','desktop'), ('old','archived','shared'), ('deleted','deleted','desktop'),
      ('worker','active','desktop'), ('linked','active','desktop'), ('remote','active','desktop'),
      ('internal','active','bot'), ('review','active','review'), ('side','active','side-chat'),
      ('hidden','active','desktop'), ('page','active','plugin-page'), ('other','active','desktop');
    UPDATE sessions SET hidden_at = 123 WHERE id = 'hidden';
    UPDATE sessions SET orca_role = 'worker' WHERE id = 'worker';
    UPDATE sessions SET orca_remote_lead = '{}' WHERE id = 'remote';
    INSERT INTO bot_session_links (session_id) VALUES ('linked');
  `);
  const db = drizzle(raw, { schema });
  const ids = (await db.select({ id: sessions.id }).from(sessions)).map(row => row.id).filter(id => id !== 'other');
  expect((await selectVisiblePluginSessionStatusIds(db, ids)).map(row => row.id).sort()).toEqual(['local', 'old']);
  expect(await selectVisiblePluginSessionStatusIds(db, [])).toEqual([]);
});

it('旧库只有明确的 IM 双向标识才算已绑定，归档或仅有来源时不算', async () => {
  raw.exec(`
    INSERT INTO sessions (id, status, source, im_bot_context_id, im_user_id, feishu_bot_app_id, feishu_open_id) VALUES
      ('slack', 'active', 'slack', 'team', 'user', NULL, NULL),
      ('feishu', 'active', 'feishu', NULL, NULL, 'app', 'open'),
      ('half', 'active', 'slack', 'team', NULL, NULL, NULL),
      ('archived', 'archived', 'slack', 'team', 'user', NULL, NULL),
      ('local', 'active', 'desktop', 'team', 'user', NULL, NULL);
  `);
  const rows = await drizzle(raw).select({
    id: sessions.id, source: sessions.source, status: sessions.status, ...imRouteColumns(sessions),
  }).from(sessions);
  expect(rows.filter(isBoundInboxSession).map(row => row.id).sort()).toEqual(['feishu', 'slack']);
});

describe('自动化未读状态', () => {
  beforeEach(() => {
    raw.exec(`
      INSERT INTO sessions (id) VALUES ('task');
      INSERT INTO schedules (id, source) VALUES ('auto', 'user'), ('bot', 'bot');
      INSERT INTO schedule_session_latest_runs (session_id, run_id, fired_at) VALUES ('task', 'run', 1);
      INSERT INTO schedule_runs (id, schedule_id, session_id, fired_at, status)
      VALUES ('run', 'auto', 'task', 1, 'failed');
    `);
  });
  const read = () => drizzle(raw).select({ state: scheduleUnreadSessionStatus }).from(sessions).get()?.state;
  it('未读失败优先，预检暂时静默、BOT 自动化或有效回执不提醒', () => {
    expect(read()).toBe('error');
    raw.exec(`UPDATE schedule_runs SET pre_run_hook_result = '{"transientQuiet":true}'`);
    expect(read()).toBeNull();
    raw.exec(`UPDATE schedule_runs SET status = 'success', pre_run_hook_result = NULL, read_at = 0`);
    expect(read()).toBe('done');
    raw.exec('UPDATE schedule_runs SET read_at = 9');
    expect(read()).toBeNull();
    raw.exec("UPDATE schedule_runs SET read_at = NULL, schedule_id = 'bot'");
    expect(read()).toBeNull();
  });
  it('只有同一自动化的新成功记录能消除执行失败，中断仍提示', () => {
    raw.exec(`INSERT INTO schedule_runs (id, schedule_id, session_id, fired_at, status, read_at)
      VALUES ('new', 'bot', 'task', 2, 'success', 3)`);
    expect(read()).toBe('error');
    raw.exec("UPDATE schedule_runs SET schedule_id = 'auto' WHERE id = 'new'");
    expect(read()).toBeNull();
    raw.exec("UPDATE schedule_runs SET status = 'interrupted', read_at = NULL WHERE id = 'new'");
    expect(read()).toBe('error');
  });
  it('历史未读超过 200 条时仍保留每个任务的最新失败，已恢复记录不占用错误标记', () => {
    // 对应上游 storage.db.test 的 250 条历史窗口。既有失败记录排在全局窗口以外。
    const insert = raw.prepare("INSERT INTO schedule_runs (id, schedule_id, session_id, fired_at, status) VALUES (?, 'auto', 'other', ?, 'aborted')");
    for (let i = 0; i < 250; i++) insert.run('old-' + i, i + 2);
    expect(read()).toBe('error');
    raw.exec("INSERT INTO schedule_runs (id, schedule_id, session_id, fired_at, status, read_at) VALUES ('next', 'auto', 'task', 300, 'success', 301)");
    expect(read()).toBeNull();
  });

  it('后续跳过执行且合并完成时只消除预检失败', () => {
    raw.exec(`INSERT INTO schedule_runs (id, schedule_id, session_id, fired_at, status, result_text)
      VALUES ('new', 'auto', 'task', 2, 'skipped', 'PR merged; follow-up ended: #12')`);
    expect(read()).toBe('error');
    raw.exec(`UPDATE schedule_runs SET pre_run_hook_result = '{"decision":"block"}' WHERE id = 'run'`);
    expect(read()).toBeNull();
    raw.exec("UPDATE schedule_runs SET pre_run_hook_result = '{broken' WHERE id = 'new'");
    expect(read()).toBe('error');
  });
});

it('区分自动化静默标记和用户输入，忽略空回复、回退、已清理及格式错误的消息', () => {
  raw.exec(`
    INSERT INTO sessions (id, source, list_preview, list_preview_role)
    VALUES ('task','scheduler','NO_REPLY','assistant');
    INSERT INTO messages (session_id, role, content, created_at, agent_meta)
    VALUES ('task', 'assistant', '"NO_REPLY"', 1, '{"origin":{"kind":"scheduler","runId":"run"}}'),
           ('task', 'assistant', '""', 2, NULL);
  `);
  const read = () => drizzle(raw).select({ run: scheduledPreviewRun(false) }).from(sessions).get()?.run;
  expect(read()).toBe('run');
  raw.exec(`UPDATE sessions SET list_preview_role = 'user'`);
  expect(read()).toBeNull();
  raw.exec(`UPDATE sessions SET list_preview_role = 'assistant', cleared_at = 1`);
  expect(read()).toBeNull();
  raw.exec('UPDATE sessions SET cleared_at = NULL; UPDATE messages SET rewind_at = 3');
  expect(read()).toBeNull();
  raw.exec("UPDATE messages SET rewind_at = NULL, agent_meta = '{broken'");
  expect(read()).toBeNull();
});
