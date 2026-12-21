// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。沿用 agent/handover-admission.test.ts 的账本、进程退出及事务竞争用例，按隔离夹具调整导入与参数。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import {
  chmodSync, copyFileSync, linkSync, mkdtempSync, lstatSync, readdirSync, readFileSync,
  renameSync, realpathSync, rmSync, symlinkSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import {
  acquireHostAdmission, AdmissionError, enterLegacyWriter, isHostProfileAdopted,
  WRITER_ADMISSION_LEDGER_FILE, WRITER_ADMISSION_MARKER_FILE, type HandoverGate,
} from './handover-gate.ts';

import { admitHostProfile } from './agent/handover-admission.js';

// 原测试的辅助写者也使用临时资料，避免继承凭据和产品配置。
function helperEnv(profile: string) {
  return {
    SystemRoot: process.env.SystemRoot, HOME: profile, USERPROFILE: profile, APPDATA: profile,
    LOCALAPPDATA: profile, TMPDIR: profile, TMP: profile, TEMP: profile, TSX_DISABLE_CACHE: '1',
  };
}

function fixture(t: TestContext) {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-')));
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const dbPath = join(profile, 'olume-synthetic.db');
  const db = new DatabaseSync(dbPath);
  db.exec("CREATE TABLE migration_meta(key, value); INSERT INTO migration_meta VALUES('schema_version', '0')");
  db.close();
  const manifest = dbPath + '.migration-runtime.json';
  writeFileSync(manifest, JSON.stringify({ version: 1 }));
  const proof = { assertCurrent() {}, verifyDatabase() {} };
  return { profile, dbPath, proof, manifest };
}

// 隔离夹具保留现有 v1 清单。v2 仅作为反向兼容保护的输入，不对用户库执行升级。
test('handover fences account migrations and retains Host ownership after shutdown', async t => {
  const { proof, profile, manifest } = fixture(t);
  const first = enterLegacyWriter(profile);
  const second = enterLegacyWriter(profile);
  const legacyHost = await admitHostProfile(profile);
  assert.equal(legacyHost.admission, null);
  legacyHost.release();
  first.release();
  const cutover = () => admitHostProfile(profile, proof);
  await assert.rejects(cutover(), { code: 'WRITER_STILL_RUNNING' });
  second.release();
  const before = JSON.parse(readFileSync(manifest, 'utf8'));
  const host = await cutover();
  host.admission!.assertCurrent();
  assert.deepEqual(JSON.parse(readFileSync(manifest, 'utf8')), before);
  assert.throws(() => enterLegacyWriter(profile), { code: 'WRITER_STILL_RUNNING' });
  host.release();
  assert.throws(() => host.admission!.assertCurrent(), { code: 'HANDOVER_UNVERIFIED' });
  assert.throws(() => enterLegacyWriter(profile), { code: 'HOST_PROFILE_ADOPTED' });
  await assert.rejects(admitHostProfile(profile), { code: 'HANDOVER_UNVERIFIED' });
  const restarted = await admitHostProfile(profile, proof);
  restarted.admission!.assertCurrent();
  restarted.release();
});

test('a profile counts as adopted only after the ledger records a handover, not after failed attempts', async t => {
  const { proof, profile } = fixture(t);
  assert.equal(isHostProfileAdopted(join(profile, 'missing')), false);
  assert.equal(isHostProfileAdopted(profile), false);
  writeFileSync(join(profile, 'handover-reboot.sqlite'), '');
  await assert.rejects(admitHostProfile(profile, {
    ...proof, verifyRetirement: async () => { throw new AdmissionError('WRITER_RESTART_REQUIRED'); },
  }), { code: 'WRITER_RESTART_REQUIRED' });
  assert.equal(isHostProfileAdopted(profile), false);
  const host = await admitHostProfile(profile, proof);
  assert.equal(isHostProfileAdopted(profile), true);
  host.release();
  assert.equal(isHostProfileAdopted(profile), true);
  writeFileSync(join(profile, 'writer-admission.sqlite'), 'not a database');
  assert.equal(isHostProfileAdopted(profile), true);
});

