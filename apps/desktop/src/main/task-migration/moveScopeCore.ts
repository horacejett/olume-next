// OLUME 修改自 makecindy/cindy v0.1.198（Apache-2.0），保留同账号任务复制所需的接口。
import type { MigrationRecord } from './journal';

type ScopeJournal = {
  assertCurrent(): void;
  save(record: MigrationRecord, beforeWrite?: () => void): void;
};

type MoveScopePorts<Journal extends ScopeJournal, Database, Executor> = {
  journal: Journal;
  db: Database;
  currentDb(): Database | null;
  executor: Executor;
  currentExecutor(): Executor;
  caller: { controllerDeviceId: string; sharedTask?: unknown } | null;
  isSharedTaskPeer(deviceId: string): boolean;
  checkRequest?: () => void;
  checkOperation?: () => void;
} & (
  | { readSettings(): { remoteControlEnabled: boolean; revokedControllers: readonly string[] } }
  | { assertController(id: string): void }
);

export function createMoveScope<Journal extends ScopeJournal, Database, Executor>(
  ports: MoveScopePorts<Journal, Database, Executor>,
) {
  const { journal, db, executor, caller, checkRequest, checkOperation } = ports;
  const assertLease = () => {
    checkOperation?.();
    if (executor !== ports.currentExecutor()) throw new Error('MIGRATION_OWNER_CHANGED');
    journal.assertCurrent();
    if (db !== ports.currentDb()) throw new Error('MIGRATION_OWNER_CHANGED');
    if (caller) {
      if (caller.sharedTask || ports.isSharedTaskPeer(caller.controllerDeviceId))
        throw new Error('MIGRATION_ACCESS_REVOKED');
      if ('assertController' in ports) return ports.assertController(caller.controllerDeviceId);
      const settings = ports.readSettings();
      if (
        !settings.remoteControlEnabled ||
        settings.revokedControllers.includes(caller.controllerDeviceId)
      )
        throw new Error('MIGRATION_ACCESS_REVOKED');
    }
  };
  const assertCurrent = () => {
    checkRequest?.();
    assertLease();
  };
  const guarded = (check: () => void) => ({
    ...journal,
    db,
    assertCurrent: check,
    save(record: MigrationRecord) {
      check();
      if ('assertController' in ports) journal.save(record, check);
      else journal.save(record);
    },
  });
  assertCurrent();
  return { ...guarded(assertCurrent), forBackground: () => guarded(assertLease) };
}
