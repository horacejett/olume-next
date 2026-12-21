import { sql } from 'drizzle-orm';
import { BOT_GROUP_NO_REPLY_SENTINEL } from '../../shared/botGroupChat.js';
import { readGroupRunDeliveries } from '../scheduler-host/cindyGroupDeliveryStore.js';
import { LATEST_VISIBLE_PREVIEW_FILTER_SQL } from './sessionListProjection.sql.js';

// 本分支只导出预览筛选条件，沿用原版排除空助手消息的子查询。
const LATEST_VISIBLE_PREVIEW_FROM_SQL = `FROM messages m
      WHERE m.session_id = sessions.id
        AND ${LATEST_VISIBLE_PREVIEW_FILTER_SQL}
        AND (m.role != 'assistant' OR m.content NOT IN ('""', ''))
        AND (sessions.cleared_at IS NULL OR m.created_at > sessions.cleared_at)
      ORDER BY m.created_at DESC, m.rowid DESC LIMIT 1`;

export function scheduledPreviewRun(includeUncached: boolean) {
  const uncached = includeUncached ? sql`NULLIF(sessions.list_preview, '') IS NULL OR` : sql.empty();
  return sql<string | null>`CASE
  WHEN sessions.source IS NOT 'plugin-page' AND (
    ${uncached} ((sessions.list_preview_role IS NULL OR sessions.list_preview_role = 'assistant')
      AND trim(sessions.list_preview, char(9,10,13,32)) = ${BOT_GROUP_NO_REPLY_SENTINEL})
  )
  THEN (SELECT CASE WHEN m.role = 'assistant' AND json_valid(m.agent_meta)
    THEN CASE WHEN json_extract(m.agent_meta, '$.origin.kind') = 'scheduler'
      AND json_extract(m.agent_meta, '$.assistantPhase') IS NOT 'commentary'
      AND json_extract(m.agent_meta, '$.parentUuid') IS NULL
      AND json_extract(m.agent_meta, '$.failedSamplingAttempt') IS NOT 1
      AND trim(CASE WHEN json_valid(m.content) THEN json_extract(m.content, '$') ELSE m.content END, char(9,10,13,32)) = ${BOT_GROUP_NO_REPLY_SENTINEL}
      THEN json_extract(m.agent_meta, '$.origin.runId') END END
    ${sql.raw(LATEST_VISIBLE_PREVIEW_FROM_SQL)})
  END`.as('scheduled_preview_run');
}

export function createSilentGroupRunLookup(): (runId: string | null | undefined) => boolean {
  let read: ReturnType<typeof readGroupRunDeliveries> | undefined;
  return runId => typeof runId === 'string' && !!runId && (read ??= readGroupRunDeliveries())(runId)?.text === 'SILENT';
}