test('an account migration fence denies both writers even when the ledger is missing', async t => {
  const { proof, profile, manifest } = fixture(t);
  writeFileSync(manifest, JSON.stringify({ version: 2 }));
  const fenced = readFileSync(manifest);
  assert.throws(() => enterLegacyWriter(profile), { code: 'HOST_PROFILE_ADOPTED' });
  await assert.rejects(admitHostProfile(profile), { code: 'HANDOVER_UNVERIFIED' });
  await assert.rejects(admitHostProfile(profile, proof), { code: 'HANDOVER_UNVERIFIED' });
  assert.deepEqual(readFileSync(manifest), fenced);
});

test('a failed retirement check blocks cutover, and an interrupted fence requires explicit retry', async t => {
  const { proof, profile, manifest } = fixture(t);
  const before = readFileSync(manifest);
  await assert.rejects(admitHostProfile(profile, { ...proof, verifyRetirement: async () => { throw Error(); } }), { code: 'HANDOVER_UNVERIFIED' });
  assert.deepEqual(readFileSync(manifest), before);
  enterLegacyWriter(profile).release();
  await assert.rejects(acquireHostAdmission(profile, {
    verifyRetirement: async () => {},
    fenceDatabases: async () => { throw Error('disk unavailable'); },
  }, true), { code: 'HANDOVER_UNVERIFIED' });
  assert.throws(() => enterLegacyWriter(profile), { code: 'HOST_PROFILE_ADOPTED' });
  await assert.rejects(admitHostProfile(profile), { code: 'HANDOVER_UNVERIFIED' });
  (await admitHostProfile(profile, proof)).release();
});

test('an unlisted account database arriving before publication blocks the fence without touching its contents', async t => {
  const { profile, proof, dbPath } = fixture(t);
  const extra = join(profile, 'olume-foreign.db');
  const before = readFileSync(dbPath + '.migration-runtime.json');
  await assert.rejects(admitHostProfile(profile, {
    ...proof,
    verifyDatabase() { writeFileSync(extra, 'foreign'); },
    completeProfile() { assert.fail('unexpected fence'); },
  }), { code: 'HANDOVER_UNVERIFIED' });
  assert.equal(readFileSync(extra, 'utf8'), 'foreign');
  assert.deepEqual(readFileSync(dbPath + '.migration-runtime.json'), before);
});

test('a future writer floor and unreadable ledger preserve the current profile', async t => {
  const { proof, profile, manifest } = fixture(t);
  (await admitHostProfile(profile, proof)).release();
  const ledger = join(profile, 'writer-admission.sqlite');
  const db = new DatabaseSync(ledger);
  db.exec('UPDATE handover SET minimum = 2');
  db.close();
  const before = readFileSync(manifest);
  assert.throws(() => enterLegacyWriter(profile), { code: 'WRITER_UPGRADE_REQUIRED' });
  await assert.rejects(admitHostProfile(profile), { code: 'WRITER_UPGRADE_REQUIRED' });
  writeFileSync(ledger, 'unreadable ledger');
  await assert.rejects(admitHostProfile(profile), { code: 'HANDOVER_UNVERIFIED' });
  assert.deepEqual(readFileSync(manifest), before);
  assert.equal(readFileSync(ledger, 'utf8'), 'unreadable ledger');
});

