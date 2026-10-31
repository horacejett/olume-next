import { defineConfig } from "vitest/config";

/** 原封不动运行固定客户端的连接、传输、身份与 ICE 合同回归。 */
export default defineConfig({
  test: {
    environment: "node",
    include: [
      "packages/device-link/src/__tests__/client.test.ts",
      "packages/device-link/src/__tests__/transport.test.ts",
      "packages/device-link/src/__tests__/deviceIdentity.test.ts",
      "packages/device-link/src/__tests__/remoteDesktopIceConfig.test.ts",
    ],
  },
});
