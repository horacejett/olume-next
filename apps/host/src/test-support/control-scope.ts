// 独立 Host 的控制文件与业务目录分开。目录由本次验证独占创建，不接收任意路径。
import fs from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { identity } from '../agent/wave4/databaseScanGrants.js';
import { lifecycleScope } from './lifecycle-files.js';

export function controlDirectory(home: string) {
  return path.join(home, 'olume-host-control');
}

export function taskDirectory(home: string) {
  return path.join(home, 'olume-task-bridge');
}

export function settingsDirectory(home: string) {
  return path.join(home, 'olume-host-settings');
}

export function controlScope(home: string) {
  const directory = controlDirectory(home);
  return JSON.stringify([lifecycleScope(home), identity(directory, true), identity(settingsDirectory(home), true), identity(taskDirectory(home), true),
    identity(path.join(directory, 'host-api-token')), identity(path.join(directory, 'host-background.log'))]);
}

export function verifyControlScope() {
  const home = tmpdir();
  if (process.platform === 'win32' || process.env.OLUME_RESIDENT !== '1' ||
      !path.basename(home).startsWith('olume-test-home-') || fs.realpathSync.native(process.cwd()) !== home ||
      lifecycleScope(home) !== process.env.OLUME_TEST_SCOPE || controlScope(home) !== process.env.OLUME_CONTROL_SCOPE) {
    throw new Error('隔离控制目录已更换或不可用');
  }
  const directory = controlDirectory(home);
  const file = path.join(directory, 'host-endpoint.json');
  if (fs.lstatSync(file, { throwIfNoEntry: false })) identity(file);
  return directory;
}
