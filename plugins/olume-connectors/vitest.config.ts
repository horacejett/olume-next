import { providerIconsPlugin } from './vendor/console/web/provider-icons-plugin.ts';
import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = fileURLToPath(new URL('./', import.meta.url));
const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));
// 测试总是从受管源码重建候选包，不能误用上一轮生成的 Worker。
execFileSync(process.execPath, [at('scripts/package.mjs')], { cwd: root, stdio: 'pipe' });
export default defineConfig({
  root,
  plugins: [providerIconsPlugin({ iconUrls: {} })],
  resolve: { alias: {
    '@': at('vendor/console/web/src'),
    electron: at('../../apps/desktop/src/test/vitest/electron-stub.ts'),
    '@cindy/maker-shared/branding': at('../../packages/maker-shared/src/branding.ts'),
    '@cindy/device-link': at('../../packages/device-link/src/index.ts'),
    '@cindy/plugin-protocol': at('../../packages/plugin-protocol/src/index.ts'),
    'original-fs': 'node:fs',
  } },
  test: { include: ['tests/**/*.test.ts', 'vendor/console/web/src/**/*.test.ts', 'vendor/open-connector/src/core/{json-schema,cast}.test.ts'], environment: 'node',
    pool: 'forks', poolOptions: { forks: { execArgv: ['--no-experimental-webstorage'] } },
    testTimeout: 90_000, hookTimeout: 15_000, maxWorkers: 1, minWorkers: 1 },
});
