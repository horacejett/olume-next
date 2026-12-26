// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 attachedClientDataIsolation.test.ts。
// 只使用本次临时 Host 布局，不接管 Electron 默认用户目录。
import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync,
  rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ATTACHED_CLIENT_DATA_PARENT, prepareAttachedClientDataDir, readAttachedFallbackJson,
} from '../attachedClientDataCore.js';
import { readAttachedWindowThemeSnapshot } from '../windowThemeSnapshotCore.js';

const tempRoots: string[] = [];
const file = 'window-theme-mode.json';
const directoryLink = process.platform === 'win32' ? 'junction' : 'dir';

function fixture() {
  const appDataDir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'olume-test-home-')));
  tempRoots.push(appDataDir);
  const profileDir = path.join(appDataDir, 'olume-host-settings');
  mkdirSync(profileDir, { mode: 0o700 });
  const lifetime = new AbortController();
  const input = {
    appDataDir, profileDir, region: 'dev' as const, platform: 'darwin' as const,
    sameDirectoryCutover: true, signal: lifetime.signal, assertCurrent: vi.fn(() => {}),
  };
  return { input, lifetime, prepare: () => prepareAttachedClientDataDir(input)! };
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('独立 Host 的窗口主题回退', () => {
  it('重连复用隔离目录，首次读取不复制资料，也不创建客户端快照', () => {
    const { input, prepare } = fixture();
    const { appDataDir, profileDir } = input;
    const body = JSON.stringify({ mode: 'dark', familyId: 'olume' });
    writeFileSync(path.join(profileDir, file), body);
    writeFileSync(path.join(profileDir, 'settings.json'), '{}');
    const layout = prepare();
    expect(layout.root).toBe(path.join(appDataDir, ATTACHED_CLIENT_DATA_PARENT, `dev-${layout.scope.slice(0, 16)}`));
    expect(layout.sessionDataDir).toBe(path.join(layout.root, 'session'));
    expect(layout.crashDumpsDir).toBe(path.join(layout.root, 'Crashpad'));
    expect(prepare().root).toBe(layout.root);
    const local = path.join(layout.root, file);
    expect(readAttachedFallbackJson(local, file, 4096, layout)).toEqual({ mode: 'dark', familyId: 'olume' });
    expect(readAttachedWindowThemeSnapshot(layout, false)).toEqual({ mode: 'dark', familyId: 'olume' });
    expect(existsSync(local)).toBe(false);
    expect(existsSync(path.join(layout.root, 'settings.json'))).toBe(false);
    expect(readFileSync(path.join(profileDir, file), 'utf8')).toBe(body);
  });

  it('关闭托管或 Linux 切换不创建目录，拒绝其他根目录、站点和已撤销的会话', () => {
    const { input, lifetime } = fixture();
    expect(prepareAttachedClientDataDir({ ...input, sameDirectoryCutover: false })).toBeNull();
    expect(prepareAttachedClientDataDir({ ...input, platform: 'linux' })).toBeNull();
    expect(() => prepareAttachedClientDataDir({ ...input, profileDir: input.appDataDir })).toThrow();
    expect(() => prepareAttachedClientDataDir({ ...input, appDataDir: os.tmpdir() })).toThrow();
    expect(() => prepareAttachedClientDataDir({ ...input, profileDir: fixture().input.profileDir })).toThrow();
    expect(() => prepareAttachedClientDataDir({ ...input, expectedScope: 'previous' })).toThrow();
    lifetime.abort();
    expect(() => prepareAttachedClientDataDir(input)).toThrow();
    expect(existsSync(path.join(input.appDataDir, ATTACHED_CLIENT_DATA_PARENT))).toBe(false);
  });

  it('拒绝客户端根目录或会话子目录指向 Host 设置目录', () => {
    const { input, prepare } = fixture();
    symlinkSync(input.profileDir, path.join(input.appDataDir, ATTACHED_CLIENT_DATA_PARENT), directoryLink);
    expect(prepare).toThrow();
    const next = fixture();
    const first = next.prepare();
    rmSync(first.sessionDataDir, { recursive: true });
    symlinkSync(first.profileDir, first.sessionDataDir, directoryLink);
    expect(next.prepare).toThrow();
  });

  it.runIf(typeof process.getuid === 'function')('拒绝组可写的客户端根目录', () => {
    const { prepare } = fixture();
    const first = prepare();
    chmodSync(first.root, 0o777);
    expect(prepare).toThrow();
  });

  it('客户端快照优先，损坏后既不覆盖也不回退到 Host 旧值，修复后重新读取', () => {
    const { prepare } = fixture();
    const layout = prepare();
    const local = path.join(layout.root, file);
    writeFileSync(path.join(layout.profileDir, file), '{"mode":"dark"}');
    writeFileSync(local, '{"mode":"light"}');
    expect(readAttachedFallbackJson(local, file, 4096, layout)).toBeUndefined();
    expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'light' });
    for (const invalid of ['{', '{"mode":"light"}'.padEnd(4097)]) {
      writeFileSync(local, invalid);
      expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
      expect(readFileSync(local, 'utf8')).toBe(invalid);
    }
    writeFileSync(local, '{"mode":"dark"}'.padEnd(4096));
    expect(readAttachedWindowThemeSnapshot(layout, false)).toEqual({ mode: 'dark' });
  });

  it.each(['profileDir', 'root', 'sessionDataDir', 'crashDumpsDir'] as const)(
    '同路径替换 %s 后旧布局不可继续读取',
    key => {
      const { prepare } = fixture();
      const layout = prepare();
      renameSync(layout[key], layout[key] + '.old');
      mkdirSync(layout[key], { mode: 0o700 });
      writeFileSync(path.join(layout.profileDir, file), '{"mode":"dark"}');
      expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
    },
  );

  it('拒绝符号链接、硬链接以及伪造的布局和路径', () => {
    const { prepare } = fixture();
    const layout = prepare();
    const source = path.join(layout.profileDir, file);
    const local = path.join(layout.root, file);
    const other = path.join(layout.profileDir, 'other.json');
    writeFileSync(other, '{"mode":"dark"}');
    symlinkSync(other, source);
    expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
    rmSync(source);
    linkSync(other, source);
    expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
    rmSync(source);
    writeFileSync(source, '{"mode":"light"}');
    expect(readAttachedFallbackJson(other, file, 4096, layout)).toBeUndefined();
    expect(readAttachedFallbackJson(local, 'other.json', 4096, layout)).toBeUndefined();
    expect(readAttachedWindowThemeSnapshot({ ...layout }, true)).toEqual({ mode: 'system' });
    symlinkSync(path.join(layout.root, 'dangling'), local);
    expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
  });

  it('读取返回前再次核验所有者和附着生命周期', () => {
    const { input, lifetime, prepare } = fixture();
    const layout = prepare();
    writeFileSync(path.join(layout.profileDir, file), '{"mode":"dark"}');
    // 本地查缺、Host 读取前均正常，在读取后返回给窗口前撤销。
    input.assertCurrent.mockImplementationOnce(() => {}).mockImplementationOnce(() => {})
      .mockImplementationOnce(() => { throw new Error('OWNER_CHANGED'); });
    expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
    lifetime.abort();
    expect(readAttachedWindowThemeSnapshot(layout, true)).toEqual({ mode: 'system' });
  });
});
