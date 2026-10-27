import { defineConfig, mergeConfig } from 'vitest/config';
import base from '../.tests/vitest.config.mts';
export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ['plugins/olume-meetings/.preview/*.test.ts'],
      maxWorkers: 1,
      testTimeout: 60_000,
    },
  }),
);
