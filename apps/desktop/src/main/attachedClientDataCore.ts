// Copyright 2026 XD Inc. Apache-2.0。适配 makecindy/cindy v0.1.198 attachedClientDataCore.ts。
// 只接受启动器的临时目录和一次附着的生命周期。普通窗口不切换目录。
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { CindyRegion } from '@cindy/maker-shared/brand-identity';
import { readBoundedFileNoFollowSync } from './utils/readBoundedFile.js';

export const ATTACHED_CLIENT_DATA_PARENT = 'OLUMEClient';
export const WINDOW_THEME_FILE = 'window-theme-mode.json';
export const WINDOW_THEME_MAX_BYTES = 4 * 1024;

export interface AttachedClientDataLayout {
  readonly profileDir: string;
  readonly scope: string;
  readonly root: string;
  readonly sessionDataDir: string;
  readonly crashDumpsDir: string;
}

// v0.1.206 applyAttachedClientElectronPaths。受控进程只持有自己的布局，不改变普通应用。
export function applyAttachedClientElectronPaths(
  appPaths: { setPath(name: 'userData' | 'sessionData' | 'crashDumps', directory: string): void },
  layout: AttachedClientDataLayout,
): void {
  assertAttachedClientDataCurrent(layout);
  appPaths.setPath('userData', layout.root);
  appPaths.setPath('sessionData', layout.sessionDataDir);
  appPaths.setPath('crashDumps', layout.crashDumpsDir);
}

export function assertAttachedClientDataCurrent(layout: AttachedClientDataLayout): void {
  const check = checks.get(layout);
  if (!check) rejectDirectory();
  check();
}

const checks = new WeakMap<AttachedClientDataLayout, () => void>();

function rejectDirectory(): never {
  throw new Error('独立 Host 客户端目录不可用');
}

// 沿用上游 identity，拒绝中间路径链接及被替换的同名目录。
function directoryScope(directory: string): string {
  const stat = lstatSync(directory, { bigint: true });
  if (!stat.isDirectory() || stat.isSymbolicLink() || stat.ino === 0n ||
      realpathSync.native(directory) !== directory) rejectDirectory();
  if (process.platform !== 'win32' && process.getuid &&
      (stat.uid !== BigInt(process.getuid()) || (stat.mode & 0o022n) !== 0n)) rejectDirectory();
  return createHash('sha256')
    .update(JSON.stringify([directory, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)]))
    .digest('hex');
}

export function prepareAttachedClientDataDir(input: {
  appDataDir: string;
  profileDir: string;
  region: CindyRegion;
  platform: NodeJS.Platform;
  sameDirectoryCutover: boolean;
  expectedScope?: string;
  requireExisting?: boolean;
  signal: AbortSignal;
  assertCurrent: () => void;
}): AttachedClientDataLayout | null {
  if (!input.sameDirectoryCutover || input.platform === 'linux') return null;
  const { appDataDir, profileDir, region, signal, assertCurrent } = input;
  signal.throwIfAborted();
  assertCurrent();
  const temp = realpathSync.native(tmpdir());
  if (region !== 'dev' || !/^olume-test-home-[a-zA-Z0-9]+$/.test(path.basename(appDataDir)) ||
      (path.dirname(appDataDir) !== temp && appDataDir !== temp) ||
      profileDir !== path.join(appDataDir, 'olume-host-settings')) rejectDirectory();

  const directories = new Map<string, string>();
  function pin(directory: string) {
    const scope = directoryScope(directory);
    directories.set(directory, scope);
    return scope;
  }
  function ensureIsolatedChildDir(parent: string, name: string) {
    const target = path.join(parent, name);
    if (!input.requireExisting && !lstatSync(target, { throwIfNoEntry: false })) mkdirSync(target, { mode: 0o700 });
    pin(target);
    return target;
  }
  function check() {
    signal.throwIfAborted();
    assertCurrent();
    for (const [directory, scope] of directories) {
      if (directoryScope(directory) !== scope) rejectDirectory();
    }
  }

  pin(appDataDir);
  const scope = pin(profileDir);
  if (input.expectedScope !== undefined && input.expectedScope !== scope) rejectDirectory();
  const parent = ensureIsolatedChildDir(appDataDir, ATTACHED_CLIENT_DATA_PARENT);
  const root = ensureIsolatedChildDir(parent, `${region}-${scope.slice(0, 16)}`);
  const layout = Object.freeze({
    profileDir, scope, root,
    sessionDataDir: ensureIsolatedChildDir(root, 'session'),
    crashDumpsDir: ensureIsolatedChildDir(root, 'Crashpad'),
  });
  check();
  checks.set(layout, check);
  return layout;
}

// 客户端已有快照（含损坏文件和悬挂链接）即阻止回退，避免旧设置重现。
const missingClientFile = Symbol('missingClientFile');

function readAttachedTheme(
  layout: AttachedClientDataLayout,
  fromHost: boolean,
  maxBytes: number,
): unknown {
  const check = checks.get(layout);
  if (!check) return undefined;
  try {
    check();
    const local = path.join(layout.root, WINDOW_THEME_FILE);
    if (fromHost && lstatSync(local, { throwIfNoEntry: false })) return undefined;
    const root = fromHost ? layout.profileDir : layout.root;
    const file = path.join(root, WINDOW_THEME_FILE);
    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    if (!stat) return fromHost ? undefined : missingClientFile;
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n) return undefined;
    const bytes = readBoundedFileNoFollowSync(file, maxBytes, { containWithin: root });
    if (!bytes) return undefined;
    const value: unknown = JSON.parse(bytes.toString('utf8'));
    check();
    const after = lstatSync(file, { bigint: true });
    if (after.nlink !== 1n || after.dev !== stat.dev || after.ino !== stat.ino ||
        (fromHost && lstatSync(local, { throwIfNoEntry: false }))) return undefined;
    return value;
  } catch {
    return undefined;
  }
}

export function readAttachedFallbackJson(
  clientFilePath: string,
  fileName: string,
  maxBytes: number,
  layout: AttachedClientDataLayout | null,
): unknown {
  if (!layout || !checks.has(layout) || fileName !== WINDOW_THEME_FILE ||
      clientFilePath !== path.join(layout.root, fileName) ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > WINDOW_THEME_MAX_BYTES) return undefined;
  return readAttachedTheme(layout, true, maxBytes);
}

export function readAttachedWindowThemeJson(layout: AttachedClientDataLayout): unknown {
  const snapshot = readAttachedTheme(layout, false, WINDOW_THEME_MAX_BYTES);
  if (snapshot !== missingClientFile) return snapshot;
  const local = path.join(layout.root, WINDOW_THEME_FILE);
  return readAttachedFallbackJson(local, WINDOW_THEME_FILE, WINDOW_THEME_MAX_BYTES, layout);
}
