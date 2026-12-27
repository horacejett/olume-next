// OLUME 适配自 Cindy v0.1.192 main.ts 的服务租约、启动恢复、ensureRuntime 与 disposeOwnerRuntime。
// 此入口只处理父进程用 wx 新建的两份测试库，不接受资料路径、登录身份或 SQL。
import fs from 'node:fs';
import path from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3';
import { createIpcError } from '../../desktop/src/shared/ipc-errors.js';
import { ownerDatabasePath } from '../../desktop/src/main/localDb/modelDefaultsProfile.js';
import { beginResidentRetirement, rebootFile } from './agent/resident-retirement.js';
import { createResidentTasks, operationId } from './agent/resident-tasks.js';
import { admitHostProfile } from './agent/handover-admission.js';
import { createOwnerBoundaryStop } from './agent/owner-boundary.js';
import { captureHostTaskWriteAdmission, isHostIpcOwnerStamp } from './agent/task-write-admission.js';
import { createDatabasePreview, identity } from './agent/wave4/databaseScanGrants.js';
import {
  createHostLocalMode, hasLocalModeTransition, initializeFixtureMode, LOCAL_PROFILE_DATA_OWNER_ID,
  readHostStartupMode, type Snapshot,
} from './auth/local-mode.js';
import { finishHostShutdown } from './finish-host-shutdown.js';
import type { HostStopOwner } from './agent/hostStopCore.ts';
import { finishHostStop } from './assembly/host-stop.ts';
import { AdmissionError, type AdmissionLease, WRITER_ADMISSION_LEDGER_FILE, WRITER_ADMISSION_MARKER_FILE } from './handover-gate.js';
import { assertHeld, isolatedHome } from './isolated-storage.js';
import { acquireHostRuntimeLease, acquireHostServiceLease, isHostLeaseDatabaseName, type HostRuntimeLeaseResult } from './runtime-lock.js';
import { fixtureOwner, lifecycleFiles, lifecycleProfile, lifecycleScope, observerPath } from './test-support/lifecycle-files.js';
import { seedStorageFixture, verifyStorageFixture } from './test-support/storage-profile.js';

function requireLease(result: HostRuntimeLeaseResult) {
  if (!result.held) throw new AdmissionError(result.reason === 'held-by-other-process'
    ? 'WRITER_STILL_RUNNING' : 'HANDOVER_UNVERIFIED');
  return result;
}

function unverified(): never {
  throw new AdmissionError('HANDOVER_UNVERIFIED');
}

// 用 stat 固定修订，不能另开同一个 SQLite 锁文件后关闭句柄，会撤销本进程的 POSIX 锁。
function revision(file: string) {
  const stat = fs.lstatSync(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || !stat.ino) unverified();
  return [stat.dev, stat.ino, stat.birthtimeNs, stat.ctimeNs, stat.mtimeNs, stat.size].join('/');
}

// 两个连接同时从读锁升级到 BEGIN EXCLUSIVE 时都可能遇到 SQLITE_BUSY。
// 保留底层非阻塞语义，仅在启动阶段短暂错开重试，每次重新核验目录和文件。
export async function acquireLifecycleService(profile: string, checkFiles: () => void) {
  for (const windowMs of [4, 8, 16]) {
    checkFiles();
    const attempt = acquireHostServiceLease(profile);
    if (attempt.held || attempt.reason !== 'held-by-other-process') return requireLease(attempt);
    await delay(randomInt(1, windowMs + 1));
  }
  checkFiles();
  return requireLease(acquireHostServiceLease(profile));
}

interface LaunchGate {
  restoreSettings(): void;
  autoResume(): boolean;
  authorize(): Promise<void>;
  connected(): boolean;
}

