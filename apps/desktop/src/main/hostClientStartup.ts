// Copyright 2026 XD Inc. Apache-2.0。适配 Cindy v0.1.206 index.ts 与 host-cutover-launch.ts。
// 只有合成资料启动器可以显式选择这个入口。环境只表示意图，不接受任意地址、令牌或资料目录。
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { prepareAttachedClientDataDir } from './attachedClientDataCore.js';

export function selectHostClientStartup(
  argv: readonly string[], env: NodeJS.ProcessEnv, packaged: boolean, platform: NodeJS.Platform,
  home = tmpdir(), cwd?: string, parent = process.ppid,
) {
  const flag = '--olume-host-client';
  const flags = argv.filter(value => value === flag || value.startsWith(flag + '='));
  if (!flags.length && env.OLUME_HOST_CLIENT === undefined) return null;
  const refuse = () => { throw new Error('隔离 Host 桌面启动条件不满足'); };
  if (packaged || platform !== 'darwin' || flags.length !== 1 || flags[0] !== flag ||
      env.OLUME_HOST_CLIENT !== '1' || env.OLUME_STORAGE_PROBE !== '1' ||
      env.XDT_ISOLATED !== '1' || env.XDT_SCHEDULER_PASSIVE !== '1' ||
      env.OLUME_CONTROLLER_PID !== String(parent) || parent <= 1 || env.HOME !== home || env.TMPDIR !== home ||
      env.CINDY_HOST_API || env.CINDY_HOST_TOKEN || env.XDT_BROWSER_RUNTIME_DIR ||
      realpathSync.native(cwd ?? process.cwd()) !== home || realpathSync.native(home) !== home) return refuse();

  // 在 ready 之前同步固定 Chromium 的目录，认证完成前不打开窗口，也不初始化普通桌面。
  const lifetime = new AbortController();
  const layout = prepareAttachedClientDataDir({
    appDataDir: home, profileDir: join(home, 'olume-host-settings'), region: 'dev', platform,
    signal: lifetime.signal, sameDirectoryCutover: true, requireExisting: true, assertCurrent: () => lifetime.signal.throwIfAborted(),
  });
  const paths = argv.filter(value => value === '--user-data-dir' || value.startsWith('--user-data-dir='));
  if (!layout || env.XDT_USER_DATA_DIR !== layout.root || paths.length !== 1 ||
      paths[0] !== '--user-data-dir=' + layout.root) return refuse();
  return { layout, home, lifetime, parent };
}

export type HostClientStartup = NonNullable<ReturnType<typeof selectHostClientStartup>>;
