import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { environment: 'node', include: ['docs/upstream-parity/market-root-review/review.test.ts'], cache: false, maxWorkers: 1 } });
