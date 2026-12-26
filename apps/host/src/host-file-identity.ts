// 从 databaseScanGrants 提取，桌面也能核验文件实体，无需加载数据库扫描模块。
import { lstatSync, realpathSync } from 'node:fs';
import { createIpcError } from '../../desktop/src/shared/ipc-errors.js';

export function identity(file: string, directory = false): string {
  const stat = lstatSync(file, { bigint: true });
  if (!stat.ino || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1n)
      || realpathSync.native(file) !== file) {
    throw createIpcError('PRECONDITION_FAILED', '原始数据库预览已失效');
  }
  return [stat.dev, stat.ino, stat.birthtimeNs].join('/');
}
