import { expect, it } from "vitest";
import { readConfig } from "../config.ts";
const env = {
  OLUME_ACCOUNT_PUBLIC_URL: "https://account.example.invalid",
  OLUME_GATEWAY_URL: "https://gateway.example.invalid",
  OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
  OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
  OLUME_ACCOUNT_REGION: "cn",
};
it("仅接受 HTTPS 部署或本机 HTTP；根地址不能带凭据、查询或业务路径", () => {
  expect(readConfig(env).host).toBe("127.0.0.1");
  expect(
    readConfig({ ...env, OLUME_ACCOUNT_PUBLIC_URL: "http://127.0.0.1:8787" })
      .publicUrl,
  ).toBe("http://127.0.0.1:8787");
  for (const value of [
    "http://account.example.invalid",
    "https://user:pass@example.invalid",
    "https://account.example.invalid/path",
    "https://account.example.invalid?key=x",
  ]) {
    expect(() =>
      readConfig({ ...env, OLUME_ACCOUNT_PUBLIC_URL: value }),
    ).toThrow();
  }
});
it("缺失或复用密钥、未知区域、仓库内存储和根目录均拒绝启动", () => {
  for (const change of [
    { OLUME_ACCOUNT_STORAGE_KEY: "" },
    { OLUME_ACCOUNT_STORAGE_KEY: env.OLUME_ACCOUNT_SIGNING_KEY },
    { OLUME_ACCOUNT_REGION: "dev" },
    { OLUME_ACCOUNT_DATA_DIR: process.cwd() },
    { OLUME_ACCOUNT_DATA_DIR: "/" },
  ])
    expect(() => readConfig({ ...env, ...change })).toThrow();
});
