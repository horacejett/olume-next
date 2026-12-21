// 移植 Cindy #21071 的两级恢复场景，复用 OLUME 的实际发布序列及分叉身份校验。
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { expect, it, onTestFinished, vi } from 'vitest';

import { backupDb, getCleanBackupPath, listIsoBackups, tryRestoreWithFallback } from '../backup';
import { createBetterSqliteDatabase } from '../betterSqliteFactory';
import {
  listMigrations, migrationRuntimeManifestPath, prepareMigrationRuntimeManifest,
  readSchemaVersion, runMigrationReplay,
} from '../migrationRunner';
import { sessionToCamel } from '../mapper';
import { sessions } from '../schema';
import { loadSqliteVec, supportsBundledSqliteVec } from './sqliteVecTestUtils';

const drizzleDir = path.resolve(__dirname, '../../../../drizzle');
const test = it.runIf(supportsBundledSqliteVec);
const latest = '.bak.2099-01-01T00-00-00-000Z';

function fingerprint(file: string) {
  const stat = fs.statSync(file, { bigint: true });
  return {
    id: stat.ino,
    modified: stat.mtimeNs,
    digest: createHash('sha256').update(fs.readFileSync(file)).digest('hex'),
  };
}

async function setup(version: number) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-restore-'));
  onTestFinished(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'olume-test.db');
  const db = createBetterSqliteDatabase(file);
  try {
    loadSqliteVec(db);
    db.pragma('journal_mode = WAL');
    const pending = listMigrations(drizzleDir).filter(migration => migration.seq <= version);
    runMigrationReplay(db, { drizzleDir, pending });
    db.exec(`
      INSERT INTO sessions(id,title,created_at,updated_at) VALUES('old','原有任务',1,1);
      INSERT INTO messages(id,client_id,session_id,role,content,created_at) VALUES('a','a','old','user','原有内容',1);
    `);
    if (version >= 133) db.exec("UPDATE sessions SET last_turn_inbox_policy='silent'");
    const snapshot = await backupDb(db, file);
    if (!snapshot || snapshot === 'NO_DB_TO_BACKUP') throw new Error('缺少测试备份');
    return { file, snapshot, clean: getCleanBackupPath(file) };
  } finally {
    db.close();
  }
}

test.each([129, 130, 131, 132, 133, 134, 135])('跳过过新的快照，从 %i 的在线备份恢复后可升级并再次打开', async version => {
  const { file, snapshot, clean } = await setup(version);
  const db = createBetterSqliteDatabase(file);
  try {
    db.exec("UPDATE migration_meta SET value='999' WHERE key='schema_version'");
  } finally {
    db.close();
  }
  fs.copyFileSync(file, clean);
  fs.copyFileSync(file, file + latest);
  const sources = [snapshot, clean, file + latest];
  const before = sources.map(fingerprint);
  fs.writeFileSync(file, 'corrupt');
  expect(tryRestoreWithFallback(file, drizzleDir)?.source).toBe('iso');
  expect(sources.map(fingerprint)).toEqual(before);
  for (const source of sources) {
    for (const suffix of ['-shm', '-wal', '-journal']) expect(fs.existsSync(source + suffix)).toBe(false);
  }
  const restored = createBetterSqliteDatabase(file);
  try {
    loadSqliteVec(restored);
    expect(readSchemaVersion(restored)).toBe(version);
    prepareMigrationRuntimeManifest(file, drizzleDir, restored);
    runMigrationReplay(restored, { drizzleDir });
    expect(restored.prepare('SELECT content FROM messages').pluck().all()).toEqual(['原有内容']);
  } finally {
    restored.close();
  }
  const reopened = createBetterSqliteDatabase(file);
  try {
    expect(prepareMigrationRuntimeManifest(file, drizzleDir, reopened).bootstrappedLegacyBaseline).toBe(false);
    expect(runMigrationReplay(reopened, { drizzleDir }).applied).toEqual([]);
    const row = drizzle(reopened).select().from(sessions).get();
    if (!row) throw new Error('恢复后缺少原有会话');
    expect(sessionToCamel({ ...row, messageCount: 1 }).lastTurnInboxPolicy).toBe(version >= 133 ? 'silent' : null);
  } finally {
    reopened.close();
  }
});

