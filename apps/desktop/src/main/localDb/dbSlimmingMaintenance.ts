import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type {
  DbSlimmingFailureReason,
  DbSlimmingMaintenanceProgress,
} from '../../shared/localDbMaintenance';
import {
  isSafeTurnChangeSetSessionId,
  turnChangeSetSessionDirectory,
} from '../turn-change-set/storagePaths';
import { createBetterSqliteDatabase, restrictDbFilePermissions } from './betterSqliteFactory';
import {
  adoptDbSlimmingBackup,
  clearDbSlimmingRequest,
  readDbSlimmingResult,
  type DbSlimmingRequestRecord,
  type DbSlimmingResultRecord,
  writeDbSlimmingRequest,
  writeDbSlimmingResult,
} from './maintenanceStore';
import { inspectMigrationRuntimeManifest } from './migrationRunner';
import { CLOSE_SHARED_TASKS_FOR_SESSION_SQL } from './sharedTaskClosureSql';

const TEMP_SPACE_MARGIN_BYTES = 64 * 1024 * 1024;
const SQLITE_SIDECAR_SUFFIXES = ['-wal', '-shm', '-journal'] as const;

export interface DbSlimmingMaintenanceLog {
  info(message: string, meta?: unknown): void;
  warn(message: string, meta?: unknown): void;
  error(message: string, meta?: unknown): void;
}

export interface RunDbSlimmingMaintenanceOptions {
  userDataDir: string;
  dbFilePath: string;
  drizzleDir: string;
  request: DbSlimmingRequestRecord;
  loadVectorExtension?: (db: Database.Database) => boolean;
  now?: () => number;
  log: DbSlimmingMaintenanceLog;
  signal?: AbortSignal;
  onProgress?: (progress: DbSlimmingMaintenanceProgress) => void;
  beforeReplacement?: () => Promise<void>;
}

export interface RunDbSlimmingMaintenanceOutcome {
  result: DbSlimmingResultRecord;
  originalDatabaseReady: boolean;
}

interface MaintenancePaths {
  work: string;
  rollback: string;
  backupFinal: string | null;
  backupPrevious: string | null;
  backupCandidate: string | null;
  backupLocation: 'database-directory' | 'custom-directory' | undefined;
  defaultDirectoryBackup: boolean;
}

interface TargetCounts {
  activeTaskCount: number;
  activeTaskIds: string[];
  deletedTaskCount: number;
  archivedTaskCount: number;
  messageCount: number;
}

class DbSlimmingMaintenanceError extends Error {
  constructor(
    readonly reason: DbSlimmingFailureReason,
    message: string,
    readonly originalDatabaseReady = true,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'DbSlimmingMaintenanceError';
  }
}

/** Conservative peak space: one working copy plus SQLite's VACUUM scratch copy. */
export function dbSlimmingTemporaryBytesRequired(databaseBytes: number): number {
  return Math.max(0, Math.ceil(databaseBytes * 2 + TEMP_SPACE_MARGIN_BYTES));
}

export function dbVolumeFreeBytes(dbFilePath: string): number | null {
  return directoryFreeBytes(path.dirname(dbFilePath));
}

export function estimateDbFilesBytes(dbFilePath: string): number {
  let total = 0;
  for (const candidate of [dbFilePath, `${dbFilePath}-wal`]) {
    try {
      total += fs.statSync(candidate).size;
    } catch {
      // Missing WAL files are normal after a clean checkpoint.
    }
  }
  return total;
}

export function needsDbSlimmingRecovery(dbFilePath: string, request: DbSlimmingRequestRecord): boolean {
  if (request.phase !== 'scheduled' || request.displacedRollbackVerified === true) return true;
  const { rollback, work } = maintenancePaths(dbFilePath, request);
  return (
    hasDisplacedStaging(work) ||
    pathExistsNoFollow(rollback) ||
    hasPendingDatabaseSidecars(rollback) ||
    (!pathExistsNoFollow(work) && hasPendingDatabaseSidecars(work)) ||
    (!pathExistsNoFollow(dbFilePath) && (
      hasPendingDatabaseSidecars(dbFilePath) || pathExistsNoFollow(work) || pathExistsNoFollow(dbFilePath + '.slimming-backup')
    ))
  );
}

export function canCancelDbSlimmingMaintenance(dbFilePath: string, request: DbSlimmingRequestRecord): boolean {
  try {
    return !needsDbSlimmingRecovery(dbFilePath, request);
  } catch {
    return false;
  }
}

export function hasRestoredScheduledDatabase(dbFilePath: string, request: DbSlimmingRequestRecord): boolean {
  if (request.originalDatabaseRestored !== true) return false;
  try {
    return !needsDbSlimmingRecovery(dbFilePath, request) && verifyDatabaseFile(dbFilePath);
  } catch {
    return false;
  }
}

function probeRecoveryNeeded(dbFilePath: string, request: DbSlimmingRequestRecord): boolean {
  try {
    return needsDbSlimmingRecovery(dbFilePath, request);
  } catch (probeError) {
    throw new DbSlimmingMaintenanceError(
      'recovery-failed',
      probeError instanceof Error ? probeError.message : 'database recovery state could not be inspected',
      false,
      { cause: probeError },
    );
  }
}

/**
 * Runs only while ensureReady owns the schema writer lease and before the normal
 * database connection or worker is opened. All destructive work happens on a
 * copy; the original remains the rollback source until the replacement passes.
 */
