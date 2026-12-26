import Database from 'better-sqlite3';
import { getTableColumns, getTableName } from 'drizzle-orm';
import * as schema from '../schema.js';

// 沿用 Cindy v0.1.198 原测建表方式，默认只包含 OLUME 当前 schema 的列。
export function createTaskInboxFixture() {
  const raw = new Database(':memory:');
  for (const table of [
    schema.sessions,
    schema.taskTags,
    schema.sessionTaskTags,
    schema.pluginTaskRequests,
    schema.imBindings,
    schema.sharedTaskEvents,
    schema.messages,
    schema.botProfiles,
    schema.botProfileVersions,
    schema.botSessionLinks,
    schema.botDelegations,
    schema.schedules,
    schema.scheduleRuns,
    schema.scheduleSessionLatestRuns,
    schema.orcaTeams,
    schema.orcaWorkers,
  ]) {
    raw.exec(
      `CREATE TABLE "${getTableName(table)}" (${Object.values(getTableColumns(table))
        .map((column) => `"${column.name}" ${column.getSQLType()}`)
        .join(',')})`,
    );
  }
  return raw;
}
