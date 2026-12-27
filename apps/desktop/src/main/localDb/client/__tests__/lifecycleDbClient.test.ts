import { describe, expect, it, vi } from 'vitest';

import type { DbClient } from '../DbClient.js';
import { createOwnerEnsureCoordinator } from '../../ipc/ownerEnsureCoordinator.js';
import { retainDbClient } from '../pendingOperations.js';
import {
  createLifecycleDbClientManager,
  type LifecycleDbClientLog,
} from '../lifecycleDbClient.js';

describe('lifecycle DbClient manager', () => {
  it.each(['worker', 'fallback'])('only notifies the active owner generation for %s corruption', async mode => {
    const callbacks: Array<() => void> = [];
    const report = vi.fn();
    const currentGenerationReport = vi.fn();
    const create = (options?: { onCorruption?: (error: Error) => void }) => {
      callbacks.push(() => options?.onCorruption?.(Object.assign(new Error('corrupt'), { code: 'SQLITE_CORRUPT' })));
      return Promise.resolve(makeClient(mode));
    };
    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => 'synthetic.db',
      createWorkerClient: mode === 'worker' ? create : vi.fn().mockRejectedValue(new Error('worker unavailable')),
      createInprocClient: create, setCurrentDbClient: vi.fn(), clearCurrentDbClient: vi.fn(), log: makeLog(),
    });
    await manager.ensure('owner-a', { onCorruption: report });
    callbacks[0]();
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ code: 'SQLITE_CORRUPT' }));
    await manager.ensure('owner-a', { onCorruption: currentGenerationReport });
    report.mockClear();
    callbacks[0]();
    expect(report).not.toHaveBeenCalled();
    expect(currentGenerationReport).toHaveBeenCalledOnce();
    await manager.ensure('owner-b', { onCorruption: report });
    callbacks[0]();
    expect(report).not.toHaveBeenCalled();
    expect(currentGenerationReport).toHaveBeenCalledOnce();
    await manager.dispose('test-end');
    callbacks[1]();
    expect(report).not.toHaveBeenCalled();
  });

  // #19556 集成：健康连接的复用测试未覆盖同账号副窗口在损坏后重开主库。
  it('同账号损坏后拦住副窗口和复用，其他账号及重启后的新连接仍能就绪', async () => {
    const workerA = makeClient('worker-a');
    const workerB = makeClient('worker-b');
    const restarted = makeClient('new-worker-a');
    const createWorkerClient = vi.fn()
      .mockResolvedValueOnce(workerA)
      .mockResolvedValueOnce(workerB)
      .mockResolvedValueOnce(restarted);
    let owner = 'a';
    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => `${owner}.db`,
      createWorkerClient,
      createInprocClient: vi.fn(),
      setCurrentDbClient: vi.fn(),
      clearCurrentDbClient: vi.fn(),
      log: makeLog(),
    });
    const openMain = vi.fn(async () => ({ ready: true as const }));
    const discardReadyOwner = vi.fn();
    const beforeEnsureReady = vi.fn();
    const run = createOwnerEnsureCoordinator({
      isOwnerCurrent: id => id === owner,
      prepareForEnsure: manager.prepareForEnsure,
      beforeEnsureReady,
      ensureReady: openMain,
      onReady: async id => { await manager.ensure(id, {}); },
      discardReadyOwner,
    });
    await expect(run('a')).resolves.toEqual({ ready: true });
    const damaged = Object.assign(new Error('private-owner-a.db'), { code: 'SQLITE_CORRUPT' });
    beforeEnsureReady.mockImplementationOnce(async () => {
      await Promise.resolve();
      Object.assign(workerA, { corruptionError: damaged });
    });
    await expect(run('a')).rejects.toMatchObject({ code: 'DB_TRANSPORT_NOT_SENT' });
    await expect(run('a')).rejects.toMatchObject({
      code: 'DB_TRANSPORT_NOT_SENT',
      message: expect.not.stringContaining(damaged.message),
    });
    await expect(manager.ensure('a', {})).rejects.toMatchObject({ code: 'DB_TRANSPORT_NOT_SENT' });
    expect(beforeEnsureReady).toHaveBeenCalledTimes(2);
    expect(openMain).toHaveBeenCalledOnce();
    expect(discardReadyOwner).not.toHaveBeenCalled();
    expect(createWorkerClient).toHaveBeenCalledOnce();
    expect(workerA.dispose).not.toHaveBeenCalled();
    owner = 'b';
    await expect(run('b')).resolves.toEqual({ ready: true });
    expect(workerA.dispose).toHaveBeenCalledOnce();
    await manager.dispose('quit');
    owner = 'a';
    await expect(run('a')).resolves.toEqual({ ready: true });
    expect(restarted.query).toHaveBeenCalledOnce();
  });

  it.each(['worker', 'inproc-fallback'])('keeps the outgoing %s database open until all paid operations settle', async mode => {
    const worker = makeClient('worker');
    const fallback = makeClient('fallback');
    if (mode === 'inproc-fallback') worker.query.mockRejectedValueOnce(new Error('worker unavailable'));
    const clearCurrent = vi.fn();
    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => '/tmp/owner-a.db',
      createWorkerClient: vi.fn(async () => worker),
      createInprocClient: vi.fn(async () => fallback),
      setCurrentDbClient: vi.fn(),
      clearCurrentDbClient: clearCurrent,
      log: makeLog(),
    });
    await manager.ensure('owner-a', {});
    const client = mode === 'worker' ? worker : fallback;
    const first = retainDbClient(client);
    const second = retainDbClient(client);
    const disposing = manager.dispose('user-switch');
    expect(clearCurrent).toHaveBeenCalledWith(client);
    await Promise.resolve();
    expect(client.dispose).not.toHaveBeenCalled();
    first();
    first();
    await Promise.resolve();
    expect(client.dispose).not.toHaveBeenCalled();
    second();
    await disposing;
    expect(client.dispose).toHaveBeenCalledOnce();
  });

  it('确认损坏后不通过进程内回退绕开保护', async () => {
    const worker = makeClient('worker');
    const corrupt = Object.assign(new Error('database damaged'), { code: 'SQLITE_CORRUPT_INDEX' });
    worker.query.mockRejectedValueOnce(corrupt);
    const fallback = vi.fn(async () => makeClient('fallback'));
    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => '/tmp/owner-a.db',
      createWorkerClient: async () => worker,
      createInprocClient: fallback,
      setCurrentDbClient: vi.fn(),
      clearCurrentDbClient: vi.fn(),
      log: makeLog(),
    });
    await expect(manager.ensure('owner-a', {})).rejects.toBe(corrupt);
    expect(fallback).not.toHaveBeenCalled();
    expect(worker.dispose).toHaveBeenCalledOnce();
  });

  it('keeps main db active and installs inproc fallback when worker smoke fails', async () => {
    const worker = makeClient('worker');
    const fallback = makeClient('fallback');
    worker.query.mockRejectedValueOnce(new Error('missing worker bundle'));
    const log = makeLog();
    const setCurrent = vi.fn();

    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => 'C:/Users/test/xdt-maker.db',
      createWorkerClient: vi.fn(async () => worker),
      createInprocClient: vi.fn(async () => fallback),
      setCurrentDbClient: setCurrent,
      clearCurrentDbClient: vi.fn(),
      log,
    });

    const result = await manager.ensure('user-1', {
      drizzleDir: 'C:/repo/apps/desktop/drizzle',
    });

    expect(result).toEqual({
      mode: 'inproc-fallback',
      shouldReleaseMainDb: false,
    });
    expect(worker.dispose).toHaveBeenCalledTimes(1);
    expect(setCurrent).toHaveBeenCalledWith(fallback, 'user-1');
    expect(log.error).toHaveBeenCalledWith(
      '[DbClient] worker smoke failed; main localDb path remains active',
      expect.objectContaining({ userId: 'user-1' }),
    );
    expect(log.warn).toHaveBeenCalledWith(
      '[DbClient] inproc fallback active after worker takeover failed',
      expect.objectContaining({ userId: 'user-1' }),
    );
  });

  it('releases main db only after worker smoke succeeds', async () => {
    const worker = makeClient('worker');
    worker.query.mockResolvedValueOnce([{ c: 7 }]);
    const setCurrent = vi.fn();

    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => 'C:/Users/test/xdt-maker.db',
      createWorkerClient: vi.fn(async () => worker),
      createInprocClient: vi.fn(),
      setCurrentDbClient: setCurrent,
      clearCurrentDbClient: vi.fn(),
      log: makeLog(),
    });

    const result = await manager.ensure('user-1', {
      drizzleDir: 'C:/repo/apps/desktop/drizzle',
    });

    expect(result).toEqual({
      mode: 'worker',
      shouldReleaseMainDb: true,
    });
    expect(setCurrent).toHaveBeenCalledWith(worker, 'user-1');
  });

  it('releases a reopened main db when a worker client re-enters for the same user', async () => {
    const worker = makeClient('worker');
    worker.query.mockResolvedValueOnce([{ c: 7 }]);
    const createWorkerClient = vi.fn(async () => worker);

    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => 'C:/Users/test/xdt-maker.db',
      createWorkerClient,
      createInprocClient: vi.fn(),
      setCurrentDbClient: vi.fn(),
      clearCurrentDbClient: vi.fn(),
      log: makeLog(),
    });

    await expect(manager.ensure('user-1', {
      drizzleDir: 'C:/repo/apps/desktop/drizzle',
    })).resolves.toEqual({
      mode: 'worker',
      shouldReleaseMainDb: true,
    });
    await expect(manager.ensure('user-1', {
      drizzleDir: 'C:/repo/apps/desktop/drizzle',
    })).resolves.toEqual({
      mode: 'unchanged',
      shouldReleaseMainDb: true,
    });
    expect(createWorkerClient).toHaveBeenCalledTimes(1);
  });

  it('keeps main db active when an inproc fallback re-enters for the same user', async () => {
    const worker = makeClient('worker');
    const fallback = makeClient('fallback');
    worker.query.mockRejectedValueOnce(new Error('missing worker bundle'));
    const createWorkerClient = vi.fn(async () => worker);

    const manager = createLifecycleDbClientManager({
      getCurrentDbPath: () => 'C:/Users/test/xdt-maker.db',
      createWorkerClient,
      createInprocClient: vi.fn(async () => fallback),
      setCurrentDbClient: vi.fn(),
      clearCurrentDbClient: vi.fn(),
      log: makeLog(),
    });

    await expect(manager.ensure('user-1', {
      drizzleDir: 'C:/repo/apps/desktop/drizzle',
    })).resolves.toEqual({
      mode: 'inproc-fallback',
      shouldReleaseMainDb: false,
    });
    await expect(manager.ensure('user-1', {
      drizzleDir: 'C:/repo/apps/desktop/drizzle',
    })).resolves.toEqual({
      mode: 'unchanged',
      shouldReleaseMainDb: false,
    });
    expect(createWorkerClient).toHaveBeenCalledTimes(1);
  });
});

function makeClient(label: string): DbClient & {
  query: ReturnType<typeof vi.fn>;
  dispose: ReturnType<typeof vi.fn>;
} {
  return {
    query: vi.fn(async () => [{ label }]),
    queryOne: vi.fn(),
    exec: vi.fn(),
    tx: vi.fn(),
    drizzle: {} as DbClient['drizzle'],
    vecAvailable: false,
    dispose: vi.fn(),
  } as DbClient & {
    query: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  };
}

function makeLog(): LifecycleDbClientLog {
  return {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };
}
