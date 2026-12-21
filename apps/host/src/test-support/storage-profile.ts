import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loadSqliteVec } from '../../../desktop/src/main/localDb/__tests__/sqliteVecTestUtils.js';
import {
  checkMigrationCompatibility, prepareMigrationRuntimeManifest, runMigrationReplay,
} from '../../../desktop/src/main/localDb/migrationRunner.js';
import { ownerDatabasePath } from '../../../desktop/src/main/localDb/modelDefaultsProfile.js';
import { identity } from '../agent/wave4/databaseScanGrants.js';

const drizzleDir = fileURLToPath(new URL('../../../desktop/drizzle/', import.meta.url));
export const fixtureOwner = 'isolated-probe';

// 只创建全新测试文件。构造数据用的连接关闭后，Host 才能以只读方式打开。
export function createStorageFixture(profile: string): string {
  const file = ownerDatabasePath(profile, fixtureOwner);
  fs.closeSync(fs.openSync(file, 'wx', 0o600));
  const original = identity(file);
  const db = new Database(file, { fileMustExist: true });
  try {
    if (identity(file) !== original) throw new Error('临时库已更换');
    loadSqliteVec(db);
    prepareMigrationRuntimeManifest(file, drizzleDir, db);
    runMigrationReplay(db, { drizzleDir });
    db.exec(`
      INSERT INTO sessions(id, title, status, created_at, updated_at) VALUES
        ('s','测试','archived',0,0), ('d','测试','deleted',0,0),
        ('a','测试','active',0,0), ('f','测试','active',1,9000000000000);
      INSERT INTO messages(id, session_id, client_id, role, content, created_at)
        SELECT id,id,id,'user','测试',0 FROM sessions;
    `);
    if (identity(file) !== original) throw new Error('临时库已更换');
    return file;
  } finally {
    db.close();
  }
}

export function openStoragePreview(file: string) {
  const original = identity(file);
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (identity(file) !== original) throw new Error('临时库已更换');
    db.pragma('trusted_schema = OFF');
    db.pragma('query_only = ON');
    const report = checkMigrationCompatibility(db, drizzleDir, file);
    if (!db.readonly || !report.compatible || db.pragma('quick_check(1)', { simple: true }) !== 'ok' ||
        identity(file) !== original) {
      throw new Error('临时数据库不兼容或损坏');
    }
    return { db, schema: report.databaseVersion };
  } catch (error) {
    db.close();
    throw error;
  }
}
