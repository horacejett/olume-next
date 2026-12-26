import fs from 'node:fs';
import path from 'node:path';

export function captureDirectory(directory: string) {
  let anchor = path.resolve(directory);
  let stat: fs.BigIntStats;
  for (;;) {
    try { stat = fs.statSync(anchor, { bigint: true }); break; }
    catch (error) {
      const parent = path.dirname(anchor);
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === anchor) throw error;
      anchor = parent;
    }
  }
  if (!stat.isDirectory() || !stat.ino) throw new Error('Invalid directory');
  const canonical = fs.realpathSync.native(anchor);
  const physical = path.join(canonical, path.relative(anchor, path.resolve(directory)));
  const check = () => {
    const now = fs.statSync(anchor, { bigint: true });
    if (now.dev !== stat.dev || now.ino !== stat.ino || path.relative(canonical, fs.realpathSync.native(anchor)))
      throw new Error('Directory changed');
    let cursor = anchor;
    for (const part of path.relative(anchor, directory).split(path.sep).filter(Boolean)) {
      cursor = path.join(cursor, part);
      const entry = fs.lstatSync(cursor, { bigint: true, throwIfNoEntry: false });
      if (!entry) break;
      if (!entry.isDirectory()) throw new Error('Directory changed');
    }
  };
  return { physical, check };
}
