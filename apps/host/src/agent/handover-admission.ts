// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。保留逐库排他检查与发布前复核，只接临时资料验证，禁止产品迁移和桌面接管。
import { lstatSync, readdirSync, realpathSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { acquireHostAdmission, AdmissionError, type HandoverGate } from '../handover-gate.js';
import { isHostLeaseDatabaseName } from '../runtime-lock.js';

interface IsolatedCutover {
  writerVersion?: 1 | 2;
  sealRetirement?(): void;
  assertCurrent(): void;
  verifyRetirement?(): void | Promise<void>;
  completeProfile?(): void;
  verifyDatabase(db: Database.Database, preparing: boolean): void;
}

function accountFileIdentity(file: string): string {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !stat.ino || realpathSync.native(file) !== file) {
    throw new AdmissionError('HANDOVER_UNVERIFIED');
  }
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

function accountFile(entry: { name: string }): boolean {
  return /^olume-.+\.db$/.test(entry.name) && !isHostLeaseDatabaseName(entry.name);
}

export async function admitHostProfile(profile: string, cutover?: IsolatedCutover) {
  const locks: Database.Database[] = [];
  const accountDatabases = new Map<string, string>();
  let preparing = false;
  const gate: HandoverGate = {
    writerVersion: cutover?.writerVersion,
    assertWritable: () => cutover?.assertCurrent(),
    async verifyRetirement(root) {
      if (!cutover || root !== profile) throw new AdmissionError('HANDOVER_UNVERIFIED');
      cutover.assertCurrent();
      await cutover.verifyRetirement?.();
    },
    async prepareProfile() { preparing = true; },
    sealRetirement() {
      const canonicalRoot = realpathSync(profile);
      const files = readdirSync(profile, { withFileTypes: true }).filter(accountFile);
      if (files.length !== accountDatabases.size) throw new AdmissionError('HANDOVER_UNVERIFIED');
      if (files.some(entry => !entry.isFile() || accountDatabases.get(join(canonicalRoot, entry.name)) !== accountFileIdentity(join(profile, entry.name))))
        throw new AdmissionError('HANDOVER_UNVERIFIED');
      cutover?.assertCurrent();
      if (preparing) {
        for (const db of locks) db.exec('COMMIT');
        cutover?.completeProfile?.();
      }
      cutover?.sealRetirement?.();
    },
    async fenceDatabases(root) {
      const files = (await readdir(root, { withFileTypes: true })).filter(accountFile);
      for (const entry of files) {
        if (!entry.isFile()) throw new AdmissionError('HANDOVER_UNVERIFIED');
        const file = join(root, entry.name);
        const identity = accountFileIdentity(file);
        for (const suffix of ['-shm', '-wal', '-journal', '.migration-runtime.json']) {
          const sidecar = lstatSync(file + suffix, { bigint: true, throwIfNoEntry: false });
          if (sidecar && (!sidecar.isFile() || sidecar.nlink !== 1n)) throw new AdmissionError('HANDOVER_UNVERIFIED');
        }
        const db = new Database(file, { fileMustExist: true, timeout: 0 });
        locks.push(db);
        if (identity !== accountFileIdentity(file)) throw new AdmissionError('HANDOVER_UNVERIFIED');
        try { db.exec('BEGIN IMMEDIATE'); }
        catch (error) {
          if (['SQLITE_BUSY', 'SQLITE_LOCKED'].includes((error as { code?: string }).code ?? ''))
            throw new AdmissionError('WRITER_STILL_RUNNING');
          throw error;
        }
        if (identity !== accountFileIdentity(file)) throw new AdmissionError('HANDOVER_UNVERIFIED');
        accountDatabases.set(file, identity);
      }
      for (const db of locks) cutover?.verifyDatabase(db, preparing);
    },
  };
  let release: (() => void) | undefined;
  try {
    const occupancy = await acquireHostAdmission(profile, gate, cutover !== undefined);
    release = occupancy.release;
    return occupancy;
  } finally {
    const errors: unknown[] = [];
    for (const db of locks) {
      try { db.close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) {
      release?.();
      throw new AggregateError(errors, '无法关闭交接期间的数据库连接');
    }
  }
}
