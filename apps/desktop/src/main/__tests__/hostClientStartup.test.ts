// Copyright 2026 XD Inc. Apache-2.0。适配 Cindy v0.1.206 的 schemePrivileges 与附加客户端隔离测试。
// unit：父端 desktop-launch 用例未经过桌面入口。按工程规范 §3.2 验证半套启动参数、
// 分段或重复交接不会误开用户资料或替换原授权。使用临时目录和内存流，单文件实测 1.46 秒。
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  applyAttachedClientElectronPaths, prepareAttachedClientDataDir,
} from '../attachedClientDataCore.js';
import { receiveHostHandoff } from '../hostClientHandoff.js';
import { selectHostClientStartup } from '../hostClientStartup.js';

const flag = '--olume-host-client';
const homes: string[] = [];

function launchContext() {
  const home = realpathSync.native(mkdtempSync(join(tmpdir(), 'olume-test-home-')));
  homes.push(home);
  const profileDir = join(home, 'olume-host-settings');
  mkdirSync(profileDir, { mode: 0o700 });
  const layout = prepareAttachedClientDataDir({
    appDataDir: home, profileDir, platform: 'darwin', region: 'dev',
    sameDirectoryCutover: true, signal: new AbortController().signal, assertCurrent: () => {},
  })!;
  const arg = '--user-data-dir=' + layout.root;
  const env: NodeJS.ProcessEnv = {
    HOME: home, TMPDIR: home, XDT_USER_DATA_DIR: layout.root,
    XDT_ISOLATED: '1', XDT_SCHEDULER_PASSIVE: '1',
    OLUME_STORAGE_PROBE: '1', OLUME_HOST_CLIENT: '1', OLUME_CONTROLLER_PID: String(process.pid),
  };
  const argv = [flag, arg];
  function select(args = argv, options = env, cwd = home) {
    return selectHostClientStartup(args, options, false, 'darwin', home, cwd, process.pid);
  }
  return { home, layout, arg, env, argv, select };
}

