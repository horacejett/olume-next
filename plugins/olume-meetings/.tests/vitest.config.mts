import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  resolve: {
    alias: {
      electron: fileURLToPath(
        new URL('../../../apps/desktop/src/test/vitest/electron-stub.ts', import.meta.url),
      ),
      'original-fs': 'node:fs',
    },
  },
  test: {
    include: ['plugins/olume-meetings/.tests/*.test.ts'],
    maxWorkers: 2,
    environment: 'node',
  },
});
