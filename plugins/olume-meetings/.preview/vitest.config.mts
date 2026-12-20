import { defineConfig } from 'vitest/config';
import base from '../.tests/vitest.config.mts';
export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['plugins/olume-meetings/.preview/*.test.ts'],
    maxWorkers: 1,
    testTimeout: 120_000,
  },
});
