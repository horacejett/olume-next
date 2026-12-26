// OLUME 受控启动。沿用隔离 Host 的目录与进程租约，父子进程只通过 fd 3 交接身份。
import { spawn, type ChildProcess } from 'node:child_process';
import { accessSync, constants, lstatSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import { fileURLToPath } from 'node:url';
import type { StartupResumeConfirmation } from '../../desktop/src/main/host-delegation.js';
import { identity } from './host-file-identity.js';
import type { createDetachedSandbox } from './test-support/detached.js';
import { isolatedEnvironment } from './test-support/launch.js';

function spawnDesktop(home: string, root: string): ChildProcess {
  if (process.platform !== 'darwin') throw new Error('隔离桌面目前仅支持 macOS');
  const electron = join(dirname(fileURLToPath(import.meta.resolve('electron'))), 'dist/Electron.app/Contents/MacOS/Electron');
  const app = fileURLToPath(new URL('../../desktop/', import.meta.url));
  for (const file of ['build/index.js', 'build/hostClientPreload.js', 'renderer/main_window/index.html']) {
    if (!lstatSync(join(app, '.vite', file), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('缺少隔离桌面构建产物，请先构建桌面端');
    }
  }
  accessSync(electron, constants.X_OK);
  return spawn(electron, [
    app, '--olume-host-client', '--user-data-dir=' + root,
    '--use-mock-keychain', '--disable-background-networking', '--disable-component-update',
  ], {
    cwd: home, stdio: ['ignore', 'ignore', 'inherit', 'pipe'],
    env: {
      ...isolatedEnvironment(home), XDT_ISOLATED: '1', XDT_SCHEDULER_PASSIVE: '1',
      XDT_USER_DATA_DIR: root, OLUME_HOST_CLIENT: '1', OLUME_CONTROLLER_PID: String(process.pid),
    },
  });
}

function supervise(child: ChildProcess, hello: { allowQueueEdits: boolean }, signal: AbortSignal, timeoutMs: number) {
  const pipe = child.stdio[3];
  const ready = Promise.withResolvers<void>();
  const closed = Promise.withResolvers<void>();
  let state: 'opening' | 'connected' | 'offline' | 'closing' | 'closed' = 'opening';
  let force: NodeJS.Timeout | undefined;
  const timer = setTimeout(() => fail('隔离桌面启动超时'), timeoutMs);
  const abort = () => fail('已取消隔离桌面启动');
  signal.addEventListener('abort', abort, { once: true });

  function send(line: string) {
    if (pipe instanceof Duplex && pipe.writable) pipe.write(line + '\n');
  }
  function close() {
    if (state !== 'closed' && state !== 'closing') {
      state = 'closing';
      send('close');
      force = setTimeout(() => {
        // 只终止由本次 spawn 返回且仍在运行的子进程，不使用消息中的 PID。
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      }, 4000);
    }
    return closed.promise;
  }
  function fail(message: string) {
    ready.reject(new Error(message));
    void close();
  }
  function finish() {
    state = 'closed';
    clearTimeout(timer);
    clearTimeout(force);
    signal.removeEventListener('abort', abort);
    ready.reject(new Error('隔离桌面在就绪前退出'));
    closed.resolve();
  }
  function offline() {
    if (state === 'opening') fail('独立 Host 已断开');
    else if (state === 'connected') {
      state = 'offline';
      send('offline');
    }
  }

  child.on('error', () => fail('隔离桌面进程异常'));
  child.once('close', finish);
  if (pipe instanceof Duplex) {
    let buffer = '';
    pipe.on('error', () => fail('隔离桌面控制通道失效'));
    pipe.once('end', () => fail('隔离桌面控制通道已关闭'));
    pipe.setEncoding('utf8');
    pipe.on('data', (chunk: string) => {
      buffer += chunk;
      if (buffer.length > 128) return fail('隔离桌面回复过长');
      for (let end = buffer.indexOf('\n'); end >= 0; end = buffer.indexOf('\n')) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 1);
        if (line === 'ready' && state === 'opening') {
          state = 'connected';
          clearTimeout(timer);
          ready.resolve();
        } else if (line === 'disconnected' && (state === 'connected' || state === 'offline')) {
          state = 'offline';
        } else return fail('隔离桌面回复无效');
      }
    });
    send(JSON.stringify(hello));
  } else fail('缺少隔离桌面控制通道');
  return { ready: ready.promise, close, offline, allowQueueEdits: hello.allowQueueEdits, get state() { return state; } };
}

export function createDesktopLauncher(
  box: ReturnType<typeof createDetachedSandbox>, signal: AbortSignal, launch = spawnDesktop, timeoutMs = 30_000,
) {
  let current: ReturnType<typeof supervise> | undefined;
  let watched: string | undefined;
  let opening = false;
  async function start(allowQueueEdits: boolean, startupResumeConfirmation?: StartupResumeConfirmation) {
    await current?.close();
    signal.throwIfAborted();
    const client = await box.openSession();
    const layout = client.prepareClientData?.(signal, client.assertCurrent);
    if (!layout) throw new Error('无法准备隔离桌面目录');
    const hello = {
      protocol: 1, controllerPid: process.pid, endpoint: client.endpoint, owner: client.owner,
      scope: layout.scope, allowQueueEdits, startupResumeConfirmation, controlIdentity: identity(box.control, true),
      tokenIdentity: identity(join(box.control, 'host-api-token')),
      endpointIdentity: identity(join(box.control, 'host-endpoint.json')),
    };
    client.assertCurrent();
    const child = launch(dirname(box.control), layout.root);
    const window = supervise(child, hello, signal, timeoutMs);
    current = window;
    const instance = client.endpoint.instanceId;
    if (watched !== instance) {
      watched = instance;
      const disconnected = () => { if (watched === instance) current?.offline(); };
      void box.waitForExit().then(disconnected, disconnected);
    }
    try {
      await window.ready;
      client.assertCurrent();
      if (window.state !== 'connected' || !child.pid) throw new Error('隔离桌面已断开');
      return { status: 'connected', pid: child.pid, allowQueueEdits };
    } catch (error) {
      await window.close();
      throw error;
    }
  }
  return {
    async open(allowQueueEdits = false, startupResumeConfirmation?: StartupResumeConfirmation) {
      if (opening || current?.state === 'connected') throw new Error('隔离桌面已启动，请先关闭');
      opening = true;
      try { return await start(allowQueueEdits, startupResumeConfirmation); } finally { opening = false; }
    },
    // 合并保留第一条的 ID，不能让旧窗口按该 ID 移除被 CLI 合并后的新内容。
    assertCliQueueWritable() {
      if (current?.allowQueueEdits && current.state !== 'closed' && current.state !== 'offline') {
        throw new Error('请先关闭可编辑桌面，再从命令行修改暂停队列');
      }
    },
    offline() { current?.offline(); },
    async close() {
      await current?.close();
      return { status: 'closed' };
    },
  };
}
