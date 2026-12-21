import { drizzle } from 'drizzle-orm/better-sqlite3';
import { DbErrorBoundary } from './DbErrorBoundary.js';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import Database from 'better-sqlite3';

import * as schema from '../schema.js';
import { isSqliteVecAvailable } from '../sqliteVecLoader.js';
import type { DbClient } from './DbClient.js';
import { tx as runInprocTx } from '../worker/opHandlers/tx.js';
import type { LocalWorktreeReference } from '../worker/worktreeReferences.js';
import { readLocalWorktreeReferences } from '../worker/worktreeReferences.js';

export interface DbHandleClientDeps {
  db: Database.Database;
  dispose?: () => Promise<void>;
  nativeBinding?: string;
  onCorruption?: (error: Error) => void;
}

export function createDbClientForHandle(deps: DbHandleClientDeps): DbClient {
  let disposed = false;
  const boundary = new DbErrorBoundary({ onCorruption: deps.onCorruption });
  // Drizzle 可能已缓存语句。每次实际使用句柄时都要过同一个损坏检查。
  const guarded = new WeakMap<object, object>();
  const run = <T>(fn: () => T): T => {
    if (disposed) throw new Error('DbClient is disposed');
    boundary.assertAvailable();
    try { return fn(); } catch (error) { boundary.observeError(error); throw error; }
  };
  function guard<T extends object>(value: T): T {
    const existing = guarded.get(value);
    if (existing) return existing as T;
    const facade = typeof value === 'function' ? function () {} : Object.create(Object.getPrototypeOf(value));
    const proxy = new Proxy(facade, {
      get(_target, prop) {
        const member = Reflect.get(value, prop, value);
        if (prop === 'database' && member && typeof member === 'object') return guard(member);
        if (typeof member !== 'function') return member;
        if (typeof value === 'function') return guard(member);
        return (...args: unknown[]) => run(() => {
          if (prop === 'transaction' && typeof args[0] === 'function') {
            const callback = args[0] as (...values: unknown[]) => unknown;
            args = [(...values: unknown[]) => {
              const result = callback(...values);
              boundary.assertAvailable();
              return result;
            }, ...args.slice(1)];
          }
          const result = Reflect.apply(member, value, args);
          return result === value || prop === 'prepare' || prop === 'transaction' || prop === 'iterate'
            ? guard(result) : result;
        });
      },
      apply(_target, receiver, args) {
        return run(() => Reflect.apply(value as unknown as (...args: unknown[]) => unknown, receiver, args));
      },
    }) as T;
    guarded.set(value, proxy);
    return proxy;
  }
  let guardedDrizzle: BetterSQLite3Database<typeof schema> | undefined;
  return {
    withMaintenanceRead: operation => run(() => boundary.wrap('maintenanceScan', () => operation(() => {
      if (!disposed) boundary.observeError(Object.assign(new Error('database scan detected corruption'), { code: 'SQLITE_CORRUPT' }));
    }))),
    readLocalWorktreeReferences: async (): Promise<LocalWorktreeReference[]> =>
      run(() => readLocalWorktreeReferences(guard(deps.db), Database, deps.nativeBinding)),
    query: async <T = unknown>(sql: string, params: unknown[] = []) =>
      run(() => guard(deps.db).prepare(sql).all(...params) as T[]),
    queryOne: async <T = unknown>(sql: string, params: unknown[] = []) =>
      run(() => guard(deps.db).prepare(sql).get(...params) as T | undefined),
    exec: async (sql, params = []) => run(() => guard(deps.db).prepare(sql).run(...params)),
    tx: (async (name: string, args: unknown, _transferList?: unknown[], preSend?: () => void) =>
      run(() => {
        preSend?.();
        return runInprocTx(guard(deps.db), { name, args });
      })) as DbClient['tx'],
    get drizzle() {
      guardedDrizzle ??= drizzle(guard(deps.db), { schema });
      return guardedDrizzle;
    },
    get corruptionError() { return boundary.failure; },
    get vecAvailable() {
      return isSqliteVecAvailable();
    },
    dispose: async () => {
      if (disposed) return;
      disposed = true;
      await deps.dispose?.();
    },
  };
}
