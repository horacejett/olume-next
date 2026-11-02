import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { environment: 'node', include: ['docs/upstream-parity/plugin-market-review/review.test.ts'] } });
