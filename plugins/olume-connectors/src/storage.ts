import { createHash } from 'node:crypto';
import { lstat, mkdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { lock } from 'proper-lockfile';
import { ConnectorError } from './service.js';

// 宿主为 owner × plugin 保管密钥。业务请求不能选择目录或指定其他账号。
export function workspaceDirectory(key?: string): string | undefined {
  if (!key || !/^[a-f0-9]{64}$/.test(key)) return undefined;
  const account = createHash('sha256').update('olume-connectors/1/' + key).digest('hex');
  return join(homedir(), '.olume-connectors', account);
}

export async function lockWorkspace(directory: string) {
  for (const path of [join(directory, '..'), directory]) {
    try {
      await mkdir(path, { mode: 0o700 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }
    const info = await lstat(path);
    if (!info.isDirectory() || (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077) !== 0))) {
      throw new ConnectorError('UNSAFE_STORAGE', '连接器数据目录权限异常。');
    }
  }
  try {
    return await lock(directory, { realpath: true, stale: 15000, retries: { retries: 3, minTimeout: 500 } });
  } catch {
    throw new ConnectorError('WORKSPACE_BUSY', '连接器已在其他窗口运行，请稍后重试。');
  }
}
