import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';

import { createLogger } from '../../logger.js';
import { ensureReady, getRawDb, markRuntimeDbCorrupt } from '../index.js';
import type * as schema from '../schema.js';
import { createDbClientForHandle } from './createDbClientForHandle.js';
import { isSqliteCorruption } from './sqliteCorruption.js';
import { DbErrorBoundary } from './DbErrorBoundary.js';
import type { DbTransport } from './DbTransport.js';
import { UtilityProcessTransport } from './UtilityProcessTransport.js';
import { WorkerThreadTransport } from './WorkerThreadTransport.js';
import { createDrizzleProxy } from './drizzleProxy.js';
import type { DbTxArgsByName, DbTxName, DbTxResultByName } from './tx/types.js';
import type { LocalWorktreeReference } from '../worker/worktreeReferences.js';

export interface DbClient {
  drizzleWithPreSend?(preSend: () => void): DbClient['drizzle'];
  withMaintenanceRead?<T>(operation: (reportCorruption: () => void) => Promise<T>): Promise<T>;
  /** Optional only for legacy transports; callers must preserve on absence. */
  readLocalWorktreeReferences?(): Promise<LocalWorktreeReference[]>;
  query<T = unknown>(sql: string, params?: unknown[]): Promise<T[]>;
  queryOne<T = unknown>(sql: string, params?: unknown[]): Promise<T | undefined>;
  exec(
    sql: string,
    params?: unknown[],
  ): Promise<{ changes: number; lastInsertRowid: number | bigint }>;
  tx<N extends DbTxName>(
    name: N,
    args: DbTxArgsByName[N],
    transferList?: unknown[],
    preSend?: () => void,
  ): Promise<DbTxResultByName[N]>;
  tx<R = unknown>(name: string, args: unknown, transferList?: unknown[], preSend?: () => void): Promise<R>;
  drizzle: BetterSQLite3Database<typeof schema>;
  readonly corruptionError?: Error | null;
  readonly vecAvailable: boolean;
  dispose(): Promise<void>;
}

export type DbTransportKind = 'worker-thread' | 'utility-process';

export interface CreateDbClientOptions {
  transport?: DbTransportKind;
  userId?: string;
  dbPath?: string;
  drizzleDir?: string;
  sqliteVecExtPath?: string;
  nativeBinding?: string;
  betterSqliteModulePath?: string;
  workerScriptPath?: string;
  useInlineWorker?: boolean;
  onCorruption?: (error: Error) => void;
}

export async function createDbClient(opts: CreateDbClientOptions = {}): Promise<DbClient> {
  if (process.env.XDT_DB_INPROC === 'true') {
    return createInprocDbClient(opts);
  }

  const kind = resolveTransportKind(opts.transport);
  const boundary = new DbErrorBoundary({ onCorruption: opts.onCorruption });
  const transportOptions = { ...opts, onCorruption: (error: Error) => boundary.observeError(error) };
  let transport = createTransport(kind, transportOptions);
  let disposed = false;
  let unavailableError: Error | null = null;
  const bindTransportEvents = (): void => {
    if (kind === 'utility-process') return;
    transport.on('log', (event) => {
      const logger = createLogger(event.scope || 'DbClient');
      logger[event.level]('[DbClient] worker event', event.payload);
    });
  };
  bindTransportEvents();

  const rebindTerminationHandler = (): void => {
    if (kind === 'utility-process') return;
    const observedTransport = transport;
    transport.onTerminated((info) => {
      if (disposed || transport !== observedTransport) return;
      const { shouldRestart } = boundary.onWorkerTerminated(info);
      if (shouldRestart && kind === 'worker-thread') {
        transport = createTransport(kind, transportOptions);
        bindTransportEvents();
        rebindTerminationHandler();
      } else {
        unavailableError = new Error('db worker terminated and auto-restart is exhausted');
      }
    });
  };
  rebindTerminationHandler();

  const client: DbClient = {
    withMaintenanceRead: operation => withTransport('maintenanceScan', async () => {
      const reportCorruption = () => {
        if (disposed || boundary.failure) return;
        const error = Object.assign(new Error('database scan detected corruption'), { code: 'SQLITE_CORRUPT' });
        if (transport instanceof WorkerThreadTransport) transport.recordCorruption(error);
        else boundary.observeError(error);
      };
      try {
        return await operation(reportCorruption);
      } catch (error) {
        if (isSqliteCorruption(error)) reportCorruption();
        throw error;
      }
    }),
    readLocalWorktreeReferences: () =>
      withTransport('worktreeReferences', () => transport.send('worktreeReferences')),
    query: (sql, params) =>
      withTransport('query', () => transport.send('query', { sql, params: params ?? [] })),
    queryOne: (sql, params) =>
      withTransport('queryOne', () => transport.send('queryOne', { sql, params: params ?? [] })),
    exec: (sql, params) =>
      withTransport('exec', () => transport.send('exec', { sql, params: params ?? [] })),
    tx: (name: string, args: unknown, transferList?: unknown[], preSend?: () => void) =>
      withTransport('tx', () => transport.send('tx', { name, args }, transferList, preSend)),
    drizzle: createDrizzleProxy(() => transport) as BetterSQLite3Database<typeof schema>,
    get corruptionError() { return boundary.failure; },
    get vecAvailable() {
      return (transport as DbTransport & { isVecAvailable?: boolean }).isVecAvailable ?? false;
    },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      await boundary.wrap('dispose', () => transport.close());
    },
  };

  async function withTransport<T>(opName: string, fn: () => Promise<T>): Promise<T> {
    if (disposed) throw new Error('DbClient is disposed');
    boundary.assertAvailable();
    if (unavailableError) throw unavailableError;
    return boundary.wrap(opName, fn);
  }

  return client;
}

export async function createInprocDbClient(opts: CreateDbClientOptions = {}): Promise<DbClient> {
  if (opts.userId) {
    const ready = await ensureReady(opts.userId);
    if (!ready.ready) {
      throw new Error(`inproc localDb ensureReady failed: ${ready.error.code}: ${ready.error.message}`);
    }
  }

  const db = getRawDb();
  return createDbClientForHandle({
    db,
    nativeBinding: opts.nativeBinding,
    onCorruption: (error) => {
      markRuntimeDbCorrupt(db, error);
      opts.onCorruption?.(error);
    },
  });
}

function resolveTransportKind(explicit?: DbTransportKind): DbTransportKind {
  if (explicit === 'utility-process' || (!explicit && process.env.XDT_DB_TRANSPORT === 'utility-process')) {
    const log = createLogger('DbClient');
    log.warn('utility-process transport not implemented; falling back to worker-thread');
    return 'worker-thread';
  }
  if (explicit) return explicit;
  return 'worker-thread';
}

function createTransport(kind: DbTransportKind, opts: CreateDbClientOptions): DbTransport {
  if (kind === 'utility-process') {
    return new UtilityProcessTransport({ userId: opts.userId });
  }
  return new WorkerThreadTransport({
    userId: opts.userId,
    dbPath: opts.dbPath,
    drizzleDir: opts.drizzleDir,
    sqliteVecExtPath: opts.sqliteVecExtPath,
    nativeBinding: opts.nativeBinding,
    betterSqliteModulePath: opts.betterSqliteModulePath,
    workerScriptPath: opts.workerScriptPath,
    useInlineWorker: opts.useInlineWorker,
    onCorruption: opts.onCorruption,
  });
}
