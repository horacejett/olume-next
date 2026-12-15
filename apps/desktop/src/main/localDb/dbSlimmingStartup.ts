import type Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

import type { DbSlimmingResultRecord } from './maintenanceStore';
import type {
  RunDbSlimmingMaintenanceOptions,
  RunDbSlimmingMaintenanceOutcome,
} from './dbSlimmingMaintenance';
import {
  canCancelDbSlimmingMaintenance,
  discardCancelledDbSlimmingMaintenance,
  hasRestoredScheduledDatabase,
  needsDbSlimmingRecovery,
  runDbSlimmingMaintenance,
} from './dbSlimmingMaintenance';
import {
  DbSlimmingCancelledError,
  DbSlimmingWorkerPreReplacementError,
  DbSlimmingWorkerStartupError,
  runDbSlimmingMaintenanceInWorker,
} from './dbSlimmingWorkerClient';
import { beginDbSlimmingStartupProgress } from './dbSlimmingStartupState';
import {
  clearDbSlimmingRequest,
  InvalidDbSlimmingRequestMarkerError,
  readDbSlimmingRequest,
  writeDbSlimmingResult,
} from './maintenanceStore';

interface DbSlimmingStartupLog {
  info(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
}

export interface RunPendingDbSlimmingAtStartupOptions {
  userDataDir: string;
  dbFilePath: string;
  drizzleDir: string;
  ownerId: string;
  leaseKind: 'reader' | 'writer';
  loadVectorExtension: (db: Database.Database) => boolean;
  log: DbSlimmingStartupLog;
  now?: () => number;
  readRequest?: typeof readDbSlimmingRequest;
  runMaintenance?: (
    options: RunDbSlimmingMaintenanceOptions,
  ) => Promise<RunDbSlimmingMaintenanceOutcome>;
}

export type PendingDbSlimmingStartupOutcome =
  | { handled: false; originalDatabaseReady: true }
  | {
      handled: true;
      result: DbSlimmingResultRecord;
      originalDatabaseReady: boolean;
    };

// 已取得 schema 租约，尚未打开业务库。只允许写租约处理未决的文件交换。
export async function runPendingDbSlimmingAtStartup(
  options: RunPendingDbSlimmingAtStartupOptions,
): Promise<PendingDbSlimmingStartupOutcome> {
  let request: ReturnType<typeof readDbSlimmingRequest> = null;
  try {
    request = (options.readRequest ?? readDbSlimmingRequest)(options.userDataDir);
  } catch (error) {
    if (!(error instanceof InvalidDbSlimmingRequestMarkerError)) {
      options.log.error('database slimming request marker could not be read', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw error;
    }
    // 换库途中原库可能已被移走。丢掉标记后继续启动会在原路径新建空库。
    if (!fs.existsSync(options.dbFilePath)) {
      const name = path.basename(options.dbFilePath);
      const files = fs.readdirSync(path.dirname(options.dbFilePath));
      if (files.some((entry) => entry.startsWith(`${name}.slimming-`) ||
        entry === `${name}-wal` || entry === `${name}-journal`)) {
        options.log.error('invalid database slimming request with unresolved recovery files');
        throw error;
      }
    }
    options.log.error('invalid database slimming request marker was discarded', {
      error: error instanceof Error ? error.message : String(error),
    });
    clearDbSlimmingRequest(options.userDataDir);
    return { handled: false, originalDatabaseReady: true };
  }

  if (!request || request.ownerId !== options.ownerId) {
    return { handled: false, originalDatabaseReady: true };
  }

  if (options.leaseKind !== 'writer') {
    if (needsDbSlimmingRecovery(options.dbFilePath, request)) {
      options.log.error('database slimming recovery requires the writer lease', {
        requestId: request.id,
        phase: request.phase,
      });
      throw new Error('database slimming recovery requires the writer lease');
    }
    const result: DbSlimmingResultRecord = {
      id: request.id,
      ownerId: request.ownerId,
      status: 'failed',
      finishedAt: (options.now ?? Date.now)(),
      archiveAgeMonths: request.archiveAgeMonths,
      reason: 'database-in-use',
      originalDatabaseRestored: hasRestoredScheduledDatabase(options.dbFilePath, request),
    };
    let resultPersisted = false;
    try {
      writeDbSlimmingResult(options.userDataDir, result);
      resultPersisted = true;
    } catch (error) {
      options.log.warn('database slimming in-use result could not be persisted', {
        requestId: request.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
    if (resultPersisted && !clearDbSlimmingRequest(options.userDataDir)) {
      options.log.error('database slimming in-use request marker could not be cleared', {
        requestId: request.id,
      });
      throw new Error('database slimming request marker could not be cleared');
    }
    options.log.warn('database slimming skipped because this startup does not own the writer lease', {
      requestId: request.id,
    });
    return { handled: true, result, originalDatabaseReady: true };
  }

  const runMaintenance = options.runMaintenance ?? runDbSlimmingMaintenanceInWorker;
  const progressJob = beginDbSlimmingStartupProgress(
    request,
    options.now ?? Date.now,
    canCancelDbSlimmingMaintenance(options.dbFilePath, request),
  );
  let maintenance: RunDbSlimmingMaintenanceOutcome;
  try {
    try {
      maintenance = await runMaintenance({
        userDataDir: options.userDataDir,
        dbFilePath: options.dbFilePath,
        drizzleDir: options.drizzleDir,
        request,
        loadVectorExtension: options.loadVectorExtension,
        log: options.log,
        signal: progressJob.signal,
        onProgress: progressJob.update,
      });
    } catch (error) {
      if (
        !(error instanceof DbSlimmingCancelledError) &&
        !(error instanceof DbSlimmingWorkerStartupError) &&
        !(error instanceof DbSlimmingWorkerPreReplacementError)
      ) {
        throw error;
      }
      const durable = readDbSlimmingRequest(options.userDataDir);
      if (!durable || durable.id !== request.id || durable.ownerId !== request.ownerId) throw error;
      if (durable.phase === 'committed' || durable.phase === 'rollback-completed') {
        const outcome = await runDbSlimmingMaintenance({
          userDataDir: options.userDataDir,
          dbFilePath: options.dbFilePath,
          drizzleDir: options.drizzleDir,
          request: durable,
          loadVectorExtension: options.loadVectorExtension,
          now: options.now,
          log: options.log,
        });
        return { handled: true, ...outcome };
      }
      const recoveryRequired = needsDbSlimmingRecovery(options.dbFilePath, durable);
      if (error instanceof DbSlimmingCancelledError && !recoveryRequired) {
        try {
          discardCancelledDbSlimmingMaintenance(options.userDataDir, options.dbFilePath, durable);
        } catch (cleanupError) {
          options.log.error('database cleanup cancellation could not be committed', {
            requestId: durable.id,
            error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          });
          throw cleanupError;
        }
        options.log.info('database cleanup cancelled before replacement', {
          requestId: durable.id,
        });
        return { handled: false, originalDatabaseReady: true };
      }
      const result: DbSlimmingResultRecord = {
        id: durable.id,
        ownerId: durable.ownerId,
        status: 'failed',
        finishedAt: (options.now ?? Date.now)(),
        archiveAgeMonths: durable.archiveAgeMonths,
        reason: recoveryRequired ? 'recovery-failed' : 'cleanup-failed',
        originalDatabaseRestored: hasRestoredScheduledDatabase(options.dbFilePath, durable),
      };
      // 旧版可能只写入了完成结果。进程异常不能抹去供下次启动判断新旧库的证据。
      if (durable.phase === 'replacement-installed') return { handled: true, result, originalDatabaseReady: false };
      let resultPersisted = false;
      try {
        writeDbSlimmingResult(options.userDataDir, result);
        resultPersisted = true;
      } catch (persistError) {
        options.log.warn('database cleanup process failure could not be persisted', {
          requestId: durable.id,
          error: persistError instanceof Error ? persistError.message : String(persistError),
        });
      }
      if (recoveryRequired) return { handled: true, result, originalDatabaseReady: false };
      if (resultPersisted) {
        if (error instanceof DbSlimmingWorkerPreReplacementError) {
          try {
            discardCancelledDbSlimmingMaintenance(options.userDataDir, options.dbFilePath, durable);
          } catch (cleanupError) {
            options.log.error('failed database cleanup artifacts could not be fully removed', {
              requestId: durable.id,
              error: cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
            });
            throw cleanupError;
          }
        } else if (!clearDbSlimmingRequest(options.userDataDir)) {
          options.log.error('database cleanup process failure request marker could not be cleared', {
            requestId: durable.id,
          });
          throw new Error('database slimming request marker could not be cleared');
        }
      }
      options.log.error('database cleanup process failed before replacement', {
        requestId: durable.id,
        error: error.message,
      });
      return { handled: true, result, originalDatabaseReady: true };
    }
    return { handled: true, ...maintenance };
  } finally {
    progressJob.finish();
  }
}
