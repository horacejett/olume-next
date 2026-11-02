import { defineConfig } from "vitest/config";
export default defineConfig({
  cacheDir: ".codex-audit/oauth-broker/vite-cache",
  test: {
    environment: "node",
    globalSetup: ["services/oauth-broker/build-consumers.ts"],
    include: ["services/oauth-broker/*.integration.ts"],
    cache: false,
    maxWorkers: 1,
  },
});
