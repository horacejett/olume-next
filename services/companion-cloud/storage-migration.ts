import { constants } from 'node:fs';
import {
  closeSync, fsyncSync, lstatSync, linkSync, mkdtempSync, openSync,
  readdirSync, realpathSync, rmSync, unlinkSync, writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {
  exportLegacyCompanionState, openCompanionSqliteStore, readLegacyCompanionState,
} from './sqlite-store.ts';
import { validateState } from './state.ts';
import { requireValue } from './store.ts';
import {
  exportLegacyObjectMetadata, migrateLegacyObjectMetadata, openObjectMetadata, readObjectMetadataSnapshot,
} from './object-store.ts';

export const BOT_SQLITE_FILENAME = 'state.sqlite';
const LEGACY_FILENAME = 'state.json';
const ROLLBACK_FILENAME = 'state.json.rollback';
type StorageOperation = 'import' | 'check' | 'export-rollback';
const present = (filename: string) => lstatSync(filename, { throwIfNoEntry: false }) !== undefined;

export function requirePrivateFile(filename: string) {
  const info = lstatSync(filename);
  requireValue(info.isFile() && info.nlink === 1 && !(info.mode & 0o077) &&
    info.uid === process.getuid?.() && info.size > 0, 500, 'BOT_STORAGE_FILE_UNAPPROVED');
}

function syncDirectory(directory: string) {
  const fd = openSync(directory, constants.O_RDONLY);
  try { fsyncSync(fd); }
  finally { closeSync(fd); }
}

function checkedObjectDirectory(directory: string) {
  const objects = path.join(directory, 'objects');
  const info = lstatSync(objects, { throwIfNoEntry: false });
  if (!info) return undefined;
  requireValue(info.isDirectory() && realpathSync(objects) === objects && !(info.mode & 0o077) &&
    info.uid === process.getuid?.(), 500, 'BOT_STORAGE_DIRECTORY_UNAPPROVED');
  return objects;
}

function assertEmptyTargets(...targets: string[]) {
  if (targets.some(present))
    throw Object.assign(new Error('EEXIST: BOT_STORAGE_TARGET_EXISTS'), { code: 'EEXIST' });
}

function importObjects(objects: string) {
  const source = path.join(objects, LEGACY_FILENAME);
  if (present(source)) {
    requirePrivateFile(source);
    migrateLegacyObjectMetadata(objects);
    return;
  }
  requireValue(readdirSync(path.join(objects, 'bytes')).length === 0, 500, 'OBJECT_BYTES_WITHOUT_INDEX');
  openObjectMetadata(objects, 'sqlite').close();
}

function exportRollback(directory: string, objects: string | undefined, store: ReturnType<typeof openCompanionSqliteStore>) {
  const target = path.join(directory, ROLLBACK_FILENAME);
  const objectsTarget = objects && path.join(objects, ROLLBACK_FILENAME);
  assertEmptyTargets(target, ...(objectsTarget ? [objectsTarget] : []));
  exportLegacyCompanionState(store, target);
  if (!objects || !objectsTarget) return;
  try { exportLegacyObjectMetadata(objects, objectsTarget); }
  catch (error) {
    unlinkSync(target);
    syncDirectory(directory);
    throw error;
  }
}

export function requirePrivateDirectory(directory: string) {
  requireValue(path.isAbsolute(directory) && path.normalize(directory) === directory &&
    realpathSync(directory) === directory, 500, 'BOT_STORAGE_DIRECTORY_UNAPPROVED');
  const info = lstatSync(directory);
  requireValue(info.isDirectory() && !(info.mode & 0o077) &&
    info.uid === process.getuid?.(), 500, 'BOT_STORAGE_DIRECTORY_UNAPPROVED');
}

/** 在停写目录中生成新库或回退文件。使用与 BOT 主存储相同的写锁。 */
export function migrateBotStorage(operation: StorageOperation, directory: string) {
  requirePrivateDirectory(directory);
  const lock = path.join(directory, '.writer.lock');
  const fd = openSync(lock, 'wx', 0o600);
  const sqlite = path.join(directory, BOT_SQLITE_FILENAME);
  try {
    writeFileSync(fd, `${process.pid}\n`);
    const objects = checkedObjectDirectory(directory);
    if (operation !== 'import') {
      requirePrivateFile(sqlite);
      const store = openCompanionSqliteStore(sqlite);
      try {
        requireValue(store.isInitialized(), 500, 'BOT_STORAGE_UNINITIALIZED');
        if (operation === 'check') {
          validateState(store.snapshot());
          if (objects) readObjectMetadataSnapshot(objects);
        } else exportRollback(directory, objects, store);
      } finally {
        store.close();
      }
      return;
    }
    assertEmptyTargets(sqlite, ...(objects ? [path.join(objects, BOT_SQLITE_FILENAME)] : []));
    const oldFile = path.join(directory, LEGACY_FILENAME);
    requirePrivateFile(oldFile);
    const state = readLegacyCompanionState(oldFile);
    const staging = mkdtempSync(path.join(directory, '.sqlite-import-'));
    try {
      const candidate = path.join(staging, BOT_SQLITE_FILENAME);
      const store = openCompanionSqliteStore(candidate);
      try { store.importState(state); }
      finally { store.close(); }
      if (objects) importObjects(objects);
      linkSync(candidate, sqlite);
      unlinkSync(candidate);
      syncDirectory(directory);
    } finally {
      rmSync(staging, { recursive: true });
    }
  } finally {
    closeSync(fd);
    unlinkSync(lock);
  }
}
