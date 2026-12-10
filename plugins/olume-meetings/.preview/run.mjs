import { spawnSync } from 'node:child_process';
import { fileURLToPath, URL } from 'node:url';
import process from 'node:process';

if (process.argv.slice(2).join(' ') !== '--engine chromium') {
  throw new Error('组件预览必须显式指定 --engine chromium，不启动 Electron。');
}
const result = spawnSync(
  'pnpm',
  [
    'exec',
    'vitest',
    'run',
    '--config',
    'plugins/olume-meetings/.preview/vitest.config.mts',
    '--maxWorkers=1',
  ],
  {
    cwd: fileURLToPath(new URL('../../../', import.meta.url)),
    stdio: 'inherit',
    shell: false,
  },
);
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
