import { defineConfig } from 'vitest/config';

// 显式接线验收：先应用专项route.patch；不加入未接线候选的默认单测集合。
export default defineConfig({ test: { environment: 'node', include: ['apps/account-service/acceptance/connection-tokens-http.test.ts'] } });
