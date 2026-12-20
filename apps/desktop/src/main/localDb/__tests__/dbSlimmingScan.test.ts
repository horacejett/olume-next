import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import { describe, expect, it, onTestFinished } from 'vitest';

import { createMigratedSmokeDb } from './dbWorkerTestUtils.js';
import { createDbClient } from '../client/DbClient.js';
import { createLocalDbMaintenanceIpcHandlers } from '../ipc/maintenance.js';
import { isDbSlimmingWorkerBusy } from '../dbSlimmingWorkerClient.js';

import type { ScanAggregateRow } from '../dbSlimmingProcessProtocol.js';
import { DB_SLIMMING_SCAN_SQL, readDbSlimmingScan } from '../dbSlimmingScan.js';

describe('read-only database preview', () => {
  function fixture() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-db-scan-'));
    onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }));
    return { dir, dbFilePath: path.join(dir, 'owner.db') };
  }

  it.each(['同一路径换库', '换号', '同号新代次', '更换客户端', '文件消失', '原文件移回'])(
    '%s 后的回调、异常和迟到通知都不能隔离原健康库',
    async change => {
      const { dir, dbFilePath } = fixture();
      createMigratedSmokeDb(dbFilePath);
      const drizzleDir = path.join(dir, 'drizzle');
      fs.mkdirSync(drizzleDir);
      const original = await createDbClient({
        dbPath: dbFilePath, drizzleDir, useInlineWorker: true,
        betterSqliteModulePath: require.resolve('better-sqlite3'),
      });
      let client = original;
      let owner = { ownerId: 'owner', scopeKey: 'scope-1' };
      let report: () => void = () => { throw new Error('扫描没有启动'); };
      const pending = Promise.withResolvers<ScanAggregateRow>();
      const handlers = createLocalDbMaintenanceIpcHandlers({
        captureOwner: () => owner,
        isOwnerCurrent: snapshot => snapshot.scopeKey === owner.scopeKey && snapshot.ownerId === owner.ownerId,
        getDbClientOwnerId: () => owner.ownerId,
        getDbClient: () => client,
        getCurrentDbPath: () => dbFilePath,
        getUserDataDir: () => dir,
        isWorkerBusy: () => false,
        scanDatabase: (_, onCorruption) => {
          report = onCorruption;
          return pending.promise;
        },
        canSchedule: () => false,
        selectBackupDirectory: async () => null,
        confirmActiveTaskCleanup: async () => false,
        confirmWithoutBackup: async () => false,
        revealFile: async () => false,
        relaunch: () => { throw new Error('不得重启'); },
      });
      try {
        await expect(original.queryOne('SELECT 2 AS n')).resolves.toEqual({ n: 2 });
        const scan = handlers.scan({ archiveAgeMonths: 1 });
        if (change === '换号') owner = { ownerId: 'other', scopeKey: 'scope-2' };
        else if (change === '同号新代次') owner = { ...owner, scopeKey: 'scope-3' };
        else if (change === '更换客户端') client = await createDbClient({ useInlineWorker: true });
        else {
          fs.renameSync(dbFilePath, dbFilePath + '.old');
          if (change !== '文件消失') createMigratedSmokeDb(dbFilePath);
        }
        if (change !== '原文件移回') expect(report).not.toThrow();
        const afterCallback = original.corruptionError;
        pending.reject(Object.assign(new Error('replacement database'), { code: 'SQLITE_CORRUPT' }));
        const result = await Promise.allSettled([scan]);
        if (change === '原文件移回') {
          fs.renameSync(dbFilePath, dbFilePath + '.replacement');
          fs.renameSync(dbFilePath + '.old', dbFilePath);
        }
        expect(report).not.toThrow();
        await expect(original.queryOne('SELECT 3 AS n')).resolves.toEqual({ n: 3 });
        expect(afterCallback).toBeNull();
        expect(original.corruptionError).toBeNull();
        expect(client.corruptionError).toBeNull();
        expect(result[0]).toMatchObject({ status: 'rejected', reason: { code: 'PRECONDITION_FAILED' } });
      } finally {
        await original.dispose();
        if (client !== original) await client.dispose();
      }
    },
  );

  it('admits a normal query and transaction while the isolated scan is pending', async () => {
    const { dir, dbFilePath } = fixture();
    const drizzleDir = path.join(dir, 'drizzle');
    fs.mkdirSync(drizzleDir);
    fs.writeFileSync(path.join(drizzleDir, '0000_init.sql'), 'CREATE TABLE migration_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
    createMigratedSmokeDb(dbFilePath);
    const client = await createDbClient({
      dbPath: dbFilePath, drizzleDir, useInlineWorker: true,
      betterSqliteModulePath: require.resolve('better-sqlite3'),
    });
    try {
      await client.exec('CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, title_source TEXT, working_dir TEXT, updated_at INTEGER, status TEXT)');
      await client.exec("INSERT INTO sessions VALUES ('s','old','user','dir',1,'deleted')");
      await client.exec('CREATE TABLE messages (id TEXT, client_id TEXT, role TEXT, content TEXT, tool_use_id TEXT, agent_meta TEXT, agent_kind TEXT, session_id TEXT)');
      await client.exec("INSERT INTO messages VALUES ('i','c','user','abc',NULL,NULL,NULL,'s')");
      const gate = new Int32Array(new SharedArrayBuffer(4));
      const entered = Promise.withResolvers<void>();
      const reader = new Worker(`
        const { workerData, parentPort } = require('node:worker_threads');
        const { gate, sqlite, sql, dbFilePath } = workerData;
        const db = new (require(sqlite))(dbFilePath, { readonly: true, fileMustExist: true });
        db.function('hold_snapshot', content => {
          parentPort.postMessage('reading');
          if (Atomics.wait(gate, 0, 0, 5000) === 'timed-out') throw new Error('writer stalled');
          return content;
        });
        db.exec('CREATE TEMP VIEW messages AS SELECT id,client_id,role,hold_snapshot(content) AS content,tool_use_id,agent_meta,agent_kind,session_id FROM main.messages');
        parentPort.once('message', ({ archivedBeforeMs: cutoff }) => {
          try {
            parentPort.postMessage(db.prepare(sql).get(cutoff, cutoff, 0, cutoff));
          } finally {
            db.close();
          }
        });
      `, { eval: true, workerData: { gate, dbFilePath, sql: DB_SLIMMING_SCAN_SQL, sqlite: require.resolve('better-sqlite3') } });
      const result = Promise.withResolvers<ScanAggregateRow>();
      reader.on('message', message => {
        if (message === 'reading') entered.resolve();
        else result.resolve(message);
      });
      reader.on('error', error => result.reject(error));
      const commands = createLocalDbMaintenanceIpcHandlers({
        captureOwner: () => ({ ownerId: 'owner', scopeKey: 'scope' }),
        isOwnerCurrent: () => true,
        getDbClientOwnerId: () => 'owner',
        getDbClient: () => client,
        getCurrentDbPath: () => dbFilePath,
        getUserDataDir: () => dir,
        isWorkerBusy: isDbSlimmingWorkerBusy,
        scanDatabase: async input => {
          reader.postMessage(input);
          return result.promise;
        },
        canSchedule: () => false,
        selectBackupDirectory: async () => null,
        confirmActiveTaskCleanup: async () => false,
        confirmWithoutBackup: async () => false,
        revealFile: async () => false,
        relaunch: () => {},
      });
      const pending = commands.scan({ archiveAgeMonths: 1 });
      try {
        await Promise.race([entered.promise, pending.then(() => { throw new Error('scan finished before reading'); })]);
        await expect(client.query('SELECT title FROM sessions')).resolves.toEqual([{ title: 'old' }]);
        await client.tx('sessions.renameTitles', { changes: [{ sessionId: 's', title: 'new' }] });
        await expect(client.query('SELECT title FROM sessions')).resolves.toEqual([{ title: 'new' }]);
      } finally {
        Atomics.store(gate, 0, 1);
        Atomics.notify(gate, 0);
        try {
          await expect(pending).resolves.toMatchObject({ messageCount: 1, estimatedMessageBytes: 9 });
        } finally {
          await reader.terminate();
        }
      }
      expect(readDbSlimmingScan({ dbFilePath, archivedBeforeMs: 100, includeActiveTasks: false }).messageCount).toBe(0);
      const corrupt = Object.assign(new Error('corrupt'), { code: 'SQLITE_CORRUPT' });
      await expect(client.withMaintenanceRead!(async () => { throw corrupt; })).rejects.toBe(corrupt);
      await expect(commands.scan({ archiveAgeMonths: 1 })).rejects.toMatchObject({ code: 'DB_TRANSPORT_NOT_SENT' });
    } finally {
      await client.dispose();
    }
  });

  it('子进程在只读打开前拒绝同路径替代库，不把错误归给原库', () => {
    const { dbFilePath } = fixture();
    createMigratedSmokeDb(dbFilePath);
    const stat = fs.statSync(dbFilePath, { bigint: true });
    const expectedIdentity = `${stat.dev}:${stat.ino}`;
    fs.renameSync(dbFilePath, dbFilePath + '.old');
    fs.writeFileSync(dbFilePath, 'replacement');
    const request = { dbFilePath, expectedIdentity, archivedBeforeMs: 100, includeActiveTasks: false };
    expect(() => readDbSlimmingScan(request)).toThrow(expect.objectContaining({ code: 'PRECONDITION_FAILED' }));
  });

  it('sees committed WAL data and counts only eligible nonempty tasks and UTF-8 bytes', () => {
    const { dbFilePath } = fixture();
    const input = { dbFilePath, archivedBeforeMs: 100, includeActiveTasks: false };
    expect(() => readDbSlimmingScan(input)).toThrow();
    expect(fs.existsSync(dbFilePath)).toBe(false);
    const db = new Database(dbFilePath);
    try {
      db.pragma('journal_mode = WAL');
      db.pragma('wal_autocheckpoint = 0');
      db.exec(`
        CREATE TABLE sessions (id TEXT PRIMARY KEY, status TEXT, updated_at INTEGER);
        CREATE TABLE messages (id TEXT, client_id TEXT, role TEXT, content TEXT,
          tool_use_id TEXT, agent_meta TEXT, agent_kind TEXT, session_id TEXT);
        INSERT INTO sessions VALUES ('d','deleted',100), ('a','archived',99), ('b','active',100),
          ('empty','deleted',1), ('recent','deleted',101), ('recentA','archived',101), ('recentB','active',101);
        INSERT INTO messages SELECT id,'c','user','中',NULL,NULL,NULL,id FROM sessions WHERE id != 'empty';
        INSERT INTO messages VALUES ('x','c','user','🎉','tool','{}','dev','d');
        BEGIN;
        INSERT INTO messages VALUES ('z','c','user','uncommitted',NULL,NULL,NULL,'a');
      `);
      expect(readDbSlimmingScan(input)).toEqual({
        activeTaskCount: 0, archivedTaskCount: 1, deletedTaskCount: 1, messageCount: 3, estimatedMessageBytes: 37,
      });
      expect(readDbSlimmingScan({ ...input, includeActiveTasks: true })).toEqual({
        activeTaskCount: 1, archivedTaskCount: 1, deletedTaskCount: 1, messageCount: 4, estimatedMessageBytes: 46,
      });
    } finally {
      db.close();
    }
  });
});