test('neither another Host nor an embedded writer enters during migration IO', async t => {
  const { profile, manifest } = fixture(t);
  const inside = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const gate: HandoverGate = {
    verifyRetirement: async () => {},
    fenceDatabases: async () => {
      inside.resolve();
      await resume.promise;
      await readFile(manifest);
    },
  };
  const migrating = acquireHostAdmission(profile, gate, true);
  await inside.promise;
  try {
    await assert.rejects(acquireHostAdmission(profile, gate, true), { code: 'WRITER_STILL_RUNNING' });
    assert.throws(() => enterLegacyWriter(profile), { code: 'WRITER_STILL_RUNNING' });
  } finally {
    resume.resolve();
    (await migrating).release();
  }
  assert.throws(() => enterLegacyWriter(profile), { code: 'HOST_PROFILE_ADOPTED' });
});

test('process death releases the lock without undoing a pending or completed handover', { timeout: 15_000 }, async t => {
  const { profile, proof } = fixture(t);
  for (const phase of ['pending', 'host']) {
    const script = `
      import { acquireHostAdmission } from '${new URL('./handover-gate.ts', import.meta.url).href}';
      const [profile, phase] = process.argv.slice(1);
      setInterval(() => {}, 60000);
      await acquireHostAdmission(profile, {
        verifyRetirement: async () => {},
        fenceDatabases: async () => {
          if (phase === 'pending') { process.send('pending'); await new Promise(() => {}); }
        },
      }, true);
      process.send('host');
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, profile, phase], {
      env: helperEnv(profile), stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exited = once(child, 'exit');
    try {
      assert.deepEqual(await Promise.race([once(child, 'message'), exited]), [phase, undefined]);
      assert.throws(() => enterLegacyWriter(profile), { code: 'WRITER_STILL_RUNNING' });
    } finally {
      child.kill('SIGKILL');
      await exited;
    }
    assert.throws(() => enterLegacyWriter(profile), { code: 'HOST_PROFILE_ADOPTED' });
    if (phase === 'pending') await assert.rejects(admitHostProfile(profile), { code: 'HANDOVER_UNVERIFIED' });
  }
  const resumed = await admitHostProfile(profile, proof);
  resumed.admission!.assertCurrent();
  resumed.release();
});

test('an issued lease checks the identity of the live ledger before allowing another write', async t => {
  const { proof, profile } = fixture(t);
  const host = await admitHostProfile(profile, proof);
  const file = join(profile, 'writer-admission.sqlite');
  try {
    host.admission!.assertCurrent();
    try { renameSync(file, file + '.original'); }
    catch (error) {
      if (process.platform !== 'win32' || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code!)) throw error;
      host.admission!.assertCurrent();
      return;
    }
    writeFileSync(file, 'replacement');
    assert.throws(() => host.admission!.assertCurrent(), { code: 'HANDOVER_UNVERIFIED' });
    assert.equal(readFileSync(file, 'utf8'), 'replacement');
  } finally { host.release(); }
});

test('an open account write transaction blocks publication until SQLite releases it', async t => {
  const { profile, proof, dbPath } = fixture(t);
  const before = readFileSync(dbPath + '.migration-runtime.json');
  const writer = spawn(process.execPath, ['-e', `
    const db = new (require('node:sqlite').DatabaseSync)(process.argv[1]);
    db.exec('BEGIN IMMEDIATE');
    process.once('disconnect', () => db.close());
    process.send('locked');
  `, dbPath], { env: helperEnv(profile), stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
  const closed = once(writer, 'exit');
  try {
    assert.equal((await Promise.race([once(writer, 'message'), closed]))[0], 'locked');
    await assert.rejects(admitHostProfile(profile, proof), { code: 'WRITER_STILL_RUNNING' });
    assert.deepEqual(readFileSync(dbPath + '.migration-runtime.json'), before);
  } finally {
    if (writer.connected) writer.disconnect();
    await closed;
  }
  const host = await admitHostProfile(profile, proof);
  try { host.admission!.assertCurrent(); } finally { host.release(); }
});

test('truncating, deleting, or emptying the ledger after handover still blocks legacy downgrade', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-truncate-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const noopGate: HandoverGate = {
    verifyRetirement: async () => {},
    fenceDatabases: async () => {},
  };
  const host = await acquireHostAdmission(root, noopGate, true);
  host.release();
  writeFileSync(join(root, 'handover-reboot.sqlite'), '');
  const ledger = join(root, WRITER_ADMISSION_LEDGER_FILE);
  const marker = join(root, WRITER_ADMISSION_MARKER_FILE);
  assert.deepEqual(JSON.parse(readFileSync(marker, 'utf8')), { version: 1, profile: root });
  assert.equal(isHostProfileAdopted(root), true);
  truncateSync(ledger, 0);
  assert.equal(lstatSync(ledger, { bigint: true }).size, 0n);
  assert.equal(isHostProfileAdopted(root), true);
  assert.throws(() => enterLegacyWriter(root), { code: 'HOST_PROFILE_ADOPTED' });
  await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
  unlinkSync(ledger);
  assert.equal(isHostProfileAdopted(root), true);
  assert.throws(() => enterLegacyWriter(root), { code: 'HOST_PROFILE_ADOPTED' });
  await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
  unlinkSync(ledger);
  const emptySchema = new DatabaseSync(ledger);
  emptySchema.exec('PRAGMA journal_mode=DELETE; CREATE TABLE scratch(x INTEGER); DROP TABLE scratch;');
  emptySchema.close();
  assert.ok(lstatSync(ledger, { bigint: true }).size >= 4096n);
  assert.equal(isHostProfileAdopted(root), true);
  assert.throws(() => enterLegacyWriter(root), { code: 'HANDOVER_UNVERIFIED' });
  await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
  truncateSync(ledger, 0);
  writeFileSync(marker, '{"version":1,"profile":"/wrong/profile"}');
  assert.equal(isHostProfileAdopted(root), true);
  assert.throws(() => enterLegacyWriter(root), { code: 'HANDOVER_UNVERIFIED' });
  await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
  writeFileSync(marker, 'not json');
  assert.equal(isHostProfileAdopted(root), true);
  assert.throws(() => enterLegacyWriter(root), { code: 'HANDOVER_UNVERIFIED' });
  await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
  const externalMarker = join(root, 'external-marker.json');
  writeFileSync(externalMarker, JSON.stringify({ version: 1, profile: root }));
  unlinkSync(marker);
  let markerLinked = false;
  try {
    linkSync(externalMarker, marker);
    markerLinked = true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code ?? '')) throw error;
  }
  if (markerLinked) {
    assert.equal(isHostProfileAdopted(root), true);
    assert.throws(() => enterLegacyWriter(root), { code: 'HANDOVER_UNVERIFIED' });
    await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
    unlinkSync(marker);
  }
  let markerSymlinked = false;
  try {
    symlinkSync(externalMarker, marker, 'file');
    markerSymlinked = true;
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
  }
  if (markerSymlinked) {
    assert.equal(isHostProfileAdopted(root), true);
    assert.throws(() => enterLegacyWriter(root), { code: 'HANDOVER_UNVERIFIED' });
    await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
  }
});

test('a legacy zero-byte ledger without adoption marker or v2 manifest stays unadopted and enterable', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-legacy0b-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const ledger = join(root, WRITER_ADMISSION_LEDGER_FILE);
  const noopGate: HandoverGate = {
    verifyRetirement: async () => {},
    fenceDatabases: async () => {},
  };
  writeFileSync(ledger, '');
  assert.equal(lstatSync(ledger, { bigint: true }).size, 0n);
  assert.equal(isHostProfileAdopted(root), false);
  assert.deepEqual(readdirSync(root), [WRITER_ADMISSION_LEDGER_FILE]);
  const legacy = enterLegacyWriter(root);
  try {
    assert.equal(isHostProfileAdopted(root), false);
    assert.equal(lstatSync(ledger, { bigint: true }).size, 0n);
  } finally {
    legacy.release();
  }
  const passiveHost = await acquireHostAdmission(root, noopGate, false);
  try {
    assert.equal(passiveHost.admission, null);
    assert.equal(isHostProfileAdopted(root), false);
    assert.equal(lstatSync(ledger, { bigint: true }).size, 0n);
  } finally {
    passiveHost.release();
  }
  const adoptedHost = await acquireHostAdmission(root, noopGate, true);
  try {
    adoptedHost.admission!.assertCurrent();
    assert.equal(isHostProfileAdopted(root), true);
    assert.deepEqual(JSON.parse(readFileSync(join(root, WRITER_ADMISSION_MARKER_FILE), 'utf8')), { version: 1, profile: root });
  } finally {
    adoptedHost.release();
  }
});

test('interrupted ledger creation and leftover adoption marker temp files recover cleanly on retry', async t => {
  const noopGate: HandoverGate = {
    verifyRetirement: async () => {},
    fenceDatabases: async () => {},
  };
  const freshRoot = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-recover-fresh-')));
  t.after(() => rmSync(freshRoot, { recursive: true, force: true }));
  writeFileSync(join(freshRoot, WRITER_ADMISSION_LEDGER_FILE), '');
  writeFileSync(join(freshRoot, `.${WRITER_ADMISSION_MARKER_FILE}.99999-0123456789abcdef.tmp`), '{"partial":');
  assert.equal(isHostProfileAdopted(freshRoot), false);
  const legacy = enterLegacyWriter(freshRoot);
  legacy.release();
  const passive = await acquireHostAdmission(freshRoot, noopGate, false);
  assert.equal(passive.admission, null);
  passive.release();
  const promoted = await acquireHostAdmission(freshRoot, noopGate, true);
  try {
    promoted.admission!.assertCurrent();
    assert.equal(isHostProfileAdopted(freshRoot), true);
  } finally {
    promoted.release();
  }

  const pendingRoot = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-recover-pending-')));
  t.after(() => rmSync(pendingRoot, { recursive: true, force: true }));
  const ledger = join(pendingRoot, WRITER_ADMISSION_LEDGER_FILE);
  const pendingDb = new DatabaseSync(ledger);
  pendingDb.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL');
  pendingDb.exec('CREATE TABLE handover(minimum INTEGER NOT NULL, state TEXT NOT NULL, profile TEXT NOT NULL)');
  pendingDb.prepare("INSERT INTO handover VALUES(1, 'pending', ?)").run(pendingRoot);
  pendingDb.close();
  writeFileSync(join(pendingRoot, `.${WRITER_ADMISSION_MARKER_FILE}.88888-fedcba9876543210.tmp`), '{"partial":');
  assert.equal(isHostProfileAdopted(pendingRoot), true);
  assert.throws(() => enterLegacyWriter(pendingRoot), { code: 'HOST_PROFILE_ADOPTED' });
  const recovered = await acquireHostAdmission(pendingRoot, noopGate, true);
  try {
    recovered.admission!.assertCurrent();
    assert.deepEqual(JSON.parse(readFileSync(join(pendingRoot, WRITER_ADMISSION_MARKER_FILE), 'utf8')), {
      version: 1,
      profile: pendingRoot,
    });
  } finally {
    recovered.release();
  }
});

test('fresh profiles and failed reboot witnesses stay unadopted without creating a ledger', async t => {
  const { proof, profile } = fixture(t);
  const ledger = join(profile, 'writer-admission.sqlite');
  assert.equal(isHostProfileAdopted(profile), false);
  assert.equal(lstatSync(ledger, { bigint: true, throwIfNoEntry: false }), undefined);
  const witness = join(profile, 'handover-reboot.sqlite');
  const witnessDb = new DatabaseSync(witness);
  witnessDb.exec('CREATE TABLE reboot(id INTEGER PRIMARY KEY)');
  witnessDb.close();
  assert.equal(isHostProfileAdopted(profile), false);
  assert.equal(lstatSync(ledger, { bigint: true, throwIfNoEntry: false }), undefined);
  await assert.rejects(admitHostProfile(profile, {
    ...proof, verifyRetirement: async () => { throw new AdmissionError('WRITER_RESTART_REQUIRED'); },
  }), { code: 'WRITER_RESTART_REQUIRED' });
  assert.equal(isHostProfileAdopted(profile), false);
  const legacy = enterLegacyWriter(profile);
  try {
    assert.equal(isHostProfileAdopted(profile), false);
  } finally {
    legacy.release();
  }
});

test('a symlinked, hardlinked, or copied WAL ledger fails closed without creating sidecar files', t => {
  const profile = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-wal-profile-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-wal-outside-')));
  t.after(() => {
    rmSync(profile, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const externalWal = join(outside, 'external-wal.sqlite');
  const walDb = new DatabaseSync(externalWal);
  walDb.exec('PRAGMA journal_mode=WAL; CREATE TABLE scratch(x INTEGER); DROP TABLE scratch;');
  walDb.close();
  for (const suffix of ['-wal', '-shm']) {
    rmSync(externalWal + suffix, { force: true });
  }
  assert.deepEqual(readdirSync(outside), ['external-wal.sqlite']);
  const ledger = join(profile, 'writer-admission.sqlite');
  let symlinkCreated = false;
  try {
    symlinkSync(externalWal, ledger, 'file');
    symlinkCreated = true;
  } catch (error) {
    if (process.platform !== 'win32' || (error as NodeJS.ErrnoException).code !== 'EPERM') throw error;
  }
  if (symlinkCreated) {
    assert.equal(isHostProfileAdopted(profile), true);
    assert.deepEqual(readdirSync(outside), ['external-wal.sqlite']);
    assert.throws(() => enterLegacyWriter(profile), { code: 'HANDOVER_UNVERIFIED' });
    assert.deepEqual(readdirSync(outside), ['external-wal.sqlite']);
    unlinkSync(ledger);
  }
  let hardlinkCreated = false;
  try {
    linkSync(externalWal, ledger);
    hardlinkCreated = true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(code ?? '')) throw error;
  }
  if (hardlinkCreated) {
    assert.equal(isHostProfileAdopted(profile), true);
    assert.deepEqual(readdirSync(outside), ['external-wal.sqlite']);
    assert.deepEqual(readdirSync(profile), ['writer-admission.sqlite']);
    assert.throws(() => enterLegacyWriter(profile), { code: 'HANDOVER_UNVERIFIED' });
    assert.deepEqual(readdirSync(outside), ['external-wal.sqlite']);
    assert.deepEqual(readdirSync(profile), ['writer-admission.sqlite']);
    unlinkSync(ledger);
  }
  copyFileSync(externalWal, ledger);
  assert.equal(isHostProfileAdopted(profile), true);
  assert.deepEqual(readdirSync(profile), ['writer-admission.sqlite']);
  assert.throws(() => enterLegacyWriter(profile), { code: 'HANDOVER_UNVERIFIED' });
  assert.deepEqual(readdirSync(profile), ['writer-admission.sqlite']);
});

test('an unreadable profile directory fails closed in adoption and legacy entry checks', {
  skip: process.platform === 'win32' || process.getuid?.() === 0,
}, t => {
  const locked = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-eacces-')));
  t.after(() => {
    try { chmodSync(locked, 0o700); } catch {}
    rmSync(locked, { recursive: true, force: true });
  });
  chmodSync(locked, 0o000);
  assert.equal(isHostProfileAdopted(locked), true);
  assert.throws(() => enterLegacyWriter(locked), { code: 'HANDOVER_UNVERIFIED' });
});

test('same-process CJS re-entry during an ESM Host lease preserves the kernel exclusive lock', { timeout: 15_000 }, async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-esm-cjs-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const noopGate: HandoverGate = {
    verifyRetirement: async () => {},
    fenceDatabases: async () => {},
  };
  const cjsGate = createRequire(import.meta.url)('./handover-gate.ts') as {
    isHostProfileAdopted: typeof isHostProfileAdopted;
    enterLegacyWriter: typeof enterLegacyWriter;
    acquireHostAdmission: typeof acquireHostAdmission;
  };
  assert.notEqual(cjsGate.enterLegacyWriter, enterLegacyWriter);
  const probeChild = async () => {
    const script = `
      import { acquireHostAdmission, enterLegacyWriter } from '${new URL('./handover-gate.ts', import.meta.url).href}';
      const [profile] = process.argv.slice(1);
      const result = { legacy: 'ok', host: 'ok' };
      try {
        enterLegacyWriter(profile).release();
      } catch (error) {
        result.legacy = error?.code ?? String(error);
      }
      try {
        const occ = await acquireHostAdmission(profile, {
          verifyRetirement: async () => {},
          fenceDatabases: async () => {},
        }, true);
        occ.release();
      } catch (error) {
        result.host = error?.code ?? String(error);
      }
      process.send(result);
    `;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, root], {
      env: helperEnv(root), stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });
    const exited = once(child, 'exit');
    try {
      const [message] = await Promise.race([once(child, 'message'), exited]);
      await exited;
      return message as { legacy: string; host: string };
    } finally {
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
  };
  const host = await acquireHostAdmission(root, noopGate, true);
  try {
    assert.equal(cjsGate.isHostProfileAdopted(root), true);
    assert.throws(() => cjsGate.enterLegacyWriter(root), { code: 'WRITER_STILL_RUNNING' });
    await assert.rejects(cjsGate.acquireHostAdmission(root, noopGate, true), { code: 'WRITER_STILL_RUNNING' });
    await assert.rejects(cjsGate.acquireHostAdmission(root, noopGate, false), { code: 'WRITER_STILL_RUNNING' });
    assert.deepEqual(await probeChild(), {
      legacy: 'WRITER_STILL_RUNNING',
      host: 'WRITER_STILL_RUNNING',
    });
  } finally {
    host.release();
  }
  assert.deepEqual(await probeChild(), {
    legacy: 'HOST_PROFILE_ADOPTED',
    host: 'ok',
  });
});

test('in-place WAL overwrite while holding a zero-byte shared lease fails closed with zero sidecars', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-inplace-wal-')));
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'writer-admission-inplace-src-')));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });
  const noopGate: HandoverGate = {
    verifyRetirement: async () => {},
    fenceDatabases: async () => {},
  };
  const walSource = join(outside, 'empty-wal.sqlite');
  const walDb = new DatabaseSync(walSource);
  walDb.exec('PRAGMA journal_mode=WAL; CREATE TABLE scratch(x INTEGER); DROP TABLE scratch;');
  walDb.close();
  const walBytes = readFileSync(walSource);
  const ledger = join(root, WRITER_ADMISSION_LEDGER_FILE);
  const legacy = enterLegacyWriter(root);
  try {
    const before = lstatSync(ledger, { bigint: true });
    assert.equal(before.size, 0n);
    writeFileSync(ledger, walBytes);
    const after = lstatSync(ledger, { bigint: true });
    assert.equal(after.ino, before.ino);
    assert.ok(after.size > 0n);
    assert.equal(isHostProfileAdopted(root), true);
    assert.deepEqual(readdirSync(root), [WRITER_ADMISSION_LEDGER_FILE]);
    assert.throws(() => enterLegacyWriter(root), { code: 'HANDOVER_UNVERIFIED' });
    await assert.rejects(acquireHostAdmission(root, noopGate, false), { code: 'HANDOVER_UNVERIFIED' });
    await assert.rejects(acquireHostAdmission(root, noopGate, true), { code: 'HANDOVER_UNVERIFIED' });
    assert.deepEqual(readdirSync(root), [WRITER_ADMISSION_LEDGER_FILE]);
  } finally {
    legacy.release();
  }
});
