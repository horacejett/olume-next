import { defineConfig } from "vitest/config";

// 独立服务树的根测试范围不含 packages，显式保留原包测试入口。
export default defineConfig({
  test: {
    include: ["src/__tests__/*.test.ts", "olume/*.test.ts"],
    maxWorkers: 2,
  },
});
