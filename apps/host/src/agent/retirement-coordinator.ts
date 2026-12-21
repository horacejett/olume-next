// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。保留同目录交接与重启证据。只接受调用方提供的临时身份，不读取机器标识，不导入外部数据或 WAL。
import { createHash } from 'node:crypto';
import { lstat, readdir, readlink, realpath } from 'node:fs/promises';
import type { BigIntStats } from 'node:fs';
import { join } from 'node:path';
import { AdmissionError, WRITER_ADMISSION_LEDGER_FILE, WRITER_ADMISSION_MARKER_FILE } from '../handover-gate.js';
import { isHostLeaseDatabaseName, knownHostLeaseFileState } from '../runtime-lock.js';

const CLIENT_REGISTRY_DIRECTORY = 'host-client-singleton';
const CLIENT_REGISTRY_MIGRATION_LOCK = 'olume-local-v1.local-profile-migration.json.mutation-lock.sqlite';
type TransportState = 'closed' | 'unused' | 'active' | 'unknown';
interface RetirementEvidence {
  telegram: TransportState;
  discord: TransportState;
  feishu: TransportState;
}
export interface WriterBoot {
  machine: string;
  boot: string;
}

export interface RetirementBarrier {
  assertCurrent(): void;
  writers(profile: string): Promise<{ complete: boolean; pids: number[] }>;
  observedTreeExited(): Promise<boolean>;
  assertRebootWindowCovered(profile: string, boot: Readonly<WriterBoot>): void | Promise<void>;
  transports(profile: string): Promise<Pick<RetirementEvidence, 'telegram' | 'discord' | 'feishu'>>;
}

interface RebootRecord extends WriterBoot {
  scope: string;
  fingerprint: string;
}

export interface RebootWitnessStore {
  read(): RebootRecord | null;
  remember(record: RebootRecord): void;
  consume(): void;
}

