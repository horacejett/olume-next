import { chmodSync, existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { botOwnerKey } from '../bot-owner-key.ts';
import { createModel } from './model.ts';
import { openCompanionSqliteStore, readLegacyCompanionState } from './sqlite-store.ts';
import { BOT_SQLITE_FILENAME, migrateBotStorage } from './storage-migration.ts';

const folders: string[] = [];
afterEach(() => {
  for (const directory of folders.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function seed() {
  const directory = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'olume-bot-migration-')));
  folders.push(directory);
  const principal = { ownerId: 'synthetic-owner', region: 'cn' as const, deviceId: 'fixture',
    sessionId: 'session', expiresAt: Date.now() + 60_000 };
  const model = createModel(directory, Date.now);
  try {
    model.request({ principal }, '/me', 'GET', null, new URLSearchParams());
  } finally {
    model.close();
  }
  return { directory, principal, original: path.join(directory, 'state.json') };
}

test('停写后导入，SQLite 写入保留到新回退文件，原快照不被覆盖', () => {
  const { directory, principal, original } = seed();
  const before = readFileSync(original);
  migrateBotStorage('import', directory);
  migrateBotStorage('check', directory);
  expect(readFileSync(original)).toEqual(before);
  const store = openCompanionSqliteStore(path.join(directory, BOT_SQLITE_FILENAME));
  try {
    store.transaction((tx) => {
      const key = botOwnerKey(principal);
      const previous = tx.readOwner(key)!;
      const next = structuredClone(previous);
      next.human.name = 'SQLite 提交后的姓名';
      tx.writeOwner(key, previous, next);
    });
  } finally {
    store.close();
  }
  migrateBotStorage('export-rollback', directory);
  const rollback = readLegacyCompanionState(path.join(directory, 'state.json.rollback'));
  expect(rollback.owners[botOwnerKey(principal)].human.name).toBe('SQLite 提交后的姓名');
  expect(readFileSync(original)).toEqual(before);
  expect(() => migrateBotStorage('import', directory)).toThrow(/EEXIST/);
  expect(() => migrateBotStorage('export-rollback', directory)).toThrow(/EEXIST/);
  expect(existsSync(path.join(directory, '.writer.lock'))).toBe(false);
});

test('在线写者、非私有源文件、符号链接和空 SQLite 库禁止离线切换', () => {
  const { directory, original } = seed();
  const lock = path.join(directory, '.writer.lock');
  writeFileSync(lock, 'synthetic-online\n', { mode: 0o600, flag: 'wx' });
  expect(() => migrateBotStorage('import', directory)).toThrow(/EEXIST/);
  expect(readFileSync(lock, 'utf8')).toBe('synthetic-online\n');
  rmSync(lock);
  chmodSync(original, 0o644);
  expect(() => migrateBotStorage('import', directory)).toThrow('BOT_STORAGE_FILE_UNAPPROVED');
  rmSync(original);
  symlinkSync(lock, original);
  expect(() => migrateBotStorage('import', directory)).toThrow('BOT_STORAGE_FILE_UNAPPROVED');
  expect(existsSync(path.join(directory, BOT_SQLITE_FILENAME))).toBe(false);
  const store = openCompanionSqliteStore(path.join(directory, BOT_SQLITE_FILENAME));
  store.close();
  expect(() => migrateBotStorage('check', directory)).toThrow('BOT_STORAGE_UNINITIALIZED');
});
