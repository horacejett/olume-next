import { defineConfig } from 'vitest/config';

/** 原包测试保持原样；与新增公共 HTTP 合同一起运行。 */
export default defineConfig({ test: { environment: 'node', maxWorkers: 2,
  include: ['packages/model-providers/src/__tests__/**/*.test.ts', 'services/model-catalog/**/*.test.ts'],
} });
