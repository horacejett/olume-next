import { app } from 'electron';
import { recycleManagedWorktree } from './managedRecycle';
import type { WorktreeRecycleRecord } from './recycleJournal';
import {
  auditRegisteredWorktrees as audit, WorktreeRecycleMaintenance as Maintenance,
  WORKTREE_RECYCLE_STARTUP_DELAY_MS, type WorktreeMaintenanceOptions,
} from './recycleMaintenanceCore';

export { WORKTREE_RECYCLE_STARTUP_DELAY_MS, type WorktreeMaintenanceOptions } from './recycleMaintenanceCore';

export class WorktreeRecycleMaintenance extends Maintenance {
  constructor(options: WorktreeMaintenanceOptions) {
    super(options, { recycleManagedWorktree });
  }
}

let maintenance: WorktreeRecycleMaintenance | null = null;

export function startWorktreeRecycleMaintenance(options: WorktreeMaintenanceOptions): void {
  maintenance ??= new WorktreeRecycleMaintenance(options);
  maintenance.options = options;
  void maintenance.start(WORKTREE_RECYCLE_STARTUP_DELAY_MS);
}

export function stopWorktreeRecycleMaintenance(): void {
  maintenance?.stop();
  maintenance = null;
}

export const auditRegisteredWorktrees = (isCurrent?: () => boolean) => audit(() => app.getPath('userData'), isCurrent);
export const isWorktreeRecycleRetrySuspended = (record: WorktreeRecycleRecord) => maintenance?.isRetrySuspended(record) ?? false;
