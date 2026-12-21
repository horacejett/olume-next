import { fork, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBackgroundLauncher } from './background.js';
import { identity } from '../agent/wave4/databaseScanGrants.js';
import { lifecycleFiles, lifecycleProfile, lifecycleScope, observerPath } from './lifecycle-files.js';

// 目录只能由本进程新建，不能指定或复用用户路径。只有创建者清理目录。
function newHome() {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-test-home-')));
  const root = identity(home, true);
  function cleanup() {
    if (identity(home, true) === root) fs.rmSync(home, { recursive: true, force: true });
  }
  return { home, cleanup };
}

// 不继承凭据、代理、NODE_OPTIONS 或产品资料路径覆盖。
export function isolatedEnvironment(home: string, scope?: string, resident = false) {
  return {
    SystemRoot: process.env.SystemRoot, HOME: home, USERPROFILE: home,
    APPDATA: home, LOCALAPPDATA: home, TMPDIR: home, TMP: home, TEMP: home,
    CODEX_HOME: path.join(home, '.codex'), TSX_DISABLE_CACHE: '1', OLUME_STORAGE_PROBE: '1', ELECTRON_SKIP_BINARY_DOWNLOAD: '1',
    OLUME_TEST_SCOPE: scope, OLUME_RESIDENT: resident ? '1' : undefined,
  };
}

function launch(home: string, scope?: string, resident = false) {
  const child = fork(new URL('../main.ts', import.meta.url), [], {
    cwd: home, execArgv: ['--import', import.meta.resolve('tsx')],
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    env: isolatedEnvironment(home, scope, resident),
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    let failure: Error | undefined;
    child.on('error', error => {
      if (child.pid === undefined) reject(error);
      else failure = error;
    });
    // 父端主动断开 IPC 时 Node 可能只发出 exit。
    child.once('exit', (code, signal) => failure ? reject(failure) : resolve({ code, signal }));
  });
  return { child, exited };
}

export function launchStorageProbe() {
  const { home, cleanup } = newHome();
  try {
    const { child, exited } = launch(home);
    const closed = exited.then(({ code, signal }) => {
      if (code !== 0 || signal) throw new Error('隔离 Host 异常退出');
    }).finally(cleanup);
    return { child, closed, home };
  } catch (error) {
    cleanup();
    throw error;
  }
}

// 生命周期测试允许同一父进程反复启动真实 Host，只传递目录及空文件的实体标识。
export function createLifecycleSandbox() {
  const { home, cleanup } = newHome();
  const profile = lifecycleProfile(home);
  try {
    fs.mkdirSync(profile, { mode: 0o700 });
    const files = [...lifecycleFiles(profile), observerPath(profile)];
    for (const file of files) fs.closeSync(fs.openSync(file, 'wx', 0o600));
    const scope = lifecycleScope(home);
    const children = new Map<ChildProcess, Promise<unknown>>();
    let disposed = false;
    function start(resident: boolean) {
      if (disposed || lifecycleScope(home) !== scope) throw new Error('隔离目录已关闭或更换');
      const { child, exited } = launch(home, scope, resident);
      children.set(child, exited);
      const remove = () => children.delete(child);
      exited.then(remove, remove);
      return { child, exited };
    }
    return {
      profile,
      start: () => start(false),
      ensureResident: createBackgroundLauncher(() => start(true)),
      async dispose() {
        if (disposed) return;
        disposed = true;
        for (const child of children.keys()) if (child.connected) child.disconnect();
        await Promise.allSettled(children.values());
        cleanup();
      },
    };
  } catch (error) {
    cleanup();
    throw error;
  }
}