async function directoryIdentity(path: string) {
  const canonical = await realpath(path);
  const stat = await lstat(canonical, { bigint: true });
  if (!stat.isDirectory() || stat.ino === 0n) throw new AdmissionError('HANDOVER_UNVERIFIED');
  return [canonical, stat.dev.toString(), stat.ino.toString(), stat.birthtimeNs.toString()];
}
function localLogDate(date: Date) {
  return [String(date.getFullYear()), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function isReleasedDailyLog(name: string, today: string) {
  const match = /^(?:main-(\d{4}-\d{2}-\d{2})\.log|agent-(\d{4}-\d{2}-\d{2})\.ndjson)$/.exec(name);
  if (!match) return false;
  const day = match[1] ?? match[2];
  return day <= today && localLogDate(new Date(day + 'T12:00:00')) === day;
}

export async function sharedProfileFingerprint(root: string, fencedRegistry?: string) {
  return (await scanSharedProfile(root, fencedRegistry)).fingerprint;
}

function encodeFields(path: string, stat: BigIntStats) {
  const fields = [stat.dev, stat.ino, stat.birthtimeNs, stat.mode];
  if (stat.isFile()) fields.push(stat.size, stat.mtimeNs, stat.ctimeNs);
  return JSON.stringify([path, ...fields.map(String)]);
}

async function scanSharedProfile(root: string, fencedRegistry?: string) {
  const hash = createHash('sha256').update('shared-profile-business-state-v3\0');
  const logs = join(root, 'logs');
  const today = localLogDate(new Date());
  const sidebar = join(root, 'right-sidebar-window-settings.json');
  const versionPending = join(root, 'olume-versions', 'pending.json');
  const clients = join(root, CLIENT_REGISTRY_DIRECTORY);
  const clientLocks = ['', '-wal', '-shm', '-journal'].map(suffix => CLIENT_REGISTRY_MIGRATION_LOCK + suffix);
  async function skipClientRegistration(path: string, name: string, stat: BigIntStats) {
    if (/^Singleton(?:Lock|Cookie|Socket)$/.test(name)) {
      if (!stat.isSymbolicLink()) throw new AdmissionError('HANDOVER_UNVERIFIED');
      return true;
    }
    if (clientLocks.includes(name)) {
      if (!stat.isFile() || stat.nlink !== 1n) throw new AdmissionError('HANDOVER_UNVERIFIED');
      return true;
    }
    if (name !== '.dev-instances') return false;
    if (!stat.isDirectory() || await realpath(path) !== path) throw new AdmissionError('HANDOVER_UNVERIFIED');
    for (const entry of await readdir(path)) {
      const record = await lstat(join(path, entry), { bigint: true }).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return undefined;
        throw error;
      });
      if (record && (!record.isFile() || record.nlink !== 1n)) throw new AdmissionError('HANDOVER_UNVERIFIED');
    }
    return true;
  }
  async function visit(directory: string) {
    const names = new Set((await readdir(directory)).sort());
    for (const name of names) {
      const path = join(directory, name);
      if (path === fencedRegistry && directory === root && name === '.dev-instances') continue;
      if (directory === root && (name === WRITER_ADMISSION_LEDGER_FILE || name === WRITER_ADMISSION_LEDGER_FILE + '-journal' ||
          name === WRITER_ADMISSION_MARKER_FILE || /^\.writer-admission\.adopted\.json\.\d+-[0-9a-f]{16}\.tmp$/.test(name) ||
          name === 'handover-reboot.sqlite' || name === 'handover-reboot.sqlite-journal' ||
          /^Singleton(?:Lock|Cookie|Socket)$/.test(name) ||
          /^olume-.+\.db\.migration-runtime\.json$/.test(name))) continue;
      const stat = await lstat(path, { bigint: true });
      if (directory === clients && await skipClientRegistration(path, name, stat)) continue;
      if (directory === logs && name === 'current.log') {
        if (!stat.isSymbolicLink()) throw new AdmissionError('HANDOVER_UNVERIFIED');
        const target = await readlink(path);
        if (!target.startsWith('main-') || !isReleasedDailyLog(target, today)) throw new AdmissionError('HANDOVER_UNVERIFIED');
        const file = await lstat(join(logs, target), { bigint: true });
        if (!file.isFile() || file.nlink !== 1n) throw new AdmissionError('HANDOVER_UNVERIFIED');
        continue;
      }
      if (directory === logs && (isReleasedDailyLog(name, today) || /^(?:maker|cc-proxy|cc-debug)\.log(?:\.1)?$/.test(name))) {
        if (!stat.isFile() || stat.nlink !== 1n) throw new AdmissionError('HANDOVER_UNVERIFIED');
        continue;
      }
      if (directory === join(root, 'olume-versions') && (name === 'selected.json' || name === 'versions'))
        throw new AdmissionError('HANDOVER_UNVERIFIED');
      if (directory === join(root, 'olume-versions', 'launches') && /^[a-f0-9-]{36}\.json$/i.test(name))
        throw new AdmissionError('HANDOVER_UNVERIFIED');
      if ((path === logs && !stat.isDirectory()) || (!stat.isDirectory() && !stat.isFile())) throw new AdmissionError('HANDOVER_UNVERIFIED');
      if (directory === root && stat.isFile() && stat.nlink === 1n) {
        const databaseName = name.replace(/-(?:journal|wal|shm)$/, '');
        if (isHostLeaseDatabaseName(databaseName) && (name === databaseName || names.has(databaseName))) {
          const databasePath = join(root, databaseName);
          const databaseStat = name === databaseName ? stat : await lstat(databasePath, { bigint: true });
          if (knownHostLeaseFileState(databasePath, databaseStat) === 'held') continue;
        }
      }
      if (path === sidebar || path === versionPending) {
        if (!stat.isFile() || stat.nlink !== 1n) throw new AdmissionError('HANDOVER_UNVERIFIED');
        continue;
      }
      if (directory === root && /^olume-.+\.db-(?:wal|journal)$/.test(name) && stat.isFile() && stat.size === 0n) continue;
      const encoded = encodeFields(path, stat);
      hash.update(encoded);
      if (stat.isDirectory()) {
        if (await realpath(path) !== path) throw new AdmissionError('HANDOVER_UNVERIFIED');
        await visit(path);
      }
    }
  }
  await visit(root);
  return { fingerprint: hash.digest('hex') };
}

