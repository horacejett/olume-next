import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const at = (file: string) => fileURLToPath(new URL(file, import.meta.url));
export default defineConfig({
  root: at('./'),
  resolve: {
    alias: {
      electron: at('../../apps/desktop/src/test/vitest/electron-stub.ts'),
      '@cindy/maker-shared/branding': at('../../packages/maker-shared/src/branding.ts'),
      '@cindy/device-link': at('../../packages/device-link/src/index.ts'),
      '@cindy/plugin-protocol': at('../../packages/plugin-protocol/src/index.ts'),
      'original-fs': 'node:fs',
    },
  },
  test: {
    include: ['tests/*.test.ts'],
    environment: 'node',
    pool: 'forks',
    poolOptions: { forks: { execArgv: ['--no-experimental-webstorage'] } },
    testTimeout: 25_000,
    maxWorkers: 1,
    minWorkers: 1,
  },
});