afterEach(() => {
  vi.useRealTimers();
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe('隔离 Host 桌面启动选择', () => {
  it('没有明确选择时保留普通桌面，即使原工作目录已被移除', () => {
    const cwd = vi.spyOn(process, 'cwd').mockImplementation(() => { throw new Error('工作目录不存在'); });
    try {
      const startup = selectHostClientStartup(['--isolated'], { XDT_ISOLATED: '1' }, false, 'darwin');
      expect(startup).toBeNull();
    } finally { cwd.mockRestore(); }
  });

  it('只应用启动器准备的客户端路径，撤销后不能重新应用', () => {
    const { layout, select } = launchContext();
    const startup = select()!;
    const app = { setPath: vi.fn() };
    applyAttachedClientElectronPaths(app, startup.layout);
    expect(app.setPath.mock.calls).toEqual([
      ['userData', layout.root], ['sessionData', layout.sessionDataDir], ['crashDumps', layout.crashDumpsDir],
    ]);
    startup.lifetime.abort();
    app.setPath.mockClear();
    expect(() => applyAttachedClientElectronPaths(app, startup.layout)).toThrow();
    expect(app.setPath).not.toHaveBeenCalled();
  });

  it('需要成对的启动标记及隔离环境，拒绝打包版和非 macOS 平台', () => {
    const { home, argv, env, arg, select } = launchContext();
    for (const args of [[arg], [flag + '=1', arg], [...argv, flag], [flag], [...argv, arg], [flag, '--user-data-dir', home]]) {
      expect(() => select(args)).toThrow();
    }
    for (const changes of [
      { OLUME_STORAGE_PROBE: undefined }, { OLUME_HOST_CLIENT: undefined }, { XDT_ISOLATED: '0' }, { XDT_SCHEDULER_PASSIVE: '0' },
      { OLUME_CONTROLLER_PID: String(process.pid + 1) }, { CINDY_HOST_API: 'inherited' },
      { CINDY_HOST_TOKEN: 'inherited' }, { XDT_BROWSER_RUNTIME_DIR: home },
    ]) {
      expect(() => select(argv, { ...env, ...changes })).toThrow();
    }
    for (const [packaged, platform] of [[true, 'darwin'], [false, 'linux'], [false, 'win32']] as const) {
      expect(() => selectHostClientStartup(argv, env, packaged, platform, home, home, process.pid)).toThrow();
    }
  });

  it('仅消费启动器已有的路径，缺失目录时拒绝且不重建', () => {
    const { layout, select } = launchContext();
    rmSync(layout.sessionDataDir, { recursive: true });
    expect(() => select()).toThrow();
    expect(existsSync(layout.sessionDataDir)).toBe(false);
  });

  it('工作目录、环境或命令行不能指向另一份有效的隔离资料', () => {
    const { env, argv, select } = launchContext();
    const other = launchContext();
    expect(() => select(argv, env, other.home)).toThrow();
    for (const key of ['HOME', 'TMPDIR', 'XDT_USER_DATA_DIR']) {
      const mixed = { ...env, [key]: other.env[key] };
      expect(() => select(argv, mixed)).toThrow();
    }
    expect(() => select(other.argv)).toThrow();
  });
});

function handoff() {
  const pipe = new PassThrough();
  const offline = vi.fn();
  const close = vi.fn();
  const first = receiveHostHandoff(pipe, offline, close);
  return { pipe, offline, close, first };
}

describe('父进程控制管道交接', () => {
  it('按换行接收一份跨片 UTF-8 身份，断线保留提示，关闭后忽略后续指令', async () => {
    vi.useFakeTimers();
    const { pipe, first, offline, close } = handoff();
    const message = { protocol: 1, scope: '临时', allowQueueEdits: false };
    const bytes = Buffer.from(JSON.stringify(message));
    const split = bytes.indexOf('临') + 1;
    pipe.write(bytes.subarray(0, split));
    pipe.write(bytes.subarray(split));
    pipe.write('\noff');
    await expect(first).resolves.toEqual(message);
    vi.advanceTimersByTime(5001);
    expect(offline).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    pipe.write('line\noffline\n');
    expect(offline).toHaveBeenCalledOnce();
    expect(close).not.toHaveBeenCalled();
    pipe.end('close\noffline\nclose\n');
    expect(close).toHaveBeenCalledOnce();
    expect(offline).toHaveBeenCalledOnce();
  });

  it('重复交接不能把原只读授权改成可写', async () => {
    const { pipe, first, offline, close } = handoff();
    pipe.write('{"allowQueueEdits":false}\n');
    await expect(first).resolves.toEqual({ allowQueueEdits: false });
    pipe.end('{"allowQueueEdits":true}\noffline\n');
    expect(close).toHaveBeenCalledOnce();
    expect(offline).not.toHaveBeenCalled();
  });

  it.each(['{\n', 'offline\n', 'close\n'])('交接前拒绝畸形或乱序数据 %#', async input => {
    const { pipe, first, offline, close } = handoff();
    pipe.write(input);
    pipe.end('{}\n');
    await expect(first).rejects.toThrow();
    expect(close).toHaveBeenCalledOnce();
    expect(offline).not.toHaveBeenCalled();
  });

  it('按 UTF-8 字节累计分片，合法 JSON 超过 4 KiB 也不能交接', async () => {
    const { pipe, first, close } = handoff();
    const scope = '界'.repeat(700);
    pipe.write('{"scope":"' + scope);
    pipe.end(scope + '"}\n');
    await expect(first).rejects.toThrow();
    expect(close).toHaveBeenCalledOnce();
  });

  it('已完成交接后管道出错直接关闭，后续关闭事件不重复清理', async () => {
    const { pipe, first, offline, close } = handoff();
    pipe.write('{"protocol":1}\n');
    await expect(first).resolves.toEqual({ protocol: 1 });
    const closed = new Promise<void>(resolve => pipe.once('close', resolve));
    pipe.destroy(new Error('控制管道异常'));
    await closed;
    expect(close).toHaveBeenCalledOnce();
    expect(offline).not.toHaveBeenCalled();
  });

  it('半行后父端断开，结束和关闭只清理一次', async () => {
    const { pipe, first, close } = handoff();
    const closed = once(pipe, 'close');
    pipe.end('{"protocol":');
    await expect(first).rejects.toThrow();
    await closed;
    expect(close).toHaveBeenCalledOnce();
  });

  it('握手超时后迟到的身份不能重新激活管道', async () => {
    vi.useFakeTimers();
    const { pipe, first, offline, close } = handoff();
    pipe.write('{');
    vi.advanceTimersByTime(5000);
    pipe.end('}\noffline\n');
    await expect(first).rejects.toThrow();
    expect(close).toHaveBeenCalledOnce();
    expect(offline).not.toHaveBeenCalled();
  });
});
