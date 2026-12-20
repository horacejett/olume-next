// OLUME 修改自 Cindy v0.1.192（Apache-2.0），仅保留单一临时 owner 的只读预览，禁用文档授权和写入。
import { lstatSync, realpathSync } from 'node:fs';
import { requireObject } from '../../../../desktop/src/main/utils/ipcValidate.js';
import { createIpcError } from '../../../../desktop/src/shared/ipc-errors.js';
import {
  archiveCutoffForAge, validateArchiveAge, validateIncludeActiveTasks,
} from '../../../../desktop/src/main/localDb/dbSlimmingScanCore.js';
import { runHostDatabaseScan } from './databaseScanCore.js';

function changed(): never {
  throw createIpcError('PRECONDITION_FAILED', '原始数据库预览已失效');
}

export function identity(file: string, directory = false): string {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.ino || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)
      || realpathSync.native(file) !== file) changed();
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}

interface PreviewScope {
  profile: string;
  file: string;
  assertOwnerCurrent(): void;
}

// 一个进程只服务启动时创建的临时 owner。没有文档授权、重启和清理写入端口。
export function createDatabasePreview({ profile, file, assertOwnerCurrent }: PreviewScope) {
  const root = identity(profile, true);
  const physical = identity(file);
  const lifetime = new AbortController();
  const pending = new Set<Promise<void>>();
  let corrupt = false;

  function close() {
    lifetime.abort();
  }

  function current() {
    try {
      if (corrupt || lifetime.signal.aborted || identity(profile, true) !== root || identity(file) !== physical) changed();
      assertOwnerCurrent();
    } catch {
      close();
      changed();
    }
  }

  async function scan(value: unknown) {
    current();
    const input = requireObject(value);
    if (Array.isArray(input) || !Object.hasOwn(input, 'archiveAgeMonths') ||
        Object.keys(input).some(key => key !== 'archiveAgeMonths' && key !== 'includeActiveTasks')) {
      throw createIpcError('INVALID_PARAMS', '数据库扫描参数无效');
    }
    const age = validateArchiveAge(input.archiveAgeMonths);
    const includeActiveTasks = validateIncludeActiveTasks(
      Object.hasOwn(input, 'includeActiveTasks') ? input.includeActiveTasks : undefined,
    );
    const archivedBeforeMs = archiveCutoffForAge(Date.now(), age);
    const task = Promise.withResolvers<void>();
    pending.add(task.promise);
    try {
      const result = await runHostDatabaseScan(
        { dbFilePath: file, archivedBeforeMs, includeActiveTasks }, physical, lifetime.signal, current,
        // 让当前读取先返回数据库错误，再拒绝后续请求，避免把损坏误报为取消。
        () => { current(); corrupt = true; },
      );
      current();
      return result;
    } finally {
      pending.delete(task.promise);
      task.resolve();
    }
  }

  return {
    scan, close,
    get pendingCount() { return pending.size; },
    get corrupt() { return corrupt; },
    async drain() {
      close();
      await Promise.allSettled(pending);
    },
  };
}
