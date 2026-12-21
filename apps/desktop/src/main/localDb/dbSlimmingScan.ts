import Database from 'better-sqlite3';

import { resolveBetterSqliteNativeBinding } from './betterSqliteFactory.js';
import { assertScanSource } from './dbSlimmingIdentity.js';
import { DB_SLIMMING_SCAN_SQL, type DbSlimmingScanRequest, type ScanAggregateRow } from './dbSlimmingScanCore.js';

export { DB_SLIMMING_SCAN_SQL } from './dbSlimmingScanCore.js';

export function readDbSlimmingScan({
  dbFilePath, expectedIdentity, archivedBeforeMs, includeActiveTasks,
}: DbSlimmingScanRequest): ScanAggregateRow {
  assertScanSource(dbFilePath, expectedIdentity);
  let db: Database.Database | undefined;
  try {
    db = new Database(dbFilePath, {
      readonly: true,
      fileMustExist: true,
      nativeBinding: resolveBetterSqliteNativeBinding(),
    });
    assertScanSource(dbFilePath, expectedIdentity);
    return db.prepare(DB_SLIMMING_SCAN_SQL).get(
      archivedBeforeMs, archivedBeforeMs, includeActiveTasks ? 1 : 0, archivedBeforeMs,
    ) as ScanAggregateRow;
  } finally {
    db?.close();
    assertScanSource(dbFilePath, expectedIdentity);
  }
}
