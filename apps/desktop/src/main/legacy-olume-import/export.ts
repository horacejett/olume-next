import fs from 'node:fs';
import path from 'node:path';
import { atomicWriteFileSync } from '../utils/atomicWriteFile.js';
import { ImportFailure } from './errors.js';

import { containsPath } from './isolation.js';
/** 只接受主进程 picker 的路径；用真实父目录防止符号链接把导出绕回来源。 */
export function writePreflightReport(
  sourceRoot: string,
  target: string,
  report: string,
  check: () => void,
): void {
  check();
  const source = fs.realpathSync(sourceRoot);
  const parent = fs.realpathSync(path.dirname(target));
  const destination = path.join(parent, path.basename(target));
  if (containsPath(source, destination)) throw new ImportFailure('SOURCE_TARGET_OVERLAP');
  try {
    const stat = fs.lstatSync(destination);
    if (!stat.isFile() || stat.isSymbolicLink()) throw new ImportFailure('PATH_REJECTED');
    if (containsPath(source, fs.realpathSync(destination)))
      throw new ImportFailure('PATH_REJECTED');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  check();
  // 原子替换目录项，避免外部硬链接目标的原地截断波及来源 inode。
  atomicWriteFileSync(destination, report);
}