export async function startLifecycle(gate?: LaunchGate) {
  const home = isolatedHome();
  // 独立启动器必须在交接锁与业务库打开前完成私有通道握手。
  await gate?.authorize();
  if (process.platform === 'win32') unverified();
  const profile = lifecycleProfile(home);
  const files = lifecycleFiles(profile);
  const expected = process.env.OLUME_TEST_SCOPE;
  const ledger = path.join(profile, WRITER_ADMISSION_LEDGER_FILE);
  const marker = path.join(profile, WRITER_ADMISSION_MARKER_FILE);
  const manifests = files.map(file => file + '.migration-runtime.json');
  const resident = process.env.OLUME_RESIDENT === '1';
  const observerFile = observerPath(profile);
  const witnessFile = path.join(profile, rebootFile);
  const metadata = [ledger, marker, ...manifests];
  if (resident) metadata.push(observerFile, witnessFile);
  const allowed = new Set([...metadata, witnessFile, witnessFile + '-journal', ledger + '-journal', ...files, ...files.map(file => file + '-journal'),
    path.join(profile, 'app-session.json'), path.join(profile, '.host-local-mode-transition.json')]);
  // 进程被杀可能遗留交接或迁移时的临时文件。仅允许上游原子替换使用的文件名。
  function expectedFile(file: string, name: string) {
    if (allowed.has(file) || isHostLeaseDatabaseName(name.replace(/-journal$/, ''))) return true;
    if (!name.endsWith('.tmp')) return false;
    return name.startsWith('.' + WRITER_ADMISSION_MARKER_FILE + '.') ||
      name.startsWith('app-session.json.') || name.startsWith('.host-local-mode-transition.json.') ||
      manifests.some(manifest => file.startsWith(manifest + '.'));
  }
  let committed: string | undefined;
  const receipt = () => metadata.map(revision).join('|');
  function checkFiles() {
    if (lifecycleScope(home) !== expected || (committed && receipt() !== committed)) unverified();
    for (const entry of fs.readdirSync(profile, { withFileTypes: true })) {
      const file = path.join(profile, entry.name);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isFile() || stat.nlink !== 1 || !expectedFile(file, entry.name)) unverified();
    }
  }
  const service = await acquireLifecycleService(profile, checkFiles);
  let admission: AdmissionLease | undefined;
  let revoked = false;
  function check() {
    try {
      if (revoked || (gate && !gate.connected())) unverified();
      assertHeld(service);
      checkFiles();
    } catch {
      revoked = true;
      unverified();
    }
  }
  function release() {
    try { admission?.release(); } finally { service.release(); }
  }
  try {
    check();
    let retirement: Awaited<ReturnType<typeof beginResidentRetirement>> | undefined;
    const occupancy = await admitHostProfile(profile, {
      writerVersion: resident ? 2 : 1,
      assertCurrent: check,
      sealRetirement() { retirement?.proof.sealRetirement(); },
      async verifyRetirement() {
        check();
        // 首次认领只接受父端预先独占创建的空库。已有数据必须能追溯到 pending 或 host 账本。
        if (fs.statSync(ledger).size === 0 && (files.some(file => fs.statSync(file).size !== 0) ||
            fs.existsSync(path.join(profile, 'app-session.json')) || hasLocalModeTransition(profile))) unverified();
        // 先核对账本版本及资料来源，再创建重启证据。复核通过之前保持排他观察锁。
        if (resident) {
          retirement ??= await beginResidentRetirement(profile, check, gate?.connected);
          await retirement.proof.verifyRetirement(profile);
        }
      },
      verifyDatabase(db, preparing) {
        check();
        if (!files.includes(db.name)) unverified();
        if (preparing && fs.statSync(db.name).size === 0) seedStorageFixture(db);
        identity(db.name + '.migration-runtime.json');
        verifyStorageFixture(db);
      },
      completeProfile() { initializeFixtureMode(profile, { profile, assertCurrent: check }); },
    }).then(occupancy => {
      if (!occupancy.admission) { occupancy.release(); unverified(); }
      admission = occupancy.admission;
      return admission;
    }).finally(() => retirement?.close());
    committed = receipt();
    // 获得独占租约后先校验交接记录。损坏的记录不得触发后台任务恢复。
    gate?.restoreSettings();
    const observer = resident ? { file: observerFile, identity: identity(observerFile), autoResume: gate?.autoResume ?? (() => true) } : undefined;
    // 服务端需要客户端声明启动恢复能力，父子 IPC 验收入口沿用既有行为。
    return await openOwnerRuntime(occupancy, release, observer, !gate);
  } catch (error) {
    release();
    throw error;
  }
}

