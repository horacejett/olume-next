import { defineConfig } from "vitest/config";
export default defineConfig({
  cacheDir: ".codex-audit/adapted-host-review/vite-cache",
  test: {
    environment: "node",
    include: ["docs/upstream-parity/adapted-host-review/review.test.ts"],
    cache: false,
    maxWorkers: 1,
  },
});