export async function runDbSlimmingMaintenance(
  options: RunDbSlimmingMaintenanceOptions,
): Promise<RunDbSlimmingMaintenanceOutcome> {
  const now = options.now ?? Date.now;
  const pending = options.request;
  const { displacedRollbackVerified, ...unverifiedRequest } = pending;
  let request: DbSlimmingRequestRecord = unverifiedRequest;
  let originalDatabaseRestored = hasRestoredScheduledDatabase(options.dbFilePath, pending);
  let replacementInstalled = request.phase === 'replacement-installed';
  let committed = request.phase === 'committed';

  reportProgress(options, 'preparing', 2, canCancelDbSlimmingMaintenance(options.dbFilePath, pending));

  const { paths, backupFailure } = resolveBackupPaths(options.dbFilePath, request);
  // 先把原库校验结果落盘，再动暂存文件。清理中断后无需猜测哪个文件是原库。
  const checkpointDisplacedRollback = () => writeDbSlimmingRequest(options.userDataDir, {
    ...request,
    displacedRollbackVerified: true,
  });
  try {
    let resumedDisplacedRollback = false;
    try {
      if (displacedRollbackVerified === true || hasDisplacedStaging(paths.work)) {
        await verifyInterruptedDisplacedRollback(options.dbFilePath, paths, pending, options.log);
        if (request.phase !== 'rollback-completed' || displacedRollbackVerified !== true) {
          request = {
            ...request,
            phase: 'rollback-completed',
            rollbackFailureReason: request.rollbackFailureReason ?? 'cleanup-failed',
            originalDatabaseRestored: true,
            displacedRollbackVerified: true,
          };
          writeDbSlimmingRequest(options.userDataDir, request);
        }
        resumedDisplacedRollback = true;
      }
      // 旧版回滚会把替换库移回 work，同时消耗 rollback。三份都在时不能认领原库。
      if (request.phase === 'replacement-installed' && pathExistsNoFollow(paths.work) &&
          pathExistsNoFollow(options.dbFilePath) && pathExistsNoFollow(paths.rollback)) {
        throw new Error('replacement has competing rollback and work files');
      }
    } catch (probeError) {
      throw new DbSlimmingMaintenanceError(
        'recovery-failed',
        probeError instanceof Error ? probeError.message : 'database recovery state could not be inspected',
        false,
        { cause: probeError },
      );
    }
    if (request.phase === 'replacement-installed') {
      // 旧版可能在结果写入后、committed 标记写入前已允许新消息进入主库。
      // 读取证据失败时保留现场，不能让普通失败分支回滚或覆盖完成记录。
      try {
        const previous = readDbSlimmingResult(options.userDataDir);
        const sameRequest = previous?.id === request.id && previous.ownerId === request.ownerId;
        if (sameRequest && previous.status === 'completed') {
          if (!verifyDatabaseFile(options.dbFilePath)) {
            throw new Error('completed replacement database is invalid');
          }
          return commitReplacement(options, request, paths, previous);
        }
        // 旧版回滚成功但未写完标记时，替换库已移回 work。
        if (pathExistsNoFollow(paths.work) && pathExistsNoFollow(options.dbFilePath)) {
          request = {
            ...request,
            phase: 'rollback-completed',
            originalDatabaseRestored: sameRequest && previous.status === 'failed' && previous.originalDatabaseRestored,
            rollbackFailureReason: request.rollbackFailureReason ?? 'recovery-failed',
          };
          writeDbSlimmingRequest(options.userDataDir, request);
        }
      } catch (error) {
        options.log.error('无法确认数据库瘦身结果，保留主库与恢复文件', {
          requestId: request.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return {
          originalDatabaseReady: false,
          result: {
            id: request.id, ownerId: request.ownerId, status: 'failed', finishedAt: now(),
            archiveAgeMonths: request.archiveAgeMonths, reason: 'recovery-failed', originalDatabaseRestored: false,
          },
        };
      }
    }

    if (request.phase === 'rollback-completed') {
      const originalDatabaseReady = resumedDisplacedRollback || verifyDatabaseFile(options.dbFilePath);
      const result: DbSlimmingResultRecord = {
        id: request.id,
        ownerId: request.ownerId,
        status: 'failed',
        finishedAt: now(),
        archiveAgeMonths: request.archiveAgeMonths,
        reason: originalDatabaseReady
          ? (request.rollbackFailureReason ?? 'recovery-failed')
          : 'recovery-failed',
        originalDatabaseRestored: originalDatabaseReady && request.originalDatabaseRestored === true,
      };
      try {
        writeDbSlimmingResult(options.userDataDir, result);
      } catch (error) {
        options.log.warn('database slimming rollback result could not be persisted', {
          requestId: request.id,
          error: error instanceof Error ? error.message : String(error),
        });
        return { result, originalDatabaseReady };
      }
      if (originalDatabaseReady && (
        (resumedDisplacedRollback && !removeDatabaseFamily(displacedStagingBase(paths.work))) ||
        !finalizeFailedCleanup(options.userDataDir, paths)
      )) {
        options.log.warn('database slimming rollback cleanup will be retried', {
          requestId: request.id,
        });
      }
      return { result, originalDatabaseReady };
    }

    if (request.phase === 'committed') {
      if (!verifyDatabaseFile(options.dbFilePath)) {
        throw new DbSlimmingMaintenanceError(
          'recovery-failed',
          'committed replacement database is invalid',
          false,
        );
      }
      let result: DbSlimmingResultRecord | null = null;
      try {
        result = readDbSlimmingResult(options.userDataDir);
      } catch (error) {
        options.log.warn('committed database slimming result could not be read', {
          requestId: request.id,
          error: error instanceof Error ? error.message : String(error),
        });
      }
      if (
        !result ||
        result.id !== request.id ||
        result.ownerId !== request.ownerId ||
        result.status !== 'completed'
      ) {
        if (backupFailure) {
          result = {
            id: request.id, ownerId: request.ownerId, status: 'failed', finishedAt: now(),
            archiveAgeMonths: request.archiveAgeMonths, reason: backupFailure.reason, originalDatabaseRestored: false,
          };
        } else {
          registerInstalledBackup(options, request, paths);
          result = completedResult(request, paths, options.dbFilePath, now());
        }
        writeDbSlimmingResult(options.userDataDir, result);
      }
      retryCommittedCleanup(options, request, paths);
      return { result, originalDatabaseReady: true };
    }

    if (
      request.phase === 'swap-prepared' ||
      (request.phase === 'scheduled' && probeRecoveryNeeded(options.dbFilePath, request))
    ) {
      let restored = false;
      try {
        // scheduled 还未轮换默认备份。只有带本次任务 ID 的 rollback 才能作为恢复来源。
        if (request.phase === 'scheduled' && (paths.defaultDirectoryBackup || !pathExistsNoFollow(paths.rollback))) {
          throw new Error('scheduled recovery has no request-specific rollback source');
        }
        restored = restoreOriginalDatabase(options.dbFilePath, paths, options.log, checkpointDisplacedRollback);
      } catch (restoreError) {
        throw new DbSlimmingMaintenanceError(
          'recovery-failed',
          restoreError instanceof Error ? restoreError.message : 'original database could not be restored',
          false,
          { cause: restoreError },
        );
      }
      const nextRequest: DbSlimmingRequestRecord = {
        ...request,
        phase: 'scheduled',
        originalDatabaseRestored: restored || request.originalDatabaseRestored === true,
      };
      if (probeRecoveryNeeded(options.dbFilePath, nextRequest)) {
        throw new DbSlimmingMaintenanceError(
          'recovery-failed',
          'database cleanup still has unresolved recovery artifacts',
          false,
        );
      }
      originalDatabaseRestored = nextRequest.originalDatabaseRestored === true;
      try {
        writeDbSlimmingRequest(options.userDataDir, nextRequest);
      } catch (cause) {
        // 磁盘上可能仍是 swap-prepared，但默认备份已轮换。禁止再次执行交换。
        throw new DbSlimmingMaintenanceError('recovery-failed', 'cannot persist rescheduled recovery', false, { cause });
      }
      request = nextRequest;
    } else if (request.phase === 'replacement-installed') {
      if (!verifyDatabaseFile(options.dbFilePath)) {
        throw new DbSlimmingMaintenanceError(
          'integrity-check-failed',
          'replacement database did not pass startup recovery validation',
        );
      }
      if (backupFailure) throw backupFailure;
      registerInstalledBackup(options, request, paths);
      const result = completedResult(request, paths, options.dbFilePath, now());
      return commitReplacement(options, request, paths, result);
    }

    if (probeRecoveryNeeded(options.dbFilePath, request)) {
      throw new DbSlimmingMaintenanceError('recovery-failed', 'scheduled database cleanup has unresolved recovery artifacts', false);
    }
    // 先恢复权威库，再核对迁移历史。外来同号历史不能触发备份轮换、清理或替换。
    assertCleanupMigrationHistory(options.dbFilePath, options.drizzleDir);
    if (backupFailure) throw backupFailure;
    recoverInterruptedCustomBackupInstall(paths);
    cleanupUncommittedArtifacts(paths);
    assertMaintenanceSpace(options.dbFilePath, request, paths);
    reportProgress(options, 'preparing', 5, true);

    const beforeBytes = estimateDbFilesBytes(options.dbFilePath);
    request = { ...request, beforeBytes };
    writeDbSlimmingRequest(options.userDataDir, request);

    const source = openSourceDatabase(options.dbFilePath);
    try {
      if (paths.backupCandidate && paths.backupFinal) {
        reportProgress(options, 'backing-up', 7, true);
        await createAndInstallCustomBackup(source, paths, options.log, (fraction) => {
          reportProgress(options, 'backing-up', 7 + fraction * 13, true);
        });
        registerInstalledBackup(options, request, paths, true);
      }
      removeDatabaseFamily(paths.work);
      try {
        const progressStart = paths.backupCandidate ? 20 : 7;
        const progressSpan = paths.backupCandidate ? 20 : 33;
        reportProgress(options, 'copying', progressStart, true);
        await source.backup(paths.work, {
          progress: (progress) => {
            const fraction = backupFraction(progress);
            reportProgress(
              options,
              'copying',
              progressStart + fraction * progressSpan,
              true,
            );
            return 4_096;
          },
        });
      } catch (error) {
        throw new DbSlimmingMaintenanceError('cleanup-failed', 'working copy failed', true, {
          cause: error,
        });
      }
    } finally {
      source.close();
    }

    const targetCounts = compactWorkingCopy(paths.work, request, options);
    request = { ...request, ...targetCounts };
    writeDbSlimmingRequest(options.userDataDir, request);

    reportProgress(options, 'finalizing', 96, false);
    await options.beforeReplacement?.();
    // 复制后若又出现事务日志，工作副本可能已经过期，不能把日志当临时文件删除。
    if (hasPendingDatabaseSidecars(options.dbFilePath)) {
      throw new DbSlimmingMaintenanceError('replacement-failed', 'source database has pending transactions');
    }
    request = { ...request, phase: 'swap-prepared' };
    writeDbSlimmingRequest(options.userDataDir, request);
    installReplacement(options.dbFilePath, paths);
    replacementInstalled = true;

    originalDatabaseRestored = false;
    request = { ...request, phase: 'replacement-installed', originalDatabaseRestored };
    writeDbSlimmingRequest(options.userDataDir, request);
    // The verified VACUUM INTO output is renamed within the same directory.
    // Re-reading the same multi-gigabyte file after each rename adds no useful
    // corruption coverage and makes cleanup scale with several full DB scans.
    registerInstalledBackup(options, request, paths, true);

    const result = completedResult(request, paths, options.dbFilePath, now());
    const outcome = commitReplacement(options, request, paths, result);
    if (!outcome.originalDatabaseReady) return outcome;
    committed = true;
    options.log.info('database slimming completed', {
      requestId: request.id,
      activeTasks: request.activeTaskCount ?? 0,
      deletedTasks: request.deletedTaskCount,
      archivedTasks: request.archivedTaskCount,
      messages: request.messageCount,
      reclaimedBytes: result.reclaimedBytes,
      backupCreated: result.backupCreated,
    });
    reportProgress(options, 'finalizing', 100, false);
    return outcome;
  } catch (error) {
    const maintenanceError = normalizeMaintenanceError(error);
    let originalDatabaseReady = maintenanceError.originalDatabaseReady;
    let recoveryStateDurable = true;
    if (
      !committed &&
      maintenanceError.reason !== 'recovery-failed' &&
      (replacementInstalled || request.phase === 'swap-prepared')
    ) {
      try {
        const restored = restoreOriginalDatabase(options.dbFilePath, paths, options.log, checkpointDisplacedRollback);
        originalDatabaseRestored = restored || originalDatabaseRestored;
        originalDatabaseReady = true;
      } catch (restoreError) {
        originalDatabaseReady = false;
        options.log.error('database slimming rollback failed', {
          requestId: request.id,
          error: restoreError instanceof Error ? restoreError.message : String(restoreError),
        });
      }
      if (originalDatabaseReady) {
        try {
          request = {
            ...request,
            phase: 'rollback-completed',
            rollbackFailureReason: maintenanceError.reason,
            originalDatabaseRestored,
          };
          writeDbSlimmingRequest(options.userDataDir, request);
        } catch (markerError) {
          recoveryStateDurable = false;
          options.log.warn('database slimming rollback marker could not be advanced', {
            requestId: request.id,
            error: markerError instanceof Error ? markerError.message : String(markerError),
          });
        }
      }
    }
    const result: DbSlimmingResultRecord = {
      id: request.id,
      ownerId: request.ownerId,
      status: 'failed',
      finishedAt: now(),
      archiveAgeMonths: request.archiveAgeMonths,
      reason: originalDatabaseReady ? maintenanceError.reason : 'recovery-failed',
      originalDatabaseRestored: !committed && originalDatabaseReady && originalDatabaseRestored,
    };
    let resultPersisted = false;
    try {
      writeDbSlimmingResult(options.userDataDir, result);
      resultPersisted = true;
    } catch (resultError) {
      options.log.warn('database slimming result marker could not be written', {
        requestId: request.id,
        error: resultError instanceof Error ? resultError.message : String(resultError),
      });
    }
    if (originalDatabaseReady && recoveryStateDurable && resultPersisted &&
        !finalizeFailedCleanup(options.userDataDir, paths)) {
      options.log.warn('database slimming failed cleanup will be retried', {
        requestId: request.id,
      });
    }
    options.log.error('database slimming failed', {
      requestId: request.id,
      reason: result.reason,
      originalDatabaseReady: originalDatabaseReady && recoveryStateDurable,
      error: maintenanceError.message,
    });
    return { result, originalDatabaseReady: originalDatabaseReady && recoveryStateDurable };
  }
}

function commitReplacement(
  options: RunDbSlimmingMaintenanceOptions,
  request: DbSlimmingRequestRecord,
  paths: MaintenancePaths,
  result: Extract<DbSlimmingResultRecord, { status: 'completed' }>,
): RunDbSlimmingMaintenanceOutcome {
  // 两个标记都落盘后才能开放写入。此后清理失败只需重试，不能用旧库覆盖新写入。
  try {
    writeDbSlimmingResult(options.userDataDir, result);
    writeDbSlimmingRequest(options.userDataDir, { ...request, phase: 'committed' });
  } catch (error) {
    options.log.warn('数据库瘦身提交标记写入失败，保留恢复文件', {
      requestId: request.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return { result, originalDatabaseReady: false };
  }
  retryCommittedCleanup(options, request, paths);
  return { result, originalDatabaseReady: true };
}

function retryCommittedCleanup(
  options: RunDbSlimmingMaintenanceOptions,
  request: DbSlimmingRequestRecord,
  paths: MaintenancePaths,
): void {
  try {
    finalizeCommittedCleanup(options.userDataDir, paths, request.activeTaskIds);
  } catch (error) {
    options.log.warn('database slimming committed cleanup will be retried', {
      requestId: request.id,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

function resolveBackupPaths(dbFilePath: string, request: DbSlimmingRequestRecord): {
  paths: MaintenancePaths;
  backupFailure?: DbSlimmingMaintenanceError;
} {
  const paths = maintenancePaths(dbFilePath, request);
  if (!request.backupEnabled || !request.backupDirectory) return { paths };
  try {
    // OLUME 的 v1 目录授权只保存路径。不能把带有新版身份约束的请求降级成路径授权。
    if (request.backupDirectoryIdentity !== undefined || !fs.lstatSync(request.backupDirectory).isDirectory()) {
      throw new Error('Selected backup directory cannot be verified');
    }
    return { paths };
  } catch (cause) {
    return {
      paths: maintenancePaths(dbFilePath, { ...request, backupEnabled: paths.defaultDirectoryBackup, backupDirectory: undefined }),
      backupFailure: new DbSlimmingMaintenanceError('backup-failed', 'Selected backup directory is unavailable', true, { cause }),
    };
  }
}

function maintenancePaths(
  dbFilePath: string,
  request: DbSlimmingRequestRecord,
): MaintenancePaths {
  const dbDir = path.dirname(dbFilePath);
  const customBackupDir = request.backupDirectory
    ? path.resolve(request.backupDirectory)
    : undefined;
  const defaultDirectoryBackup =
    request.backupEnabled &&
    (!customBackupDir || pathsEqual(customBackupDir, path.resolve(dbDir)));
  const backupDir = request.backupEnabled ? (customBackupDir ?? dbDir) : null;
  const backupFinal = backupDir
    ? path.join(backupDir, `${path.basename(dbFilePath)}.slimming-backup`)
    : null;
  return {
    work: `${dbFilePath}.slimming-${request.id}.work`,
    rollback: `${dbFilePath}.slimming-${request.id}.rollback`,
    backupFinal,
    backupPrevious: backupFinal ? `${backupFinal}.${request.id}.previous` : null,
    backupCandidate:
      request.backupEnabled && !defaultDirectoryBackup && backupFinal
        ? `${backupFinal}.${request.id}.candidate`
        : null,
    backupLocation: request.backupEnabled
      ? defaultDirectoryBackup
        ? 'database-directory'
        : 'custom-directory'
      : undefined,
    defaultDirectoryBackup,
  };
}

function assertMaintenanceSpace(
  dbFilePath: string,
  request: DbSlimmingRequestRecord,
  paths: MaintenancePaths,
): void {
  const databaseBytes = Math.max(request.beforeBytes, estimateDbFilesBytes(dbFilePath));
  const dbDir = path.dirname(dbFilePath);
  let required = dbSlimmingTemporaryBytesRequired(databaseBytes);
  const backupDir = paths.backupCandidate ? path.dirname(paths.backupCandidate) : null;
  if (backupDir) {
    let backupDirStat: fs.Stats;
    try {
      backupDirStat = fs.statSync(backupDir);
    } catch (error) {
      throw new DbSlimmingMaintenanceError(
        'backup-failed',
        'backup destination is unavailable',
        true,
        { cause: error },
      );
    }
    if (!backupDirStat.isDirectory()) {
      throw new DbSlimmingMaintenanceError('backup-failed', 'backup destination is not a directory');
    }
  }
  if (backupDir && directoriesShareVolume(dbDir, backupDir)) {
    required += databaseBytes;
  }
  const dbFree = directoryFreeBytes(dbDir);
  if (dbFree !== null && dbFree < required) {
    throw new DbSlimmingMaintenanceError(
      'insufficient-space',
      `database volume needs ${required} bytes but only ${dbFree} bytes are free`,
    );
  }
  if (paths.backupCandidate && backupDir && !directoriesShareVolume(dbDir, backupDir)) {
    const backupFree = directoryFreeBytes(backupDir);
    const backupRequired = databaseBytes + TEMP_SPACE_MARGIN_BYTES;
    if (backupFree !== null && backupFree < backupRequired) {
      throw new DbSlimmingMaintenanceError(
        'insufficient-space',
        `backup volume needs ${backupRequired} bytes but only ${backupFree} bytes are free`,
      );
    }
  }
}

function assertCleanupMigrationHistory(dbFilePath: string, drizzleDir: string): void {
  try {
    const db = createBetterSqliteDatabase(dbFilePath, { readonly: true, fileMustExist: true });
    try {
      inspectMigrationRuntimeManifest(dbFilePath, drizzleDir, db);
    } finally {
      db.close();
    }
  } catch (cause) {
    throw new DbSlimmingMaintenanceError(
      'recovery-failed',
      '无法确认数据库迁移历史，已保留原库和待处理请求。',
      false,
      { cause },
    );
  }
}

function openSourceDatabase(dbFilePath: string): Database.Database {
  let db: Database.Database;
  try {
    db = createBetterSqliteDatabase(dbFilePath, { fileMustExist: true });
  } catch (error) {
    throw new DbSlimmingMaintenanceError(
      'cleanup-failed',
      'source database could not be opened',
      false,
      { cause: error },
    );
  }
  try {
    db.pragma('busy_timeout = 5000');
    db.pragma('wal_checkpoint(TRUNCATE)');
    verifyOpenDatabase(db);
    restrictDbFilePermissions(dbFilePath);
    return db;
  } catch (error) {
    db.close();
    throw new DbSlimmingMaintenanceError('integrity-check-failed', 'source database is invalid', true, {
      cause: error,
    });
  }
}

async function createAndInstallCustomBackup(
  source: Database.Database,
  paths: MaintenancePaths,
  log: DbSlimmingMaintenanceLog,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  const candidate = paths.backupCandidate;
  const finalPath = paths.backupFinal;
  const previous = paths.backupPrevious;
  if (!candidate || !finalPath || !previous) return;
  removeDatabaseFamily(candidate);
  removeDatabaseFamily(previous);
  try {
    await source.backup(candidate, {
      progress: (progress) => {
        onProgress?.(backupFraction(progress));
        return 4_096;
      },
    });
    if (!verifyDatabaseFile(candidate)) {
      throw new Error('backup integrity check failed');
    }
    restrictDbFilePermissions(candidate);
    if (fs.existsSync(finalPath)) renameWithRetry(finalPath, previous);
    try {
      renameWithRetry(candidate, finalPath);
    } catch (error) {
      if (fs.existsSync(previous) && !fs.existsSync(finalPath)) {
        renameWithRetry(previous, finalPath);
      }
      throw error;
    }
    removeDatabaseFamily(previous);
    restrictDbFilePermissions(finalPath);
  } catch (error) {
    removeDatabaseFamily(candidate);
    log.warn('database slimming backup creation failed', {
      backupName: path.basename(finalPath),
      error: error instanceof Error ? error.message : String(error),
    });
    throw new DbSlimmingMaintenanceError('backup-failed', 'database backup failed', true, {
      cause: error,
    });
  }
}

function compactWorkingCopy(
  workPath: string,
  request: DbSlimmingRequestRecord,
  options: RunDbSlimmingMaintenanceOptions,
): TargetCounts {
  const vacuumPath = `${workPath}.vacuum`;
  removeDatabaseFamily(vacuumPath);
  let db: Database.Database | null = createBetterSqliteDatabase(workPath, { fileMustExist: true });
  try {
    // This copy is disposable and the untouched source remains the rollback
    // authority. Avoid writing a second copy of changed pages to a rollback
    // journal; a crash simply discards this work file on the next startup.
    db.pragma('journal_mode = OFF');
    db.pragma('synchronous = OFF');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 5000');
    if (tableExists(db, 'chat_messages_vec_v1')) {
      if (!options.loadVectorExtension?.(db)) {
        throw new DbSlimmingMaintenanceError(
          'cleanup-failed',
          'sqlite vector extension is required to clean message vectors',
        );
      }
    }

    db.exec('DROP TABLE IF EXISTS temp.db_slimming_targets');
    db.exec('CREATE TEMP TABLE db_slimming_targets (id TEXT PRIMARY KEY, status TEXT NOT NULL)');
    db.prepare(
      `INSERT INTO temp.db_slimming_targets (id, status)
       SELECT id, status
         FROM sessions
        WHERE ((status = 'deleted' AND updated_at <= ?)
           OR (status = 'archived' AND updated_at <= ?)
           OR (? = 1 AND status = 'active' AND updated_at <= ?))
          AND EXISTS (SELECT 1 FROM messages WHERE messages.session_id = sessions.id)`,
    ).run(
      request.archivedBeforeMs,
      request.archivedBeforeMs,
      request.includeActiveTasks === true ? 1 : 0,
      request.archivedBeforeMs,
    );

    const counts = db
      .prepare(
        `SELECT
           SUM(CASE WHEN t.status = 'active' THEN 1 ELSE 0 END) AS activeTaskCount,
           SUM(CASE WHEN t.status = 'deleted' THEN 1 ELSE 0 END) AS deletedTaskCount,
           SUM(CASE WHEN t.status = 'archived' THEN 1 ELSE 0 END) AS archivedTaskCount,
           (SELECT COUNT(*)
              FROM messages m
              JOIN temp.db_slimming_targets target ON target.id = m.session_id) AS messageCount
         FROM temp.db_slimming_targets t`,
      )
      .get() as {
      activeTaskCount: number | null;
      deletedTaskCount: number | null;
      archivedTaskCount: number | null;
      messageCount: number;
    };
    const targetCounts: TargetCounts = {
      activeTaskCount: counts.activeTaskCount ?? 0,
      activeTaskIds: (
        db
          .prepare(
            "SELECT id FROM temp.db_slimming_targets WHERE status = 'active' ORDER BY id",
          )
          .all() as Array<{ id: string }>
      )
        .map(({ id }) => id)
        .filter(isSafeTurnChangeSetSessionId),
      deletedTaskCount: counts.deletedTaskCount ?? 0,
      archivedTaskCount: counts.archivedTaskCount ?? 0,
      messageCount: counts.messageCount ?? 0,
    };

    const activeDb = db;
    const messagesFtsDeleteTriggerSql = triggerSql(activeDb, 'messages_fts_delete');
    const sessionColumns = new Set(
      (
        activeDb.prepare("PRAGMA table_info('sessions')").all() as Array<{ name: string }>
      ).map((column) => column.name),
    );
    const listProjectionColumns = [
      'list_preview',
      'list_preview_role',
      'list_message_count',
    ].filter((column) => sessionColumns.has(column));
    reportProgress(options, 'cleaning', 44, true);
    const cleanup = activeDb.transaction(() => {
      // message_id/session_id are UNINDEXED FTS columns. Letting the trigger run
      // once per message turns a large cleanup into N full FTS scans. Drop only
      // this trigger inside the transaction, scan FTS once by session, clear
      // its stable rowid map in bulk, then restore the exact schema SQL.
      if (messagesFtsDeleteTriggerSql) {
        activeDb.exec('DROP TRIGGER messages_fts_delete');
      }
      if (tableExists(activeDb, 'messages_fts')) {
        activeDb.exec(
          `DELETE FROM messages_fts
            WHERE session_id IN (SELECT id FROM temp.db_slimming_targets)`,
        );
      }
      if (tableExists(activeDb, 'messages_fts_rows')) {
        activeDb.exec(
          `DELETE FROM messages_fts_rows
            WHERE message_id IN (
              SELECT message.id
                FROM messages message
                JOIN temp.db_slimming_targets target ON target.id = message.session_id
            )`,
        );
      }
      if (
        tableExists(activeDb, 'chat_messages_vec_v1') &&
        tableExists(activeDb, 'embedding_jobs')
      ) {
        activeDb.exec(
          `DELETE FROM chat_messages_vec_v1
            WHERE rowid IN (
              SELECT job.rowid
                FROM embedding_jobs job
                JOIN messages message ON message.id = job.source_id
                JOIN temp.db_slimming_targets target ON target.id = message.session_id
               WHERE job.source = 'chat'
            )`,
        );
      }
      if (tableExists(activeDb, 'embedding_jobs')) {
        activeDb.exec(
          `DELETE FROM embedding_jobs
            WHERE source = 'chat'
              AND source_id IN (
                SELECT message.id
                  FROM messages message
                  JOIN temp.db_slimming_targets target ON target.id = message.session_id
              )`,
        );
      }
      activeDb.exec(
        `DELETE FROM messages
          WHERE session_id IN (SELECT id FROM temp.db_slimming_targets)`,
      );
      if (listProjectionColumns.length > 0) {
        activeDb.exec(
          `UPDATE sessions
              SET ${listProjectionColumns.map((column) => `${column} = NULL`).join(', ')}
            WHERE id IN (SELECT id FROM temp.db_slimming_targets)`,
        );
      }
      if (request.includeActiveTasks === true) {
        if (tableExists(activeDb, 'session_goals')) {
          activeDb.exec(
            `DELETE FROM session_goals
              WHERE session_id IN (
                SELECT id FROM temp.db_slimming_targets WHERE status = 'active'
              )`,
          );
        }
        if (tableExists(activeDb, 'session_pr_refs')) {
          activeDb.exec(
            `DELETE FROM session_pr_refs
              WHERE session_id IN (
                SELECT id FROM temp.db_slimming_targets WHERE status = 'active'
              )`,
          );
        }
        const hasClearedAt = sessionColumns.has('cleared_at');
        const hasUpdatedAt = sessionColumns.has('updated_at');
        const activeResetAssignments = [
          sessionColumns.has('sdk_session_id') ? 'sdk_session_id = NULL' : null,
          sessionColumns.has('codex_plan_json') ? 'codex_plan_json = NULL' : null,
          sessionColumns.has('summary') ? 'summary = NULL' : null,
          hasClearedAt ? 'cleared_at = MAX(COALESCE(cleared_at, 0), ?)' : null,
          hasUpdatedAt ? 'updated_at = MAX(COALESCE(updated_at, 0), ?)' : null,
        ].filter((assignment): assignment is string => assignment !== null);
        const activeResetBoundaryParameters = [
          ...(hasClearedAt ? [Math.floor(request.scannedAt)] : []),
          ...(hasUpdatedAt ? [Math.floor(request.scannedAt)] : []),
        ];
        if (activeResetAssignments.length > 0) {
          activeDb
            .prepare(
              `UPDATE sessions
                SET ${activeResetAssignments.join(', ')}
              WHERE id IN (
                SELECT id FROM temp.db_slimming_targets WHERE status = 'active'
              )`,
            )
            .run(...activeResetBoundaryParameters);
        }
        // Cleared ordinary tasks must not remain as empty entries in local or
        // remote lists. Bot-owned timelines keep their separate lifecycle.
        activeDb.exec(
          `UPDATE sessions SET status = 'deleted'
            WHERE id IN (
              SELECT id FROM temp.db_slimming_targets WHERE status = 'active'
            )${sessionColumns.has('source') ? " AND COALESCE(source, '') != 'bot'" : ''}`,
        );
        if (tableExists(activeDb, 'agent_input_queue_snapshots')) {
          activeDb.exec(
            `DELETE FROM agent_input_queue_snapshots
              WHERE session_id IN (
                SELECT s.id FROM sessions s
                JOIN temp.db_slimming_targets t ON t.id = s.id
                WHERE t.status = 'active' AND s.status = 'deleted'
              )`,
          );
        }
        if (tableExists(activeDb, 'shared_task_events')) {
          // Persist closure in the same transaction; relay recovery consumes
          // this existing journal after the compacted database is installed.
          const sharedTasks = activeDb
            .prepare(
              `SELECT DISTINCT e.session_id AS sessionId
               FROM shared_task_events e
               JOIN temp.db_slimming_targets t ON t.id = e.session_id
               JOIN sessions s ON s.id = t.id
              WHERE t.status = 'active' AND s.status = 'deleted'`,
            )
            .all() as Array<{ sessionId: string }>;
          const closeSharedTask = activeDb.prepare(CLOSE_SHARED_TASKS_FOR_SESSION_SQL);
          const commitPreparedClose = activeDb.prepare(
            `UPDATE shared_task_events SET terminal = 1
             WHERE session_id = ? AND kind = 'local-close' AND revision = 0 AND terminal = 0`,
          );
          for (const { sessionId } of sharedTasks) {
            closeSharedTask.run(Math.floor(request.scannedAt), sessionId);
            // An interrupted preparation may already occupy the unique fence.
            // Commit it together with deletion so relay recovery can retry it.
            commitPreparedClose.run(sessionId);
          }
        }
      }
      if (messagesFtsDeleteTriggerSql) activeDb.exec(messagesFtsDeleteTriggerSql);
    });
    cleanup();

    db.exec('DROP TABLE temp.db_slimming_targets');
    reportProgress(options, 'compacting', 58, true);
    // VACUUM INTO writes the compact database once. In-place VACUUM first
    // builds a temporary database and then copies it back over the working
    // file, doubling the final write volume for large profiles.
    db.prepare('VACUUM INTO ?').run(vacuumPath);
    restrictDbFilePermissions(vacuumPath);
    db.close();
    db = null;
    reportProgress(options, 'verifying', 90, true);
    if (!verifyDatabaseFile(vacuumPath)) {
      throw new DbSlimmingMaintenanceError(
        'integrity-check-failed',
        'compacted working database did not pass integrity checks',
      );
    }
    restrictDbFilePermissions(vacuumPath);
    removeDatabaseFamily(workPath);
    renameWithRetry(vacuumPath, workPath);
    restrictDbFilePermissions(workPath);
    return targetCounts;
  } catch (error) {
    if (error instanceof DbSlimmingMaintenanceError) throw error;
    throw new DbSlimmingMaintenanceError('cleanup-failed', 'database cleanup failed', true, {
      cause: error,
    });
  } finally {
    db?.close();
    removeDatabaseFamily(vacuumPath);
  }
}

export function discardCancelledDbSlimmingMaintenance(
  userDataDir: string,
  dbFilePath: string,
  request: DbSlimmingRequestRecord,
): void {
  if (needsDbSlimmingRecovery(dbFilePath, request)) throw new Error('database recovery artifacts must be preserved');
  const { paths } = resolveBackupPaths(dbFilePath, request);
  recoverInterruptedCustomBackupInstall(paths);
  if (!cleanupUncommittedArtifacts(paths)) {
    throw new Error('cancelled database slimming artifacts could not be removed');
  }
  clearDbSlimmingRequestOrThrow(userDataDir);
}

function reportProgress(
  options: RunDbSlimmingMaintenanceOptions,
  phase: DbSlimmingMaintenanceProgress['phase'],
  progress: number,
  cancellable: boolean,
): void {
  options.onProgress?.({
    phase,
    progress: Math.min(100, Math.max(0, progress)),
    cancellable,
  });
}

function backupFraction(progress: Database.BackupMetadata): number {
  if (progress.totalPages <= 0) return 0;
  return Math.min(1, Math.max(0, 1 - progress.remainingPages / progress.totalPages));
}

function installReplacement(dbFilePath: string, paths: MaintenancePaths): void {
  try {
    removeSidecars(dbFilePath);
    if (paths.defaultDirectoryBackup) {
      if (!paths.backupFinal || !paths.backupPrevious) {
        throw new Error('default backup paths are missing');
      }
      removeDatabaseFamily(paths.backupPrevious);
      if (fs.existsSync(paths.backupFinal)) {
        renameWithRetry(paths.backupFinal, paths.backupPrevious);
      }
      renameWithRetry(dbFilePath, paths.backupFinal);
      renameWithRetry(paths.work, dbFilePath);
      restrictDbFilePermissions(paths.backupFinal);
    } else {
      removeDatabaseFamily(paths.rollback);
      renameWithRetry(dbFilePath, paths.rollback);
      renameWithRetry(paths.work, dbFilePath);
    }
    restrictDbFilePermissions(dbFilePath);
  } catch (error) {
    throw new DbSlimmingMaintenanceError('replacement-failed', 'database replacement failed', true, {
      cause: error,
    });
  }
}

function lstatOrNull(filePath: string): fs.BigIntStats | null {
  try {
    return fs.lstatSync(filePath, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return null;
    throw error;
  }
}

function pathExistsNoFollow(filePath: string): boolean {
  return lstatOrNull(filePath) !== null;
}

function isNonEmptyRegularFile(filePath: string): boolean {
  const stat = lstatOrNull(filePath);
  return stat !== null && !stat.isSymbolicLink() && stat.isFile() && stat.size > 0n;
}

function assertStandaloneDatabaseSnapshot(filePath: string, label: string): void {
  const stat = lstatOrNull(filePath);
  if (stat === null) throw new Error(`${label} is missing`);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${label} must be a regular file`);
  }
  if (stat.size <= 0n) {
    throw new Error(`${label} is empty`);
  }
  assertNoPendingDatabaseSidecars(filePath, label);
  if (!verifyDatabaseFile(filePath)) {
    throw new Error(`${label} failed integrity checks`);
  }
}

function hasPendingDatabaseSidecars(filePath: string): boolean {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    const sidecarStat = lstatOrNull(`${filePath}${suffix}`);
    if (sidecarStat === null) continue;
    if (!sidecarStat.isFile() || (suffix !== '-shm' && sidecarStat.size > 0n)) return true;
  }
  return false;
}

function assertNoPendingDatabaseSidecars(filePath: string, label: string): void {
  if (hasPendingDatabaseSidecars(filePath)) {
    throw new Error(`${label} has unresolved sidecar state`);
  }
}

function displacedStagingBase(workPath: string): string {
  return `${workPath}.displaced`;
}

function hasDisplacedStaging(workPath: string): boolean {
  const base = displacedStagingBase(workPath);
  return [base, ...SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${base}${suffix}`)]
    .some((candidate) => pathExistsNoFollow(candidate));
}

async function databaseFileDigest(filePath: string): Promise<string> {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(filePath)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyLegacyDisplacedCopy(displaced: string, original: string, work: string): Promise<void> {
  if (pathExistsNoFollow(work) || !isNonEmptyRegularFile(displaced) || !isNonEmptyRegularFile(original) ||
      (await databaseFileDigest(displaced)) !== (await databaseFileDigest(original))) {
    throw new Error('displaced recovery database could contain different data');
  }
}

async function verifyInterruptedDisplacedRollback(
  dbFilePath: string,
  paths: MaintenancePaths,
  request: DbSlimmingRequestRecord,
  log: DbSlimmingMaintenanceLog,
): Promise<void> {
  if (request.phase === 'committed') throw new Error('committed cleanup has unexpected displaced recovery files');
  const displaced = displacedStagingBase(paths.work);
  const displacedExists = pathExistsNoFollow(displaced);
  if (displacedExists && !isNonEmptyRegularFile(displaced)) {
    throw new Error('displaced recovery database must be a non-empty regular file');
  }
  assertNoPendingDatabaseSidecars(displaced, 'displaced recovery database');
  assertNoPendingDatabaseSidecars(paths.work, 'database cleanup working copy');
  assertNoPendingDatabaseSidecars(paths.rollback, 'database rollback source');

  if (!pathExistsNoFollow(dbFilePath)) {
    if (!displacedExists || request.displacedRollbackVerified === true || request.phase === 'rollback-completed' ||
        SQLITE_SIDECAR_SUFFIXES.some((suffix) => pathExistsNoFollow(`${dbFilePath}${suffix}`))) {
      throw new Error('missing live database has unresolved recovery files');
    }
    const source = paths.defaultDirectoryBackup ? paths.backupFinal : paths.rollback;
    if (!source) throw new Error('missing live database has no rollback source');
    await verifyLegacyDisplacedCopy(displaced, source, paths.work);
    restoreOriginalDatabase(dbFilePath, paths, log);
    return;
  }

  if (pathExistsNoFollow(paths.rollback)) {
    throw new Error('live database has a competing rollback source');
  }
  if (request.displacedRollbackVerified !== true) {
    assertNoPendingDatabaseSidecars(dbFilePath, 'live database');
    await verifyLegacyDisplacedCopy(displaced, dbFilePath, paths.work);
  }
  if (!verifyDatabaseFile(dbFilePath)) {
    throw new Error('live database failed integrity checks after interrupted rollback');
  }
  if (paths.defaultDirectoryBackup && paths.backupPrevious && pathExistsNoFollow(paths.backupPrevious)) {
    const backup = paths.backupFinal;
    if (!backup || pathExistsNoFollow(backup)) throw new Error('interrupted rollback has competing backup files');
    assertNoPendingDatabaseSidecars(backup, 'database backup');
    assertStandaloneDatabaseSnapshot(paths.backupPrevious, 'previous database backup');
    renameWithRetry(paths.backupPrevious, backup);
  }
}

function removeEmptyProbeSidecars(dbFilePath: string): void {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) {
    const sidecarPath = `${dbFilePath}${suffix}`;
    try {
      const stat = lstatOrNull(sidecarPath);
      if (stat === null || stat.isSymbolicLink() || !stat.isFile()) continue;
      if (suffix !== '-shm' && stat.size > 0n) continue;
      removeExactFile(sidecarPath);
    } catch {
      // 只清理探测生成的空文件。无法确认归属时留给下次恢复。
    }
  }
}

function moveFamilyToDisplaced(
  fromBase: string,
  toBase: string,
): { restore: () => void } {
  const candidates = [fromBase, ...SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${fromBase}${suffix}`)];
  const targets = [toBase, ...SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${toBase}${suffix}`)];
  for (const target of targets) {
    if (pathExistsNoFollow(target)) {
      throw new Error('database recovery staging path already exists');
    }
  }
  const existingPairs: Array<{ from: string; to: string }> = [];
  for (let index = 0; index < candidates.length; index += 1) {
    const stat = lstatOrNull(candidates[index]);
    if (stat === null) continue;
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('database recovery file must be a regular file');
    }
    existingPairs.push({ from: candidates[index], to: targets[index] });
  }
  const moved: Array<{ from: string; to: string }> = [];
  const restoreMoved = (): void => {
    for (let index = moved.length - 1; index >= 0; index -= 1) {
      const pair = moved[index];
      try {
        if (!pathExistsNoFollow(pair.from) && pathExistsNoFollow(pair.to)) {
          renameWithRetry(pair.to, pair.from);
        }
      } catch {
        // 继续尝试放回其余文件，残留的 displaced 会阻止下次启动误清理。
      }
    }
  };
  try {
    for (const pair of existingPairs) {
      renameWithRetry(pair.from, pair.to);
      moved.push(pair);
    }
  } catch (error) {
    restoreMoved();
    throw error;
  }
  return { restore: restoreMoved };
}

function installVerifiedSource(
  sourcePath: string,
  dbFilePath: string,
  workPath: string,
): { cleanupDisplaced: () => void; rollbackSwap: () => void } {
  const liveFamilyExists =
    pathExistsNoFollow(dbFilePath) ||
    SQLITE_SIDECAR_SUFFIXES.some((suffix) => pathExistsNoFollow(`${dbFilePath}${suffix}`));
  if (!liveFamilyExists) {
    renameWithRetry(sourcePath, dbFilePath);
    return {
      cleanupDisplaced: () => {},
      rollbackSwap: () => {
        let movedBack = false;
        try {
          if (pathExistsNoFollow(dbFilePath) && !pathExistsNoFollow(sourcePath)) {
            renameWithRetry(dbFilePath, sourcePath);
            movedBack = !pathExistsNoFollow(dbFilePath);
          }
        } catch {
          movedBack = false;
        }
        if (movedBack) removeEmptyProbeSidecars(dbFilePath);
      },
    };
  }
  const workFamilyExists =
    pathExistsNoFollow(workPath) ||
    SQLITE_SIDECAR_SUFFIXES.some((suffix) => pathExistsNoFollow(`${workPath}${suffix}`));
  const displacedBase = displacedStagingBase(workPath);
  const { restore: restoreLiveFamily } = moveFamilyToDisplaced(dbFilePath, displacedBase);
  try {
    renameWithRetry(sourcePath, dbFilePath);
  } catch (error) {
    restoreLiveFamily();
    throw error;
  }
  return {
    cleanupDisplaced: () => {
      if (workFamilyExists) {
        if (!removeDatabaseFamily(displacedBase)) throw new Error('displaced recovery files could not be removed');
        return;
      }
      if (pathExistsNoFollow(displacedBase)) {
        renameWithRetry(displacedBase, workPath);
      }
      removeSidecars(displacedBase);
      if (hasDisplacedStaging(workPath)) throw new Error('displaced recovery sidecars could not be removed');
    },
    rollbackSwap: () => {
      let movedBack = false;
      try {
        if (pathExistsNoFollow(dbFilePath) && !pathExistsNoFollow(sourcePath)) {
          renameWithRetry(dbFilePath, sourcePath);
          movedBack = !pathExistsNoFollow(dbFilePath);
        }
      } catch {
        movedBack = false;
      }
      if (!movedBack) return;
      removeEmptyProbeSidecars(dbFilePath);
      restoreLiveFamily();
    },
  };
}

function restoreOriginalDatabase(
  dbFilePath: string,
  paths: MaintenancePaths,
  log: DbSlimmingMaintenanceLog,
  checkpointDisplacedRollback?: () => void,
): boolean {
  let restored = false;
  let cleanupDisplaced: () => void = () => {};
  let rollbackSwap: () => void = () => {};
  const defaultBackup = paths.defaultDirectoryBackup ? paths.backupFinal : null;
  const replacementWasInstalled = pathExistsNoFollow(dbFilePath) && !pathExistsNoFollow(paths.work);
  if (paths.defaultDirectoryBackup) {
    if (!defaultBackup) throw new Error('default backup path is missing during rollback');
    if (lstatOrNull(paths.rollback)?.isSymbolicLink()) {
      throw new Error('original database rollback path must not be a symbolic link');
    }
    if (!pathExistsNoFollow(dbFilePath) || replacementWasInstalled) {
      assertStandaloneDatabaseSnapshot(defaultBackup, 'original database backup');
      ({ cleanupDisplaced, rollbackSwap } = installVerifiedSource(defaultBackup, dbFilePath, paths.work));
      restored = true;
    }
  } else {
    const rollbackStat = lstatOrNull(paths.rollback);
    if (rollbackStat?.isSymbolicLink()) {
      throw new Error('original database rollback path must not be a symbolic link');
    }
    const rollbackIsFile = rollbackStat !== null && rollbackStat.isFile();
    if (!pathExistsNoFollow(dbFilePath) || replacementWasInstalled || rollbackIsFile) {
      assertStandaloneDatabaseSnapshot(paths.rollback, 'original database rollback file');
      ({ cleanupDisplaced, rollbackSwap } = installVerifiedSource(paths.rollback, dbFilePath, paths.work));
      restored = true;
    }
  }
  try {
    if (!verifyDatabaseFile(dbFilePath)) throw new Error('original database could not be restored');
    restrictDbFilePermissions(dbFilePath);
    if (restored) {
      // 暂存库可能仍有已提交的 WAL。归属不明时撤销交换，禁止标记为可清理。
      assertNoPendingDatabaseSidecars(displacedStagingBase(paths.work), 'displaced recovery database');
      checkpointDisplacedRollback?.();
    }
  } catch (error) {
    rollbackSwap();
    throw error;
  }
  if (defaultBackup && paths.backupPrevious && pathExistsNoFollow(paths.backupPrevious)) {
    assertStandaloneDatabaseSnapshot(paths.backupPrevious, 'previous database backup');
    renameWithRetry(paths.backupPrevious, defaultBackup);
  }
  cleanupDisplaced();
  if (restored) log.warn('database slimming replacement rolled back', { databaseName: path.basename(dbFilePath) });
  return restored;
}

function completedResult(
  request: DbSlimmingRequestRecord,
  paths: MaintenancePaths,
  dbFilePath: string,
  finishedAt: number,
): Extract<DbSlimmingResultRecord, { status: 'completed' }> {
  const afterBytes = estimateDbFilesBytes(dbFilePath);
  return {
    id: request.id,
    ownerId: request.ownerId,
    status: 'completed',
    finishedAt,
    archiveAgeMonths: request.archiveAgeMonths,
    activeTaskCount: request.activeTaskCount ?? 0,
    deletedTaskCount: request.deletedTaskCount,
    archivedTaskCount: request.archivedTaskCount,
    messageCount: request.messageCount,
    beforeBytes: request.beforeBytes,
    afterBytes,
    reclaimedBytes: Math.max(0, request.beforeBytes - afterBytes),
    backupCreated: request.backupEnabled,
    ...(paths.backupLocation ? { backupLocation: paths.backupLocation } : {}),
    ...(request.backupEnabled && paths.backupFinal
      ? { backupPath: paths.backupFinal }
      : {}),
  };
}

function registerInstalledBackup(
  options: RunDbSlimmingMaintenanceOptions,
  request: DbSlimmingRequestRecord,
  paths: MaintenancePaths,
  alreadyVerified = false,
): void {
  if (!request.backupEnabled || !paths.backupFinal) return;
  if (!alreadyVerified && !verifyDatabaseFile(paths.backupFinal)) {
    throw new DbSlimmingMaintenanceError(
      'backup-failed',
      'installed database slimming backup did not pass integrity checks',
    );
  }
  try {
    adoptDbSlimmingBackup(options.userDataDir, request.ownerId, paths.backupFinal);
  } catch (error) {
    throw new DbSlimmingMaintenanceError(
      'backup-failed',
      'database slimming backup retention state could not be committed',
      true,
      { cause: error },
    );
  }
}

function triggerSql(db: Database.Database, triggerName: string): string | null {
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?")
    .get(triggerName) as { sql: string | null } | undefined;
  if (!row) return null;
  if (!row.sql) throw new Error(`trigger ${triggerName} has no restorable SQL`);
  return row.sql;
}

function verifyDatabaseFile(filePath: string): boolean {
  let db: Database.Database | null = null;
  try {
    if (!isNonEmptyRegularFile(filePath)) return false;
    db = createBetterSqliteDatabase(filePath, { readonly: true, fileMustExist: true });
    verifyOpenDatabase(db);
    return true;
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {
      // Best effort probe close.
    }
  }
}

function verifyOpenDatabase(db: Database.Database): void {
  const quickCheck = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined;
  if (!quickCheck || Object.values(quickCheck)[0] !== 'ok') {
    throw new Error('PRAGMA quick_check failed');
  }
  const foreignKeyIssue = db.prepare('PRAGMA foreign_key_check').get();
  if (foreignKeyIssue) throw new Error('PRAGMA foreign_key_check failed');
}

function tableExists(db: Database.Database, tableName: string): boolean {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
      .get(tableName),
  );
}

function finalizeCommittedCleanup(
  userDataDir: string,
  paths: MaintenancePaths,
  activeTaskIds: string[] | undefined,
): void {
  for (const sessionId of activeTaskIds ?? []) {
    fs.rmSync(turnChangeSetSessionDirectory(userDataDir, sessionId), {
      recursive: true,
      force: true,
    });
  }
  if (!cleanupAfterCommit(paths)) {
    throw new Error('database slimming committed artifacts could not be removed');
  }
  clearDbSlimmingRequestOrThrow(userDataDir);
}

function finalizeFailedCleanup(userDataDir: string, paths: MaintenancePaths): boolean {
  return cleanupUncommittedArtifacts(paths) && clearDbSlimmingRequest(userDataDir);
}

function clearDbSlimmingRequestOrThrow(userDataDir: string): void {
  if (!clearDbSlimmingRequest(userDataDir)) {
    throw new Error('database slimming request marker could not be cleared');
  }
}

function cleanupAfterCommit(paths: MaintenancePaths): boolean {
  const artifacts = [
    paths.work,
    `${paths.work}.vacuum`,
    paths.rollback,
    paths.backupPrevious,
    paths.backupCandidate,
  ].filter((candidate): candidate is string => candidate !== null);
  return artifacts.map((candidate) => removeDatabaseFamily(candidate)).every(Boolean);
}

function recoverInterruptedCustomBackupInstall(paths: MaintenancePaths): void {
  if (!paths.backupCandidate || !paths.backupFinal || !paths.backupPrevious) return;
  if (!fs.existsSync(paths.backupPrevious)) return;
  try {
    if (!fs.existsSync(paths.backupFinal) || !verifyDatabaseFile(paths.backupFinal)) {
      removeDatabaseFamily(paths.backupFinal);
      renameWithRetry(paths.backupPrevious, paths.backupFinal);
    }
  } catch (error) {
    throw new DbSlimmingMaintenanceError(
      'backup-failed',
      'interrupted database slimming backup could not be recovered',
      true,
      { cause: error },
    );
  }
}

function cleanupUncommittedArtifacts(paths: MaintenancePaths): boolean {
  const artifacts = [
    paths.work,
    `${paths.work}.vacuum`,
    paths.rollback,
    paths.backupPrevious,
    paths.backupCandidate,
  ].filter((candidate): candidate is string => candidate !== null);
  return artifacts.map((candidate) => removeDatabaseFamily(candidate)).every(Boolean);
}

function removeDatabaseFamily(filePath: string): boolean {
  return [filePath, ...SQLITE_SIDECAR_SUFFIXES.map((suffix) => `${filePath}${suffix}`)]
    .map((candidate) => removeExactFile(candidate))
    .every(Boolean);
}

function removeSidecars(filePath: string): void {
  for (const suffix of SQLITE_SIDECAR_SUFFIXES) removeExactFile(`${filePath}${suffix}`);
}

function removeExactFile(filePath: string): boolean {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.rmSync(filePath, { force: true });
      return !fs.existsSync(filePath);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 3 || !['EBUSY', 'EACCES', 'EPERM'].includes(code ?? '')) {
        return !fs.existsSync(filePath);
      }
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        20 * (attempt + 1),
      );
    }
  }
}