function openWriter(lease: AdmissionLease, owner: string) {
  lease.assertCurrent();
  if (owner !== fixtureOwner && owner !== LOCAL_PROFILE_DATA_OWNER_ID) unverified();
  const runtime = requireLease(acquireHostRuntimeLease(lease.profile, owner));
  const file = ownerDatabasePath(lease.profile, owner);
  let connection: Database.Database | undefined;
  function close() {
    try { connection?.close(); } finally { runtime.release(); }
  }
  try {
    assertHeld(runtime);
    lease.assertCurrent();
    const db = new Database(file, { fileMustExist: true, timeout: 0 });
    connection = db;
    db.pragma('trusted_schema = OFF');
    const schema = verifyStorageFixture(db);
    let retired = false;
    function current() {
      try {
        if (retired || !db.open) unverified();
        lease.assertCurrent();
        assertHeld(runtime);
      } catch {
        retired = true;
        unverified();
      }
    }
    current();
    const preview = createDatabasePreview({ profile: lease.profile, file, assertOwnerCurrent: current });
    // 只向合成库记录固定格式的任务。同一操作重试不重复插入。
    const insert = db.prepare(`INSERT INTO sessions(id, title, status, created_at, updated_at)
      VALUES (?, '隔离写入', 'active', 0, 0) ON CONFLICT(id) DO NOTHING`);
    const record = db.transaction((id: string, guard: () => void) => {
      guard();
      insert.run('probe-write-' + id);
      guard();
    });
    return { owner, db, schema, current, preview, close, record: record.immediate };
  } catch (error) {
    close();
    throw error;
  }
}

