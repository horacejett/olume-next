import { afterAll, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readConfig } from "../config.ts";
import { inspectPreflight } from "../preflight.ts";
import { TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID } from "../contracts.ts";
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

it("临时双站仅显式开启，固定两个旧站和不同令牌命名空间", () => {
  const domestic = { ...env, OLUME_GATEWAY_URL: "https://api.olume.cn" };
  const enabled = { ...domestic, OLUME_TEMPORARY_INTERNATIONAL_LOGIN: "true" };
  expect(readConfig(domestic).internationalGatewayConfig).toBeUndefined();
  const config = readConfig(enabled);
  expect(config.internationalGatewayConfig?.deployment).toEqual({
    id: TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, url: "https://api.olume.ai",
  });
  expect(config.tokenNamespace).toBe(readConfig(domestic).tokenNamespace);
  expect(config.internationalGatewayConfig?.tokenNamespace).not.toBe(config.tokenNamespace);
  expect(() => readConfig({ ...env, OLUME_TEMPORARY_INTERNATIONAL_LOGIN: "true" })).toThrow();
  expect(() => readConfig({ ...enabled, OLUME_ACCOUNT_REGION: "global" })).toThrow();
  expect(() => readConfig({ ...domestic, OLUME_GATEWAY_DEPLOYMENT_ID: TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID })).toThrow();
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

it.each([
  ["cn", "https://api.olume.cn", "https://api.olume.ai"],
  ["global", "https://api.olume.ai", "https://api.olume.cn"],
])("仅身份验证模式 %s 必须显式配置本区来源，无需模型目录", (region, source, otherRegion) => {
  const selected = { ...env, OLUME_ACCOUNT_REGION: region, OLUME_GATEWAY_MODE: "identity-only",
    OLUME_GATEWAY_URL: source };
  const config = readConfig(selected);
  expect(config).toMatchObject({ gatewayMode: "identity-only", region, gatewayUrl: source, catalog: undefined });
  const preflight = inspectPreflight(config);
  expect(preflight).toMatchObject({ status: "checked", catalogModelCount: 0, blockingIssues: [] });
  expect(preflight.externalChecks).toContain("GATEWAY_IDENTITY_PROVIDER_APPROVAL");
  expect(preflight.externalChecks).not.toContain("GATEWAY_LOGIN_TOKEN_QUOTA");
  for (const override of [
    { OLUME_GATEWAY_URL: otherRegion },
    { OLUME_GATEWAY_URL: undefined },
    { OLUME_GATEWAY_URL: "https://other.example.invalid" },
    { OLUME_MODEL_CATALOG_FILE: "/synthetic-not-opened" },
  ])
    expect(() => readConfig({ ...selected, ...override })).toThrow();
  const loopback = readConfig({ ...selected, OLUME_GATEWAY_URL: "http://127.0.0.1:8788" });
  expect(loopback.gatewayUrl).toBe("http://127.0.0.1:8788");
  const fullGateway = readConfig({ ...selected, OLUME_GATEWAY_MODE: "new-api" });
  expect(inspectPreflight(fullGateway).blockingIssues).toContain("MODEL_CATALOG_MISSING");
});