function renameWithRetry(from: string, to: string): void {
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 3 || !['EBUSY', 'EACCES', 'ENOTEMPTY'].includes(code ?? '')) throw error;
      Atomics.wait(
        new Int32Array(new SharedArrayBuffer(4)),
        0,
        0,
        20 * (attempt + 1),
      );
    }
  }
}

function directoryFreeBytes(directory: string): number | null {
  try {
    if (typeof fs.statfsSync !== 'function') return null;
    const stat = fs.statfsSync(directory);
    return stat.bsize * stat.bavail;
  } catch {
    return null;
  }
}

function pathsEqual(left: string, right: string): boolean {
  if (process.platform === 'win32') return left.toLowerCase() === right.toLowerCase();
  return left === right;
}

function directoriesShareVolume(left: string, right: string): boolean {
  if (process.platform === 'win32') {
    return pathsEqual(path.parse(path.resolve(left)).root, path.parse(path.resolve(right)).root);
  }
  try {
    return fs.statSync(left).dev === fs.statSync(right).dev;
  } catch {
    // On platforms/filesystems where device ids are unavailable, a matching
    // volume root is the safest conservative fallback for the common case.
    const leftRoot = path.parse(path.resolve(left)).root;
    const rightRoot = path.parse(path.resolve(right)).root;
    return pathsEqual(leftRoot, rightRoot);
  }
}

function normalizeMaintenanceError(error: unknown): DbSlimmingMaintenanceError {
  if (error instanceof DbSlimmingMaintenanceError) return error;
  return new DbSlimmingMaintenanceError(
    'cleanup-failed',
    error instanceof Error ? error.message : String(error),
    true,
    { cause: error },
  );
}
