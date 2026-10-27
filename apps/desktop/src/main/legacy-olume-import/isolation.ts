import fs from 'node:fs';
import path from 'node:path';
import { ImportFailure } from './errors.js';

export function containsPath(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  );
}
/** 未创建的目标按最近存在的父目录解析，不能为了验证隔离而先创建目录。 */
export function canonicalTarget(target: string): string {
  let cursor = path.resolve(target);
  const missing: string[] = [];
  while (true) {
    try {
      return path.join(fs.realpathSync(cursor), ...missing);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || cursor === path.dirname(cursor))
        throw error;
      missing.unshift(path.basename(cursor));
      cursor = path.dirname(cursor);
    }
  }
}
export function assertSeparateSource(sourceRoot: string, targets: string[]): void {
  const source = fs.realpathSync(sourceRoot);
  for (const target of targets) {
    const canonical = canonicalTarget(target);
    if (containsPath(source, canonical) || containsPath(canonical, source))
      throw new ImportFailure('SOURCE_TARGET_OVERLAP');
  }
}
