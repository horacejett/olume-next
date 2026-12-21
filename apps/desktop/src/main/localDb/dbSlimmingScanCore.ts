import { DB_SLIMMING_ARCHIVE_AGE_OPTIONS, type DbSlimmingArchiveAge } from '../../shared/localDbMaintenance.js';
import { throwIpcError } from '../utils/ipcValidate.js';

export interface DbSlimmingScanRequest {
  expectedIdentity?: string;
  dbFilePath: string;
  archivedBeforeMs: number;
  includeActiveTasks: boolean;
}

export interface ScanAggregateRow {
  activeTaskCount: number;
  deletedTaskCount: number;
  archivedTaskCount: number;
  messageCount: number;
  estimatedMessageBytes: number;
}

export function validateArchiveAge(value: unknown): DbSlimmingArchiveAge {
  if (!DB_SLIMMING_ARCHIVE_AGE_OPTIONS.includes(value as DbSlimmingArchiveAge)) {
    throwIpcError('INVALID_PARAMS', 'invalid database maintenance archive threshold');
  }
  return value as DbSlimmingArchiveAge;
}

export function validateIncludeActiveTasks(value: unknown): boolean {
  // Missing means the legacy, safest scope for older callers.
  if (value === undefined) return false;
  if (typeof value !== 'boolean') {
    throwIpcError('INVALID_PARAMS', 'invalid active-task database maintenance option');
  }
  return value;
}

/** Uses an exact seven-day duration or calendar months with month-end clamping. */
export function archiveCutoffForAge(
  scannedAt: number,
  archiveAge: DbSlimmingArchiveAge,
): number {
  if (archiveAge === '7-days') {
    return scannedAt - 7 * 24 * 60 * 60 * 1000;
  }
  const cutoff = new Date(scannedAt);
  const dayOfMonth = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - archiveAge);
  const lastDayOfTargetMonth = new Date(
    Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0),
  ).getUTCDate();
  cutoff.setUTCDate(Math.min(dayOfMonth, lastDayOfTargetMonth));
  return cutoff.getTime();
}

export const DB_SLIMMING_SCAN_SQL = `WITH target_sessions AS (
           SELECT id, status
             FROM sessions
            WHERE ((status = 'deleted' AND updated_at <= ?)
               OR (status = 'archived' AND updated_at <= ?)
               OR (? = 1 AND status = 'active' AND updated_at <= ?))
              AND EXISTS (SELECT 1 FROM messages WHERE messages.session_id = sessions.id)
         )
         SELECT
           (SELECT COUNT(*) FROM target_sessions WHERE status = 'active') AS activeTaskCount,
           (SELECT COUNT(*) FROM target_sessions WHERE status = 'deleted') AS deletedTaskCount,
           (SELECT COUNT(*) FROM target_sessions WHERE status = 'archived') AS archivedTaskCount,
           (SELECT COUNT(*)
              FROM messages message
              JOIN target_sessions target ON target.id = message.session_id) AS messageCount,
           (SELECT COALESCE(SUM(
                     length(CAST(message.id AS BLOB)) +
                     length(CAST(message.client_id AS BLOB)) +
                     length(CAST(message.role AS BLOB)) +
                     length(CAST(message.content AS BLOB)) +
                     COALESCE(length(CAST(message.tool_use_id AS BLOB)), 0) +
                     COALESCE(length(CAST(message.agent_meta AS BLOB)), 0) +
                     COALESCE(length(CAST(message.agent_kind AS BLOB)), 0)
                   ), 0)
              FROM messages message
              JOIN target_sessions target ON target.id = message.session_id) AS estimatedMessageBytes`;
