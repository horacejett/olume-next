import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { loadSqliteVec } from '../../../desktop/src/main/localDb/__tests__/sqliteVecTestUtils.js';
import {
  checkMigrationCompatibility, prepareMigrationRuntimeManifest, runMigrationReplay,
} from '../../../desktop/src/main/localDb/migrationRunner.js';
import { ownerDatabasePath } from '../../../desktop/src/main/localDb/modelDefaultsProfile.js';
import { registerCjkSeg } from '../../../desktop/src/main/localDb/registerCjkSeg.js';
import { fixtureOwner } from './lifecycle-files.js';
import { identity } from '../agent/wave4/databaseScanGrants.js';

const drizzleDir = fileURLToPath(new URL('../../../desktop/drizzle/', import.meta.url));
export { fixtureOwner };

// 只创建全新测试文件。构造数据用的连接关闭后，Host 才能以只读方式打开。
export function createStorageFixture(profile: string): string {
  const file = ownerDatabasePath(profile, fixtureOwner);
  fs.closeSync(fs.openSync(file, 'wx', 0o600));
  const original = identity(file);
  const db = new Database(file, { fileMustExist: true });
  try {
    if (identity(file) !== original) throw new Error('临时库已更换');
    seedStorageFixture(db);
    return file;
  } finally {
    db.close();
  }
}

// 交接阶段已持有 BEGIN IMMEDIATE，崩溃时由 SQLite 回滚未完成的整批迁移。
export function seedStorageFixture(db: Database.Database) {
  const file = db.name;
  const original = identity(file);
  loadSqliteVec(db);
  prepareMigrationRuntimeManifest(file, drizzleDir, db);
  runMigrationReplay(db, { drizzleDir });
  registerCjkSeg(db);
  db.exec(`
    INSERT INTO sessions(id, title, status, created_at, updated_at) VALUES
      ('s','测试','archived',0,0), ('d','测试','deleted',0,0),
      ('a','测试','active',0,0), ('f','测试','active',1,9000000000000);
    INSERT INTO messages(id, session_id, client_id, role, content, created_at)
      SELECT id,id,id,'user','测试',0 FROM sessions;
  `);
  if (identity(file) !== original) throw new Error('临时库已更换');
}

export function verifyStorageFixture(db: Database.Database) {
  const report = checkMigrationCompatibility(db, drizzleDir, db.name);
  if (!report.compatible || db.pragma('quick_check(1)', { simple: true }) !== 'ok') {
    throw new Error('临时数据库不兼容或损坏');
  }
  return report.databaseVersion;
}

export function openStoragePreview(file: string) {
  const original = identity(file);
  const db = new Database(file, { readonly: true, fileMustExist: true });
  try {
    if (identity(file) !== original) throw new Error('临时库已更换');
    db.pragma('trusted_schema = OFF');
    db.pragma('query_only = ON');
    const schema = verifyStorageFixture(db);
    if (!db.readonly || identity(file) !== original) throw new Error('临时库已更换');
    return { db, schema };
  } catch (error) {
    db.close();
    throw error;
  }
}