async function openOwnerRuntime(lease: AdmissionLease, release: () => void, observer?: { file: string; identity: string; autoResume(): boolean }, declared = true) {
  let tasks: ReturnType<typeof createResidentTasks> | undefined;
  const instance = randomUUID();
  let active: Snapshot = { mode: 'signed-out', owner: null, generation: 0, dbEpoch: 0 };
  let writer: ReturnType<typeof openWriter> | undefined;
  const session = path.join(lease.profile, 'app-session.json');
  let sessionVersion: string | undefined;
  let switching = false;
  let closing = false;
  const boundary = createOwnerBoundaryStop({ beginStop() {
    writer?.preview.close();
    return () => {};
  } });
  function currentWriter() {
    if (!writer) unverified();
    return writer;
  }
  function dispose() {
    const previous = writer;
    writer = undefined;
    previous?.close();
  }
  function publish(target: Pick<Snapshot, 'owner' | 'mode'>) {
    if (!writer || writer.owner !== target.owner) unverified();
    writer.current();
    active = { mode: target.mode, owner: target.owner, generation: active.generation + 1, dbEpoch: active.dbEpoch + 1 };
    sessionVersion = revision(session);
  }
  function stamp() {
    return { instance, dataOwnerId: active.owner, ownerGeneration: active.generation };
  }
  const authority = {
    readOwnerStamp: stamp,
    isOwnerBoundaryPending: () => closing || switching,
    profileHoldGeneration: () => active.dbEpoch,
    assertWritable() {
      if (!writer || active.owner !== writer.owner || writer.preview.corrupt) unverified();
      try {
        writer.current();
        if (sessionVersion !== revision(session) || readHostStartupMode(lease.profile, lease) !== active.mode) unverified();
      } catch {
        sessionVersion = undefined;
        unverified();
      }
    },
  };
  function startTasks() {
    if (!observer) return;
    const current = currentWriter();
    const generation = active.generation;
    tasks = createResidentTasks({
      db: current.db, observer, autoResume: observer.autoResume, scope: current.owner, generation,
      check() {
        if (switching || closing || current !== writer || generation !== active.generation) unverified();
        authority.assertWritable();
      },
    }, declared);
  }
  function declareStartupResume() {
    authority.assertWritable();
    if (!tasks || switching || closing) unverified();
    if (declared) return;
    declared = true;
    tasks.declareStartupResume();
  }
  async function drain() {
    const previous = tasks;
    tasks = undefined;
    await Promise.all([previous?.drain(), writer?.preview.drain()]);
  }
  const mode = createHostLocalMode({
    profile: lease.profile, admission: () => lease, boundary, alternateOwner: fixtureOwner,
    snapshot: () => active, state: stamp, publish,
    async beginHostOwnerHandoff() {
      switching = true;
      return () => { switching = false; };
    },
    async drain(check) { await drain(); check(); },
    async closeRuntime(check) { check(); dispose(); },
    async prepare(target, _physical, check) {
      check();
      if (writer || !target.owner) unverified();
      writer = openWriter(lease, target.owner);
    },
    verifyCloudOwner(owner) { if (owner !== fixtureOwner) unverified(); },
    async retireCloudSession(owner, check) { check(); if (owner !== fixtureOwner) unverified(); },
    confirmNewLocalProfile: () => false,
  });

  try {
    if (hasLocalModeTransition(lease.profile)) await mode.recover();
    else {
      const persisted = readHostStartupMode(lease.profile, lease);
      if (persisted !== 'local' && persisted !== 'cloud') unverified();
      const owner = persisted === 'local' ? LOCAL_PROFILE_DATA_OWNER_ID : fixtureOwner;
      writer = openWriter(lease, owner);
      publish({ mode: persisted, owner });
    }
    authority.assertWritable();
    startTasks();
  } catch (error) {
    dispose();
    throw error;
  }

  function guardFor(requested: unknown) {
    if (!isHostIpcOwnerStamp(requested) || !('instance' in requested) || requested.instance !== instance ||
        Object.keys(requested).length !== 3) throw createIpcError('OWNER_CHANGED', '写入请求已过期');
    const check = captureHostTaskWriteAdmission(authority, { owner: requested });
    check();
    return check;
  }
  async function handle(message: Record<string, unknown>) {
    const keys = Object.keys(message).length;
    if (observer && message.type === 'health' && keys === 1) {
      authority.assertWritable();
      return { type: 'health', instanceId: instance, pid: process.pid, clientProtocol: 1, running: true };
    }
    if (tasks && typeof message.type === 'string' && (['list', 'startup-summary', 'interrupted-pending', 'interrupted-candidates'].includes(message.type) && keys === 2 ||
        ['start', 'collect', 'cancel'].includes(message.type) && keys === 3 && typeof message.id === 'string')) {
      const check = guardFor(message.stamp);
      const result = await tasks.handle(message.type, typeof message.id === 'string' ? message.id : undefined);
      check();
      return result;
    }
    if (message.type === 'record' && keys === 3 && typeof message.id === 'string' && operationId.test(message.id)) {
      const guard = guardFor(message.stamp);
      currentWriter().record(message.id, guard);
      return { type: 'recorded' };
    }
    if (message.type === 'switch' && keys === 2) {
      guardFor(message.stamp);
      const check = () => { if (closing) unverified(); lease.assertCurrent(); };
      const next = active.mode === 'local' ? await mode.exitLocal(check) : await mode.enterLocal(check);
      check();
      startTasks();
      return { type: 'switched', stamp: next };
    }
    throw createIpcError('INVALID_PARAMS', '隔离测试不支持该操作');
  }
  async function scan(input: unknown) {
    const check = guardFor(stamp());
    const result = await currentWriter().preview.scan(input);
    check();
    return result;
  }
  async function stop(server: Parameters<typeof finishHostShutdown>[1] = {
    stopAccepting: async handoff => { await handoff; return { drained: true }; }, closeAllConnections() {},
  }, managed?: { owner: HostStopOwner; ownershipLost(): boolean; withdraw(): void }) {
    closing = true;
    const shutdown = () => finishHostShutdown(boundary, server, {
      handoff: drain,
      async prepare() {}, async dispose() { dispose(); },
      async stopProxy() {}, closeResources() {}, releaseService: managed ? () => {} : release,
    });
    if (!managed) return shutdown();
    // v0.1.206 main.ts。隔离目录没有桌面接管的正常关机标记，失败时也要撤销本代端点，
    // 但不得记录成功。服务租约一直持有到完成撤销，防止旧进程清理下一代的登记。
    let attempted = false;
    const withdraw = () => {
      if (attempted) return;
      attempted = true;
      managed.withdraw();
    };
    await finishHostStop(managed.owner, {
      shutdown,
      ownershipLost: managed.ownershipLost,
      async finishClean() { withdraw(); },
      async closeAfter() { try { withdraw(); } finally { release(); } },
    }, { error: message => console.error(message), fail: () => { process.exitCode = 1; } });
  }
  function bindTaskOwner() {
    const current = currentWriter();
    const guard = guardFor(stamp());
    return {
      db: current.db,
      check() {
        if (!observer || switching || closing || current !== writer) unverified();
        current.current();
        guard();
      },
    };
  }
  return { bindTaskOwner, guardFor, declareStartupResume, resident: !!observer, schema: currentWriter().schema, stamp: stamp(), scan, handle, stop };
}
