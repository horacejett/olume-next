import { defineConfig } from 'vitest/config';

export default defineConfig({ test: { environment: 'node', maxWorkers: 1,
  include: ['apps/account-service/integration/account-security.acceptance.ts'],
} });
