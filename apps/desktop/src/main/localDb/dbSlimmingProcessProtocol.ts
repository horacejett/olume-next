import type { DbSlimmingMaintenanceProgress } from '../../shared/localDbMaintenance';
import type { RunDbSlimmingMaintenanceOutcome } from './dbSlimmingMaintenance';
import type { DbSlimmingRequestRecord } from './maintenanceStore';
import type { DbSlimmingScanRequest, ScanAggregateRow } from './dbSlimmingScanCore.js';
export type { DbSlimmingScanRequest, ScanAggregateRow } from './dbSlimmingScanCore.js';

export interface DbSlimmingProcessInput {
  userDataDir: string;
  dbFilePath: string;
  drizzleDir: string;
  request: DbSlimmingRequestRecord;
  sqliteVecExtensionPath?: string;
}

export type DbSlimmingProcessCommand =
  | { type: 'scan'; input: DbSlimmingScanRequest }
  | { type: 'start'; input: DbSlimmingProcessInput }
  | { type: 'commit' };

export type DbSlimmingProcessMessage =
  | { type: 'ready' }
  | { type: 'scan-result'; row: ScanAggregateRow }
  | { type: 'progress'; progress: DbSlimmingMaintenanceProgress }
  | { type: 'commit-ready' }
  | {
      type: 'log';
      level: 'info' | 'warn' | 'error';
      message: string;
      meta?: unknown;
    }
  | { type: 'result'; outcome: RunDbSlimmingMaintenanceOutcome }
  | { type: 'error'; error: { message: string; stack?: string; code?: string } };
