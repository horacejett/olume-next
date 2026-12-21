// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。保留 POSIX 目录固定，Windows 缺少上游原生依赖时关闭写路径。
import fs from 'node:fs';
import path from 'node:path';

export interface MaintenanceDirectory {
  path: string;
  identity: string;
  close(): void;
}

interface DirectoryOptions {
  createTail?: number;
  parent?: MaintenanceDirectory;
  expectedIdentity?: string;
}

export function openMaintenanceDirectory(directory: string, options: DirectoryOptions = {}): MaintenanceDirectory {
  const { createTail, parent, expectedIdentity } = options;
  if (!path.isAbsolute(directory)) throw Error('Absolute directory required');
  if (process.platform === 'win32') {
    // 当前工作区没有上游 Windows 目录句柄依赖 koffi，拒绝写入，不降级到字符串路径。
    throw new Error('当前环境不支持 Windows 目录固定');
  }
  let absolute = path.resolve(directory);
  if (process.platform === 'darwin' && /^\/(?:var|tmp|etc)(?:\/|$)/.test(absolute)) absolute = '/private' + absolute;
  const volume = path.parse(absolute).root;
  const segments = absolute.slice(volume.length).split(path.sep).filter(Boolean);
  const fds: number[] = [];
  const close = () => { for (const fd of fds.splice(0).reverse()) fs.closeSync(fd); };
  let anchor = parent?.path ?? volume;
  let identity = '';
  try {
    for (const [i, segment] of segments.entries()) {
      const name = path.join(anchor, segment);
      let entry: fs.BigIntStats;
      try {
        entry = fs.lstatSync(name, { bigint: true });
      } catch (error) {
        if (createTail === undefined || i < segments.length - createTail || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        try { fs.mkdirSync(name, { mode: 0o700 }); }
        catch (mkdirError) { if ((mkdirError as NodeJS.ErrnoException).code !== 'EEXIST') throw mkdirError; }
        entry = fs.lstatSync(name, { bigint: true });
      }
      if (!entry.isDirectory() || !entry.ino) throw Error('Directory is redirected');
      const flags = fs.constants.O_NOFOLLOW | fs.constants.O_DIRECTORY;
      const fd = fs.openSync(name, fs.constants.O_RDONLY | flags);
      fds.push(fd);
      const stat = fs.fstatSync(fd, { bigint: true });
      if (!stat.isDirectory() || stat.dev !== entry.dev || stat.ino !== entry.ino) throw Error('Directory changed');
      identity = stat.dev + ':' + stat.ino;
      anchor = process.platform === 'darwin' ? `/.vol/${stat.dev}/${stat.ino}` : `/proc/self/fd/${fd}`;
      const live = fs.statSync(anchor, { bigint: true });
      if (live.dev !== stat.dev || live.ino !== stat.ino) throw Error('Directory changed');
    }
    if (!identity) {
      const stat = fs.statSync(volume, { bigint: true });
      identity = stat.dev + ':' + stat.ino;
    }
    return { path: anchor, identity, close };
  } catch (error) { close(); throw error; }
}
