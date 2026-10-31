import { defineConfig } from "vitest/config";

export default defineConfig({ test: { environment: "node", include: ["apps/account-service/src/**/*.test.ts", "services/**/*.test.ts"] } });
