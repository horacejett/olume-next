import { fork } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { identity } from '../agent/wave4/databaseScanGrants.js';

// 子进程使用独立 HOME 和临时目录，不继承凭据、代理、NODE_OPTIONS 或运行时路径覆盖。
export function launchStorageProbe() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-test-home-')));
  const root = identity(home, true);
  const cleanup = () => {
    if (identity(home, true) === root) fs.rmSync(home, { recursive: true, force: true });
  };
  try {
    const child = fork(new URL('../main.ts', import.meta.url), [], {
      cwd: home, execArgv: ['--import', import.meta.resolve('tsx')],
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: {
        SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
        APPDATA: home, LOCALAPPDATA: home, TMPDIR: home, TMP: home, TEMP: home,
        CODEX_HOME: path.join(home, '.codex'), TSX_DISABLE_CACHE: '1', OLUME_STORAGE_PROBE: '1',
      },
    });
    const closed = new Promise<void>((resolve, reject) => {
      let failure: Error | undefined;
      function finish(error?: Error) {
        try { cleanup(); } catch (cause) { reject(cause); return; }
        if (error) reject(error);
        else resolve();
      }
      child.on('error', error => {
        if (child.pid === undefined) finish(error);
        else failure = error;
      });
      // 没有待消费的输出流。父端主动断开 IPC 时 Node 可能只发出 exit。
      child.once('exit', (code, signal) => {
        if (code !== 0 || signal) failure ??= new Error('隔离 Host 异常退出');
        finish(failure);
      });
    });
    return { child, closed, home };
  } catch (error) {
    cleanup();
    throw error;
  }
}
