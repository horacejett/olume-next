import Database from 'better-sqlite3';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, onTestFinished } from 'vitest';

import {
  checkMigrationCompatibility,
  hashMigrationFile,
  migrationRuntimeManifestPath,
  MigrationRuntimeManifestError,
  prepareMigrationRuntimeManifest,
} from '../migrationRunner';

const cleanupDirs: string[] = [];

afterEach(() => {
  for (const dir of cleanupDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function createDrizzleDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'cindy-passive-migrations-'));
  cleanupDirs.push(dir);
  writeFileSync(path.join(dir, '0000_init.sql'), 'CREATE TABLE first (id TEXT);\n', 'utf8');
  writeFileSync(path.join(dir, '0001_second.sql'), 'CREATE TABLE second (id TEXT);\n', 'utf8');
  return dir;
}

function createDb(schemaVersion: number, withHistory = true): Database.Database {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE migration_meta (
      key TEXT PRIMARY KEY NOT NULL,
      value TEXT NOT NULL
    );
    INSERT INTO migration_meta (key, value) VALUES ('schema_version', '${schemaVersion}');
  `);
  if (withHistory) {
    db.exec(`
      CREATE TABLE migration_history (
        seq INTEGER PRIMARY KEY NOT NULL,
        file_name TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        applied_at INTEGER NOT NULL
      );
    `);
  }
  return db;
}

function seedExactHistory(db: Database.Database, drizzleDir: string): void {
  const insert = db.prepare(
    `INSERT INTO migration_history (seq, file_name, content_hash, applied_at)
     VALUES (?, ?, ?, ?)`,
  );
  for (const fileName of ['0000_init.sql', '0001_second.sql']) {
    insert.run(
      Number(fileName.slice(0, 4)),
      fileName,
      hashMigrationFile(path.join(drizzleDir, fileName)),
      123,
    );
  }
}

describe('writer migration identity at the 0130 fork', () => {
  const drizzleDir = path.resolve(__dirname, '../../../../drizzle');
  const fileName = '0130_plugin_engine_approval_key.sql';
  const sqlPath = path.join(drizzleDir, fileName);

  function ownerDbPath(): string {
    const dir = mkdtempSync(path.join(tmpdir(), 'olume-writer-migrations-'));
    cleanupDirs.push(dir);
    return path.join(dir, 'owner.db');
  }

  it('allows a 0129 database to prepare a pending upgrade', () => {
    const db = createDb(129);
    onTestFinished(() => { db.close(); });
    expect(prepareMigrationRuntimeManifest(ownerDbPath(), drizzleDir, db).bootstrappedLegacyBaseline).toBe(true);
  });

  it('accepts an applied OLUME 0130 migration without a manifest and on restart', () => {
    const dbFile = ownerDbPath();
    const db = createDb(130);
    try {
      const prepare = () => prepareMigrationRuntimeManifest(dbFile, drizzleDir, db);
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY)');
      db.exec(readFileSync(sqlPath, 'utf8'));
      db.prepare('INSERT INTO migration_history VALUES (130, ?, ?, 1)').run(fileName, hashMigrationFile(sqlPath));
      expect(prepare().bootstrappedLegacyBaseline).toBe(true);
      expect(prepare().bootstrappedLegacyBaseline).toBe(false);
    } finally {
      db.close();
    }
  });

  it.each([
    [129, 'premature local history'],
    [129, 'foreign name'],
    [130, 'foreign name'],
    [130, 'different SQL'],
    [130, 'missing history'],
    [130, 'missing approval column'],
  ] as const)(
    'at schema %i refuses %s before publishing an OLUME manifest',
    (version, conflict) => {
      const dbFile = ownerDbPath();
      const db = createDb(version);
      try {
        db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY)');
        if (version === 130 && conflict !== 'missing approval column') db.exec(readFileSync(sqlPath, 'utf8'));
        if (conflict !== 'missing history') {
          db.prepare('INSERT INTO migration_history VALUES (130, ?, ?, 1)').run(
            conflict === 'foreign name' ? '0130_parallel_devos.sql' : fileName,
            conflict === 'different SQL' ? 'other' : hashMigrationFile(sqlPath),
          );
        }
        const before = db.serialize();
        expect(() => prepareMigrationRuntimeManifest(dbFile, drizzleDir, db)).toThrow(/0130/);
        expect(existsSync(migrationRuntimeManifestPath(dbFile))).toBe(false);
        expect(db.serialize().equals(before)).toBe(true);
      } finally {
        db.close();
      }
    },
  );

  it.each(['foreign', 'missing column', 'premature', 'different hash', 'matching'])(
    'checks the second fork before recreating a lost sidecar (%s)', conflict => {
      const dbFile = ownerDbPath();
      const db = createDb(conflict === 'premature' ? 130 : 131);
      onTestFinished(() => { db.close(); });
      db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY); CREATE TABLE schedules (id TEXT PRIMARY KEY)');
      db.exec(readFileSync(sqlPath, 'utf8'));
      const insert = db.prepare('INSERT INTO migration_history VALUES (?, ?, ?, 1)');
      insert.run(130, fileName, hashMigrationFile(sqlPath));
      const name = '0131_schedule_agent_device.sql';
      if (conflict !== 'missing column') db.exec('ALTER TABLE schedules ADD COLUMN agent_device_id TEXT');
      insert.run(131, conflict === 'foreign' ? '0131_other.sql' : name,
        conflict === 'different hash' ? 'bad' : hashMigrationFile(path.join(drizzleDir, name)));
      const prepare = () => prepareMigrationRuntimeManifest(dbFile, drizzleDir, db);
      if (conflict === 'matching') {
        expect(prepare().bootstrappedLegacyBaseline).toBe(true);
      } else {
        expect(prepare).toThrow(/0131/);
        expect(existsSync(migrationRuntimeManifestPath(dbFile))).toBe(false);
      }
    },
  );

  it.each([130, 131])(
    'does not substitute the writer manifest for missing or foreign history at %i',
    (version) => {
      const dbFile = ownerDbPath();
      const db = createDb(129);
      try {
        prepareMigrationRuntimeManifest(dbFile, drizzleDir, db);
        const manifest = migrationRuntimeManifestPath(dbFile);
        const original = readFileSync(manifest, 'utf8');
        db.prepare('UPDATE migration_meta SET value = ?').run(String(version));
        db.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY)');
        db.exec(readFileSync(sqlPath, 'utf8'));
        if (version === 131) {
          db.exec("INSERT INTO migration_history VALUES (130, '0130_parallel_devos.sql', 'other', 1)");
        }
        expect(() => prepareMigrationRuntimeManifest(dbFile, drizzleDir, db)).toThrow(/0130/);
        expect(readFileSync(manifest, 'utf8')).toBe(original);
      } finally {
        db.close();
      }
    },
  );
});

describe('checkMigrationCompatibility', () => {
  it('accepts an exact schema version and migration history match', () => {
    const drizzleDir = createDrizzleDir();
    const db = createDb(1);
    try {
      seedExactHistory(db, drizzleDir);

      expect(checkMigrationCompatibility(db, drizzleDir)).toEqual({
        compatible: true,
        databaseVersion: 1,
        checkoutVersion: 1,
        issues: [],
      });
    } finally {
      db.close();
    }
  });

  it('rejects a database with pending checkout migrations', () => {
    const drizzleDir = createDrizzleDir();
    const db = createDb(0);
    try {
      const first = '0000_init.sql';
      db.prepare(
        `INSERT INTO migration_history (seq, file_name, content_hash, applied_at)
         VALUES (?, ?, ?, ?)`,
      ).run(0, first, hashMigrationFile(path.join(drizzleDir, first)), 123);

      const report = checkMigrationCompatibility(db, drizzleDir);
      expect(report.compatible).toBe(false);
      expect(report.issues.map((issue) => issue.kind)).toEqual([
        'schema-version-behind',
        'history-entry-missing',
      ]);
    } finally {
      db.close();
    }
  });

  it('rejects a database newer than the checkout', () => {
    const drizzleDir = createDrizzleDir();
    const db = createDb(2);
    try {
      seedExactHistory(db, drizzleDir);

      const report = checkMigrationCompatibility(db, drizzleDir);
      expect(report.compatible).toBe(false);
      expect(report.issues).toEqual([
        { kind: 'schema-version-ahead', databaseVersion: 2, checkoutVersion: 1 },
      ]);
    } finally {
      db.close();
    }
  });

  it('rejects drifted, missing, or unexpected migration history entries', () => {
    const drizzleDir = createDrizzleDir();
    const db = createDb(1);
    try {
      db.prepare(
        `INSERT INTO migration_history (seq, file_name, content_hash, applied_at)
         VALUES (?, ?, ?, ?)`,
      ).run(0, '0000_renamed.sql', 'wrong-hash', 123);
      db.prepare(
        `INSERT INTO migration_history (seq, file_name, content_hash, applied_at)
         VALUES (?, ?, ?, ?)`,
      ).run(99, '0099_future.sql', 'future-hash', 123);

      const report = checkMigrationCompatibility(db, drizzleDir);
      expect(report.compatible).toBe(false);
      expect(report.issues.map((issue) => issue.kind)).toEqual([
        'history-entry-mismatch',
        'history-entry-missing',
        'history-entry-unexpected',
      ]);
    } finally {
      db.close();
    }
  });

  it('fails closed when migration_history is unavailable', () => {
    const drizzleDir = createDrizzleDir();
    const db = createDb(1, false);
    try {
      const report = checkMigrationCompatibility(db, drizzleDir);
      expect(report.compatible).toBe(false);
      expect(report.issues[0]?.kind).toBe('history-unavailable');
    } finally {
      db.close();
    }
  });

  it.each(['abc', '1junk', '9007199254740992', '-1', '01'])(
    'fails closed for an invalid schema_version value: %s',
    (value) => {
      const drizzleDir = createDrizzleDir();
      const db = createDb(1);
      try {
        seedExactHistory(db, drizzleDir);
        db.prepare(`UPDATE migration_meta SET value=? WHERE key='schema_version'`).run(value);

        const report = checkMigrationCompatibility(db, drizzleDir);
        expect(report.compatible).toBe(false);
        expect(report.databaseVersion).toBe(-1);
        expect(report.issues.map((issue) => issue.kind)).toContain('history-unavailable');
      } finally {
        db.close();
      }
    },
  );

  it('includes companion TS scripts in the persisted runtime identity', () => {
    const drizzleDir = createDrizzleDir();
    const scriptsDir = path.join(drizzleDir, 'scripts');
    mkdirSync(scriptsDir);
    const scriptPath = path.join(scriptsDir, '0001_second.ts');
    writeFileSync(scriptPath, 'export function run() { return "first"; }\n', 'utf8');
    const dbFilePath = path.join(drizzleDir, 'shared.db');
    const db = createDb(1);
    try {
      seedExactHistory(db, drizzleDir);
      prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db);
      expect(checkMigrationCompatibility(db, drizzleDir, dbFilePath).compatible).toBe(true);

      writeFileSync(scriptPath, 'export function run() { return "changed"; }\n', 'utf8');
      const report = checkMigrationCompatibility(db, drizzleDir, dbFilePath);
      expect(report.compatible).toBe(false);
      expect(report.issues.map((issue) => issue.kind)).toContain('runtime-manifest-mismatch');
    } finally {
      db.close();
    }
  });

  it('never overwrites the identity of an already applied companion TS migration', () => {
    const db = createDb(1);
    onTestFinished(() => { db.close(); });
    const drizzleDir = createDrizzleDir();
    const scriptsDir = path.join(drizzleDir, 'scripts');
    mkdirSync(scriptsDir);
    const scriptPath = path.join(scriptsDir, '0001_second.ts');
    writeFileSync(scriptPath, 'export function run() { return "applied-a"; }\n', 'utf8');
    const dbFilePath = path.join(drizzleDir, 'shared.db');

    prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db);
    writeFileSync(scriptPath, 'export function run() { return "checkout-b"; }\n', 'utf8');

    expect(() => prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db)).toThrow(
      /applied migration runtime identity changed at seq 1/,
    );
  });

  it('classifies an application missing an applied migration without weakening the guard', () => {
    const db = createDb(1);
    onTestFinished(() => { db.close(); });
    const drizzleDir = createDrizzleDir();
    const dbFilePath = path.join(drizzleDir, 'shared.db');
    prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db);
    rmSync(path.join(drizzleDir, '0001_second.sql'));

    try {
      prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db);
      throw new Error('expected a missing applied migration failure');
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationRuntimeManifestError);
      expect(error).toMatchObject({
        code: 'applied-migration-missing-from-application',
        seq: 1,
        fileName: '0001_second.sql',
      });
      expect((error as Error).message).toContain('current application is missing applied migration');
    }
  });

  it('normalizes the known bad 0062 companion identity back to canonical', () => {
    const sourceDrizzleDir = path.resolve(__dirname, '../../../../drizzle');
    const drizzleDir = mkdtempSync(path.join(tmpdir(), 'cindy-runtime-identity-repair-'));
    cleanupDirs.push(drizzleDir);
    const scriptsDir = path.join(drizzleDir, 'scripts');
    mkdirSync(scriptsDir);

    const fileName = '0062_flaky_mimic.sql';
    const sqlPath = path.join(drizzleDir, fileName);
    const scriptPath = path.join(scriptsDir, '0062_flaky_mimic.ts');
    const canonicalScript = readFileSync(
      path.join(sourceDrizzleDir, 'scripts', '0062_flaky_mimic.ts'),
      'utf8',
    );
    const badScript = canonicalScript.replace('@lizi/maker-scheduler', '@cindy/maker-scheduler');
    writeFileSync(sqlPath, readFileSync(path.join(sourceDrizzleDir, fileName), 'utf8'), 'utf8');
    writeFileSync(scriptPath, badScript, 'utf8');

    expect(hashMigrationFile(sqlPath)).toBe(
      '77b8741ac31c159eb422746c0165d102ad65693236c80d0ff055fd70cd43fe68',
    );
    expect(hashMigrationFile(scriptPath)).toBe(
      '0ea82003cac0419a4a483b0afc1743d6fdba0b50085104720d5b2561e721072d',
    );

    const dbFilePath = path.join(drizzleDir, 'shared.db');
    const db = createDb(62);
    try {
      prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db);
      writeFileSync(scriptPath, canonicalScript, 'utf8');
      expect(hashMigrationFile(scriptPath)).toBe(
        '0a72ba2d89237b4b7322ffbbeb644c94e01be7d159851e220f51c03edfa80b78',
      );
      db.prepare(
        `INSERT INTO migration_history (seq, file_name, content_hash, applied_at)
         VALUES (?, ?, ?, ?)`,
      ).run(62, fileName, hashMigrationFile(sqlPath), 123);

      expect(checkMigrationCompatibility(db, drizzleDir, dbFilePath).compatible).toBe(true);
      expect(() => prepareMigrationRuntimeManifest(dbFilePath, drizzleDir, db)).not.toThrow();
      const repaired = JSON.parse(readFileSync(`${dbFilePath}.migration-runtime.json`, 'utf8')) as {
        migrations: Array<{ scriptHash: string | null }>;
      };
      expect(repaired.migrations[0]?.scriptHash).toBe(
        '0a72ba2d89237b4b7322ffbbeb644c94e01be7d159851e220f51c03edfa80b78',
      );
    } finally {
      db.close();
    }
  });

  it('fails closed when the runtime identity has not been published by a primary', () => {
    const drizzleDir = createDrizzleDir();
    const db = createDb(1);
    try {
      seedExactHistory(db, drizzleDir);
      const report = checkMigrationCompatibility(
        db,
        drizzleDir,
        path.join(drizzleDir, 'missing.db'),
      );
      expect(report.compatible).toBe(false);
      expect(report.issues.map((issue) => issue.kind)).toContain('runtime-manifest-unavailable');
    } finally {
      db.close();
    }
  });
});
