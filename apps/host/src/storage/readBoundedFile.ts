// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。只移植同步读取且核对句柄状态的路径。
import fs from 'node:fs';
import path from 'node:path';

export interface ReadBoundedFileOptions {
  noFollowFlag?: number | null;
  containWithin?: string;
  attestOpenFile?: (fd: number) => Promise<boolean>;
  nonBlocking?: boolean;
  rejectHardLinks?: boolean;
  verifyContentStability?: boolean;
  maxBytesForPrefix?: (prefix: Buffer) => number;
}

type ReadBoundedFileNoFollowSyncOptions = Pick<
  ReadBoundedFileOptions,
  'noFollowFlag' | 'containWithin'
> & {
  acquireBuffer?: (size: number) => Buffer;
};

export interface BoundedFileRead {
  bytes: Buffer;
  stat: fs.BigIntStats;
  expectedSize: number;
}

function normalizeRealPathForComparison(realPath: string): string {
  if (process.platform !== 'win32') return realPath;
  return realPath.replace(/^([A-Z]):/, (_, drive: string) => `${drive.toLowerCase()}:`);
}

export function isRealPathWithinRoot(realFilePath: string, realRoot: string): boolean {
  const comparableFilePath = normalizeRealPathForComparison(realFilePath);
  const comparableRoot = normalizeRealPathForComparison(realRoot);
  if (comparableFilePath === comparableRoot) return true;
  const rootWithSep = comparableRoot.endsWith(path.sep)
    ? comparableRoot
    : `${comparableRoot}${path.sep}`;
  return comparableFilePath.startsWith(rootWithSep);
}

function sameInode(a: fs.BigIntStats, b: fs.BigIntStats): boolean {
  if (a.dev === 0n || a.ino === 0n || b.dev === 0n || b.ino === 0n) return false;
  return a.dev === b.dev && a.ino === b.ino;
}

function sameStableFileState(before: fs.BigIntStats, after: fs.BigIntStats): boolean {
  if (!after.isFile()) return false;
  if (before.dev !== 0n && before.ino !== 0n && after.dev !== 0n && after.ino !== 0n) {
    return sameHandleVersion(before, after);
  }
  return (
    before.mode === after.mode &&
    before.size === after.size &&
    before.mtimeNs === after.mtimeNs &&
    before.ctimeNs === after.ctimeNs
  );
}

function changedWhileReadingError(): NodeJS.ErrnoException {
  const error = new Error('source file changed while being read') as NodeJS.ErrnoException;
  error.code = 'EIO';
  return error;
}

function sameHandleVersion(a: fs.BigIntStats, b: fs.BigIntStats): boolean {
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.mode === b.mode &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

function verifyStillWithinRootSync(
  handleStat: fs.BigIntStats,
  filePath: string,
  realRoot: string,
): boolean {
  try {
    const [pathStat, realFilePath] = [
      fs.statSync(filePath, { bigint: true }),
      fs.realpathSync(filePath),
    ];
    if (!sameInode(pathStat, handleStat)) return false;
    return isRealPathWithinRoot(realFilePath, realRoot);
  } catch {
    return false;
  }
}

export function readBoundedFileNoFollowSyncWithStat(
  filePath: string,
  maxBytes: number,
  options?: ReadBoundedFileNoFollowSyncOptions,
): BoundedFileRead | null {
  const noFollow =
    options?.noFollowFlag !== undefined ? options.noFollowFlag : (fs.constants.O_NOFOLLOW ?? null);
  const fd = fs.openSync(
    filePath,
    fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0) | (noFollow ?? 0),
  );
  try {
    const stat = fs.fstatSync(fd, { bigint: true });
    if (!stat.isFile() || Number(stat.size) > maxBytes) return null;
    if (noFollow === null) {
      let linkStat: fs.BigIntStats;
      try {
        linkStat = fs.lstatSync(filePath, { bigint: true });
      } catch {
        return null;
      }
      if (linkStat.isSymbolicLink()) return null;
      if (!sameInode(linkStat, stat)) return null;
    }
    if (options?.containWithin !== undefined) {
      if (!verifyStillWithinRootSync(stat, filePath, options.containWithin)) return null;
    }
    const size = Number(stat.size);
    const acquired = options?.acquireBuffer?.(size);
    const buffer = acquired && acquired.byteLength >= size ? acquired : Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const bytesRead = fs.readSync(fd, buffer, offset, size - offset, offset);
      if (bytesRead === 0) throw changedWhileReadingError();
      offset += bytesRead;
    }
    const after = fs.fstatSync(fd, { bigint: true });
    if (offset !== size || !sameStableFileState(stat, after)) {
      throw changedWhileReadingError();
    }
    if (options?.containWithin !== undefined) {
      if (!verifyStillWithinRootSync(after, filePath, options.containWithin)) {
        throw changedWhileReadingError();
      }
    }
    return { bytes: buffer.subarray(0, offset), stat: after, expectedSize: size };
  } finally {
    fs.closeSync(fd);
  }
}