test('优先选择兼容的 clean 文件', async () => {
  const { file, snapshot, clean } = await setup(131);
  fs.copyFileSync(snapshot, clean);
  fs.writeFileSync(file, 'corrupt');
  expect(tryRestoreWithFallback(file, drizzleDir)?.source).toBe('clean');
});

test.each(['过新', '0130 异源', '0131 异源', '0132 异源', '0133 异源', '0134 异源', '0135 异源', '缺失触发来源', '缺失调度版本', '错误索引', '缺失通知列', '不完整', '残留日志', '硬链接', '原库有 WAL', '目标清单冲突'])(
  '%s 时保留原文件和所有恢复来源', async scenario => {
    const { file, snapshot, clean } = await setup(135);
    const db = createBetterSqliteDatabase(snapshot);
    try {
      loadSqliteVec(db);
      if (scenario === '过新') db.exec("UPDATE migration_meta SET value='999' WHERE key='schema_version'");
      if (scenario === '0130 异源') db.exec("UPDATE migration_history SET file_name='0130_parallel_devos.sql' WHERE seq=130");
      if (scenario === '0131 异源') db.exec("UPDATE migration_history SET content_hash='foreign' WHERE seq=131");
      if (scenario === '0132 异源') db.exec("UPDATE migration_history SET file_name='0132_foreign.sql' WHERE seq=132");
      if (scenario === '0133 异源') db.exec("UPDATE migration_history SET content_hash='foreign' WHERE seq=133");
      if (scenario === '0134 异源') db.exec("UPDATE migration_history SET content_hash='foreign' WHERE seq=134");
      if (scenario === '0135 异源') db.exec("UPDATE migration_history SET content_hash='foreign' WHERE seq=135");
      if (scenario === '缺失触发来源') db.exec('ALTER TABLE schedule_runs DROP COLUMN trigger_source');
      if (scenario === '缺失调度版本') db.exec('ALTER TABLE schedules DROP COLUMN schedule_revision');
      if (scenario === '错误索引') db.exec('DROP INDEX idx_messages_rewind_at; CREATE INDEX idx_messages_rewind_at ON messages(rewind_at)');
      if (scenario === '缺失通知列') db.exec('ALTER TABLE sessions DROP COLUMN last_turn_inbox_policy');
      if (scenario === '不完整') db.exec('DROP TABLE sessions');
    } finally {
      db.close();
    }
    if (scenario === '残留日志') fs.writeFileSync(snapshot + '-journal', 'pending');
    if (scenario === '硬链接') fs.linkSync(snapshot, clean);
    if (scenario === '原库有 WAL') fs.writeFileSync(file + '-wal', 'pending');
    if (scenario === '目标清单冲突') fs.writeFileSync(migrationRuntimeManifestPath(file), '{}');
    fs.writeFileSync(file, 'corrupt');
    const paths = [file, snapshot];
    const before = paths.map(fingerprint);
    expect(tryRestoreWithFallback(file, drizzleDir)).toBeNull();
    expect(paths.map(fingerprint)).toEqual(before);
  },
);

// Cindy #21071 的同毫秒在线备份失败场景。正式版也不能覆盖已有快照。
test('同一时刻备份失败后保留已有 WAL 快照，重试分配新文件', async () => {
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  onTestFinished(() => { vi.useRealTimers(); });
  const { file, snapshot } = await setup(131);
  const before = fingerprint(snapshot);
  const db = createBetterSqliteDatabase(file);
  try {
    const failure = Object.assign(new Error('disk full'), { code: 'SQLITE_FULL' });
    const original = vi.spyOn(db, 'backup').mockRejectedValueOnce(failure);
    const onFailure = vi.fn();
    await expect(backupDb(db, file, { onFailure })).resolves.toBeNull();
    expect(onFailure).toHaveBeenCalledWith(failure);
    expect(listIsoBackups(file)).toEqual([snapshot]);
    expect(fingerprint(snapshot)).toEqual(before);
    original.mockRestore();
    await expect(backupDb(db, file)).resolves.toBe(file + '.bak.2026-01-01T00-00-00-001Z');
    expect(fingerprint(snapshot)).toEqual(before);
  } finally {
    db.close();
  }
});
