import { afterAll, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readConfig } from "../config.ts";
const temporary = mkdtempSync(path.join(os.tmpdir(), "olume-config-"));
afterAll(() => rmSync(temporary, { recursive: true, force: true }));
const env = {
  OLUME_ACCOUNT_DATA_DIR: path.join(temporary, "data"),
  OLUME_GATEWAY_DEPLOYMENT_ID: "gateway-one",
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
    { OLUME_GATEWAY_DEPLOYMENT_ID: "" },
  ])
    expect(() => readConfig({ ...env, ...change })).toThrow();
});

it("独立 issuer 隔离产品令牌命名空间，不借用旧产品固定名称", () => {
  const first = readConfig(env);
  const other = readConfig({ ...env, OLUME_ACCOUNT_PUBLIC_URL: "https://parallel.example.invalid" });
  expect(first.tokenNamespace).not.toBe(other.tokenNamespace);
  expect(first.tokenNamespace).not.toBe(
    readConfig({ ...env, OLUME_GATEWAY_DEPLOYMENT_ID: "gateway-two" }).tokenNamespace,
  );
  expect(first.tokenNamespace).toBe(readConfig(env).tokenNamespace);
  expect(first.tokenNamespace).not.toBe("olume-next");
});

it("代理信任默认关闭；只能显式开启并使用精确回环监听地址", () => {
  expect(readConfig(env).trustLoopbackProxy).toBe(false);
  expect(readConfig({ ...env, OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY: "false", OLUME_ACCOUNT_HOST: "0.0.0.0" }).trustLoopbackProxy).toBe(false);
  for (const host of ["127.0.0.1", "::1"])
    expect(readConfig({ ...env, OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY: "true", OLUME_ACCOUNT_HOST: host }).trustLoopbackProxy).toBe(true);
  for (const host of ["0.0.0.0", "::", "localhost", "127.0.0.2", "::ffff:127.0.0.1", "192.0.2.1"])
    expect(() => readConfig({ ...env, OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY: "true", OLUME_ACCOUNT_HOST: host })).toThrow();
  for (const value of ["", "1", "TRUE", "yes"])
    expect(() => readConfig({ ...env, OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY: value })).toThrow();
});