export async function prepareRetirementCutover(input: {
  target: string;
  barrier: RetirementBarrier;
  witness: RebootWitnessStore;
  readBoot: () => Promise<WriterBoot>;
  cleanRestart?: (fingerprint: string) => boolean | Promise<boolean>;
}) {
  const { barrier, witness } = input;
  barrier.assertCurrent();
  const root = await realpath(input.target);
  const identity = async () => createHash('sha256').update(JSON.stringify([
    await directoryIdentity(root), null,
  ])).digest('hex');
  const fingerprintProfile = () => sharedProfileFingerprint(root);
  const scope = await identity();
  const boot = await input.readBoot();
  if (!boot.machine || !boot.boot) throw new AdmissionError('HANDOVER_UNVERIFIED');
  barrier.assertCurrent();
  const previous = witness.read();
  if (previous && (previous.scope !== scope || previous.machine !== boot.machine)) throw new AdmissionError('HANDOVER_UNVERIFIED');
  let sealed = false;
  const assertUnsealed = () => {
    barrier.assertCurrent();
    if (sealed) throw new AdmissionError('HANDOVER_UNVERIFIED');
  };
  return {
    target: root, assertCurrent: () => barrier.assertCurrent(),
    async verifyRetirement(profile: string) {
      assertUnsealed();
      if (profile !== root || await identity() !== scope) throw new AdmissionError('HANDOVER_UNVERIFIED');
      const observed = await barrier.observedTreeExited();
      const inventory = await barrier.writers(root);
      const record = witness.read();
      const newBoot = record?.scope === scope && record.machine === boot.machine && record.boot !== boot.boot;
      const fingerprint = await fingerprintProfile();
      const cleanRestart = await input.cleanRestart?.(fingerprint) === true;
      const changed = newBoot && record.fingerprint !== fingerprint;
      if (!inventory.complete || inventory.pids.length || changed || (!observed && !newBoot && !cleanRestart)) {
        barrier.assertCurrent();
        witness.remember({ scope, ...boot, fingerprint });
        if (inventory.pids.length) throw new AdmissionError('WRITER_STILL_RUNNING');
        throw new AdmissionError('WRITER_RESTART_REQUIRED');
      }
      if (newBoot && !observed) await barrier.assertRebootWindowCovered(root, boot);
      const states = await barrier.transports(root);
      if ((newBoot || cleanRestart) && await fingerprintProfile() !== fingerprint)
        throw new AdmissionError('WRITER_RESTART_REQUIRED');
      barrier.assertCurrent();
      if (Object.values(states).some(state => state === 'active')) throw new AdmissionError('WRITER_STILL_RUNNING');
      if (![states.telegram, states.discord, states.feishu].every(state => state === 'closed' || state === 'unused'))
        throw new AdmissionError('HANDOVER_UNVERIFIED');
      return { profile, inventory: 'complete', writerPids: inventory.pids, ...states };
    },
    async rememberShutdown() {
      barrier.assertCurrent();
      if (!sealed || await identity() !== scope) throw new AdmissionError('HANDOVER_UNVERIFIED');
      const fingerprint = await fingerprintProfile();
      barrier.assertCurrent();
      witness.remember({ scope, ...boot, fingerprint });
      return fingerprint;
    },
    sealRetirement() {
      assertUnsealed();
      witness.consume();
      sealed = true;
    },
  };
}
