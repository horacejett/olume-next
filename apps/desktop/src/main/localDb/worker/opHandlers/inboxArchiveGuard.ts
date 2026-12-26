import type Database from 'better-sqlite3';

import { DESKTOP_TASK_LIST_SESSION_SOURCES } from '../../../../shared/sessionSource.js';
import { isInboxImSource } from '../../../hook-control/inboxBinding.js';

// 和 completeSessionsCore 一致。渠道来源需要核实绑定，不能按普通任务归档。
export const INBOX_ARCHIVE_SOURCES = DESKTOP_TASK_LIST_SESSION_SOURCES.filter(source =>
  source !== 'bot' && source !== 'plugin' && source !== 'shared' &&
  source !== 'feishu-hook' && !isInboxImSource({ source }),
);

/** 在 sessions.setStatus 写事务内复查。inline worker 用 toString 嵌入，不能捕获模块变量。 */
export function assertInboxArchiveCurrent(
  db: Database.Database,
  payload: Record<string, unknown>,
  sessionIds: string[],
  allowedSources: readonly string[],
): void {
  if (!Object.hasOwn(payload, 'inboxExpectedActivity')) return;
  const activity = payload.inboxExpectedActivity;
  const expected = typeof activity === 'string' ? Date.parse(activity) : null;
  const validActivity = activity === null ||
    (expected !== null && Number.isFinite(expected) && new Date(expected).toISOString() === activity);
  if (sessionIds.length !== 1 || payload.status !== 'archived' || !validActivity) {
    throw Object.assign(new Error('收件箱归档需要单个任务和有效的活动时间。'), { code: 'INVALID_ARGS' });
  }

  // 0136 未包含 im_channel，兼容已有该列的工作区。每个共享 ID 的终态都不可逆。
  const hasChannel = db.prepare("SELECT 1 FROM pragma_table_info('sessions') WHERE name = 'im_channel'").get();
  const row = db.prepare(`
    SELECT s.source FROM sessions s
    WHERE s.id = ? AND s.status = 'active' AND s.pinned_at IS NULL AND s.hidden_at IS NULL
      AND NULLIF(TRIM(s.worktree_path), '') IS NULL
      AND COALESCE(s.last_activity_at, s.user_send_at) IS ?
      AND s.orca_role IS NOT 'worker' AND s.orca_remote_lead IS NULL
      AND s.remote_host_id IS NULL AND s.agent_device_id IS NULL
      AND s.im_default_route IS NULL AND s.im_bot_context_id IS NULL AND s.im_user_id IS NULL
      AND s.feishu_bot_app_id IS NULL AND s.feishu_open_id IS NULL
      ${hasChannel ? 'AND s.im_channel IS NULL' : ''}
      AND NOT EXISTS (SELECT 1 FROM im_bindings WHERE target_session_id = s.id)
      AND NOT EXISTS (SELECT 1 FROM bot_session_links WHERE session_id = s.id)
      AND NOT EXISTS (
        SELECT 1 FROM shared_task_events WHERE session_id = s.id
        GROUP BY shared_task_id HAVING MAX(terminal) IS NOT 1
      )
      AND NOT EXISTS (SELECT 1 FROM schedules WHERE status = 'active' AND target_session_id = s.id)
      AND NOT EXISTS (
        SELECT 1 FROM orca_teams t
        JOIN orca_workers w ON w.team_id = t.id
        JOIN sessions worker ON worker.id = w.session_id
        JOIN schedules job ON job.target_session_id = w.session_id
        WHERE t.lead_session_id = s.id AND t.status = 'active' AND w.execution_device_id IS NULL
          AND worker.status = 'active' AND job.status = 'active'
      )
  `).get(sessionIds[0], expected) as { source: string } | undefined;
  if (!row || !allowedSources.includes(row.source)) {
    throw Object.assign(new Error('任务状态已变化，请重新查询后再操作。'), { code: 'PRECONDITION_FAILED' });
  }
}
