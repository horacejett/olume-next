import fs from 'node:fs';

import { createIpcError } from '../../shared/ipc-errors.js';

/** 主进程授权与只读子进程开库使用同一个文件身份，不能只看路径。 */
export function databaseIdentity(path: string): string {
  try {
    const stat = fs.statSync(path, { bigint: true });
    if (stat.isFile()) return `${stat.dev}:${stat.ino}`;
  } catch {
    // 文件被移走或不可读时不暴露原路径。
  }
  throw createIpcError('PRECONDITION_FAILED', 'database path is unavailable');
}

export function assertScanSource(path: string, expectedIdentity?: string): void {
  if (expectedIdentity !== undefined && databaseIdentity(path) !== expectedIdentity) {
    throw createIpcError('PRECONDITION_FAILED', 'database changed during maintenance request');
  }
}
