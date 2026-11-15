import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import os from "node:os";
import { runOperation } from "../operations.ts";
import { emptyState, sealState } from "../store.ts";

const temporary: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of temporary.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "olume-rollout-"));
  temporary.push(directory);
  const catalog = path.join(directory, "catalog.json");
  writeFileSync(catalog, JSON.stringify({ schemaVersion: 5, accountTier: "not_applicable", models: [
    { id: "synthetic-model", name: "Synthetic", availability: "available", agents: ["pi"], contextWindow: 4096 },
  ] }));
  const env = {
    OLUME_ACCOUNT_REGION: "global",
    OLUME_ACCOUNT_PUBLIC_URL: "https://candidate.test.invalid",
    OLUME_GATEWAY_URL: "https://gateway.test.invalid",
    OLUME_GATEWAY_DEPLOYMENT_ID: "synthetic-deployment",
    OLUME_ACCOUNT_DATA_DIR: path.join(directory, "candidate"),
    OLUME_ACCOUNT_SIGNING_KEY: "11".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: "22".repeat(32),
    OLUME_MODEL_CATALOG_FILE: catalog,
  };
  const writeEnv = (name: string, values: Record<string, string>) => {
    const file = path.join(directory, name);
    writeFileSync(file, Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join("\n"), { mode: 0o600 });
    return file;
  };
  const candidate = writeEnv("candidate.env", env);
  const referenceEnv = { ...env,
    OLUME_ACCOUNT_PUBLIC_URL: "https://reference.test.invalid",
    OLUME_ACCOUNT_DATA_DIR: path.join(directory, "reference"),
    OLUME_ACCOUNT_SIGNING_KEY: "33".repeat(32),
    OLUME_ACCOUNT_STORAGE_KEY: "44".repeat(32),
  };
  const reference = writeEnv("reference.env", referenceEnv);
  return { directory, catalog, env, candidate, reference, referenceEnv, writeEnv };
}

describe("离线部署预检", () => {
  it("为每个区域只接受规范的 OLUME H5 回跳，缺省保持关闭", () => {
    const f = fixture();
    expect(runOperation(["preflight", f.candidate], {})).toMatchObject({ status: "checked" });
    for (const [region, domain] of [["cn", "olume.cn"], ["global", "olume.ai"]] as const) {
      const accepted = f.writeEnv("web.env", { ...f.env, OLUME_ACCOUNT_REGION: region,
        OLUME_ACCOUNT_WEB_CALLBACK_URL: `https://h5.${domain}/auth/callback` });
      expect(runOperation(["preflight", accepted], {})).toMatchObject({ status: "checked", region });
      for (const callback of [
        `http://h5.${domain}/auth/callback`, `https://h5.${domain}:443/auth/callback`,
        `https://h5.${domain}.evil.invalid/auth/callback`, `https://*.olume.cn/auth/callback`,
        `https://fake-${domain}/auth/callback`, `https://h5.${domain}/auth/%63allback`,
        `https://h5.${domain}/auth/callback?`, `https://h5.${domain}/auth/callback#`,
        `https://h5.${domain}@evil.invalid/auth/callback`, `https://h5.${domain}/auth/callback/`,
        `https://h5.${region === "cn" ? "olume.ai" : "olume.cn"}/auth/callback`,
      ]) {
        const invalid = f.writeEnv("web-invalid.env", { ...f.env, OLUME_ACCOUNT_REGION: region,
          OLUME_ACCOUNT_WEB_CALLBACK_URL: callback });
        expect(() => runOperation(["preflight", invalid], {})).toThrow("OLUME_ACCOUNT_WEB_CALLBACK_URL");
      }
    }
  });

  it("额外回跳仅开放国内 h5 与 m 的固定组合，移除额外回跳可还原", () => {
    const f = fixture();
    const primary = "https://h5.olume.cn/auth/callback";
    const secondary = "https://m.olume.cn/auth/callback";
    const preflight = (region: string, old: string, extra: string) => runOperation(["preflight", f.writeEnv("mobile-web.env", {
      ...f.env, OLUME_ACCOUNT_REGION: region, OLUME_ACCOUNT_WEB_CALLBACK_URL: old,
      OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL: extra,
    })], {});
    expect(preflight("cn", primary, secondary)).toMatchObject({ status: "checked", region: "cn" });
    expect(preflight("cn", primary, "")).toMatchObject({ status: "checked", region: "cn" });
    for (const args of [["cn", "", secondary], ["cn", primary, primary], ["cn", primary, secondary + "?"],
      ["cn", primary, "https://m.olume.cn:443/auth/callback"], ["global", "https://h5.olume.ai/auth/callback", secondary]]) {
      expect(() => preflight(args[0]!, args[1]!, args[2]!)).toThrow("OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL");
    }
  });

  it("两区互为参照时证明 issuer、密钥、数据目录、网关与产品 namespace 分离", () => {
    const f = fixture();
    const cn = f.writeEnv("cn.env", { ...f.env,
      OLUME_ACCOUNT_REGION: "cn",
      OLUME_ACCOUNT_PUBLIC_URL: "https://cn-account.test.invalid",
      OLUME_GATEWAY_URL: "https://cn-gateway.test.invalid",
      OLUME_GATEWAY_DEPLOYMENT_ID: "cn-test",
    });
    const global = f.writeEnv("global.env", { ...f.referenceEnv,
      OLUME_ACCOUNT_REGION: "global",
      OLUME_GATEWAY_URL: "https://global-gateway.test.invalid",
      OLUME_GATEWAY_DEPLOYMENT_ID: "global-test",
    });
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("禁止网络"));
    const cnResult = runOperation(["preflight", cn, global], {});
    const globalResult = runOperation(["preflight", global, cn], {});
    for (const [result, region] of [[cnResult, "cn"], [globalResult, "global"]] as const) {
      expect(result).toMatchObject({ status: "checked", region, stateCheck: "checked",
        isolationCompared: true, gatewayShared: false, blockingIssues: [] });
    }
    if (!("tokenNamespace" in cnResult) || !("tokenNamespace" in globalResult))
      throw new Error("两区预检应返回各自的产品命名空间");
    expect(cnResult.tokenNamespace).not.toBe(globalResult.tokenNamespace);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("显式配置可完成检查，复用网关仍列为待外部核验，且不创建数据目录或访问网络", () => {
    const f = fixture();
    const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("禁止网络"));
    const before = readdirSync(f.directory);
    const result = runOperation(["preflight", f.candidate, f.reference], {});
    expect(result).toMatchObject({ operation: "preflight", status: "checked", scope: "offline-configuration-only",
      mode: "single-instance", isolationCompared: true, gatewayShared: true,
      catalogModelCount: 1, migrationRequired: false, blockingIssues: [] });
    expect(JSON.stringify(result)).toContain("GATEWAY_LOGIN_TOKEN_QUOTA");
    expect(readdirSync(f.directory)).toEqual(before);
    expect(existsSync(f.env.OLUME_ACCOUNT_DATA_DIR)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
    const output = JSON.stringify(result);
    for (const privateValue of [f.directory, f.env.OLUME_ACCOUNT_PUBLIC_URL, f.env.OLUME_ACCOUNT_SIGNING_KEY,
      f.env.OLUME_ACCOUNT_STORAGE_KEY, f.referenceEnv.OLUME_ACCOUNT_SIGNING_KEY]) expect(output).not.toContain(privateValue);
  });

  it("没有参照配置只能检查候选，不能声称与在用服务隔离", () => {
    const f = fixture();
    expect(runOperation(["preflight", f.candidate], {})).toMatchObject({
      isolationCompared: false, gatewayShared: null, externalChecks: expect.arrayContaining(["REFERENCE_CONFIGURATION_REQUIRED"]),
    });
  });

  it.each(["same", "parent", "child", "symlink"])("识别相同、父子或符号链接的数据目录重叠：%s", kind => {
    const f = fixture();
    let directory = f.referenceEnv.OLUME_ACCOUNT_DATA_DIR;
    if (kind === "parent") directory = f.directory;
    if (kind === "child") directory = path.join(directory, "nested");
    if (kind === "symlink") {
      const alias = path.join(f.directory, "alias");
      symlinkSync(f.directory, alias, "junction");
      directory = path.join(alias, "reference");
    }
    const candidate = f.writeEnv("overlap.env", { ...f.env, OLUME_ACCOUNT_DATA_DIR: directory });
    expect(runOperation(["preflight", candidate, f.reference], {})).toMatchObject({
      status: "blocked", blockingIssues: expect.arrayContaining(["DATA_DIRECTORY_OVERLAP"]),
    });
  });

  it("识别相同 issuer/命名空间及交叉复用密钥，仍不输出密钥", () => {
    const f = fixture();
    const candidate = f.writeEnv("reused.env", { ...f.env,
      OLUME_ACCOUNT_PUBLIC_URL: f.referenceEnv.OLUME_ACCOUNT_PUBLIC_URL,
      OLUME_ACCOUNT_SIGNING_KEY: f.referenceEnv.OLUME_ACCOUNT_STORAGE_KEY,
    });
    const result = runOperation(["preflight", candidate, f.reference], {});
    expect(result).toMatchObject({ status: "blocked", blockingIssues: expect.arrayContaining([
      "ISSUER_REUSED", "TOKEN_NAMESPACE_REUSED", "KEY_MATERIAL_REUSED",
    ]) });
    expect(JSON.stringify(result)).not.toContain(f.referenceEnv.OLUME_ACCOUNT_STORAGE_KEY);
  });

  it("缺目录时不回退到 HOME，缺目录文件路径时不从 cwd 猜测，也不继承传入环境", () => {
    const f = fixture();
    const missing = f.writeEnv("missing.env", { ...f.env, OLUME_ACCOUNT_DATA_DIR: "" });
    expect(() => runOperation(["preflight", missing], f.env)).toThrow();
    const relative = f.writeEnv("relative.env", { ...f.env, OLUME_MODEL_CATALOG_FILE: "catalog.json" });
    expect(() => runOperation(["preflight", relative], {})).toThrow();
    expect(() => runOperation(["preflight", "relative.env"], {})).toThrow();
    expect(() => runOperation(["preflight", f.candidate, ""], {})).toThrow();
  });

  it("目录缺失、为空或公网 origin 指向网关时报告具体阻断", () => {
    const f = fixture();
    const missing = f.writeEnv("missing-catalog.env", { ...f.env, OLUME_MODEL_CATALOG_FILE: "", OLUME_ACCOUNT_PUBLIC_URL: f.env.OLUME_GATEWAY_URL });
    expect(runOperation(["preflight", missing], {})).toMatchObject({ status: "blocked",
      blockingIssues: expect.arrayContaining(["MODEL_CATALOG_MISSING", "PUBLIC_GATEWAY_ORIGIN_COLLISION"]) });
    writeFileSync(f.catalog, JSON.stringify({ schemaVersion: 5, accountTier: "not_applicable", models: [] }));
    expect(runOperation(["preflight", f.candidate], {})).toMatchObject({ status: "blocked",
      blockingIssues: expect.arrayContaining(["MODEL_CATALOG_EMPTY"]) });
    writeFileSync(f.catalog, JSON.stringify({ schemaVersion: 4, models: [] }));
    expect(() => runOperation(["preflight", f.candidate], {})).toThrow();
  });

  it("复用 check 的锁和密文校验，预检不迁移或改写状态", () => {
    const f = fixture();
    // 使用已创建的唯一临时根作为候选数据目录，仅放入合成密文。
    const candidate = f.writeEnv("state.env", { ...f.env, OLUME_ACCOUNT_DATA_DIR: f.directory });
    const stateFile = path.join(f.directory, "state.enc");
    const bytes = sealState(emptyState(), Buffer.from(f.env.OLUME_ACCOUNT_STORAGE_KEY, "hex"));
    writeFileSync(stateFile, bytes);
    expect(runOperation(["preflight", candidate], {})).toMatchObject({ status: "checked", schemaVersion: 5 });
    expect(readFileSync(stateFile)).toEqual(bytes);
    writeFileSync(path.join(f.directory, "service.lock"), "synthetic");
    expect(() => runOperation(["preflight", candidate], {})).toThrow();
    expect(readFileSync(stateFile)).toEqual(bytes);
  });

  it("隔离已冲突时不打开状态；隔离通过后错误密钥或部署地址冲突仍拒绝", () => {
    const f = fixture();
    const candidate = f.writeEnv("state.env", { ...f.env, OLUME_ACCOUNT_DATA_DIR: f.directory });
    const stateFile = path.join(f.directory, "state.enc");
    writeFileSync(stateFile, "SYNTHETIC_UNREADABLE_STATE");
    expect(runOperation(["preflight", candidate, f.reference], {})).toMatchObject({ status: "blocked", stateCheck: "skipped" });
    expect(() => runOperation(["preflight", candidate], {})).toThrow();
    const state = emptyState();
    state.deployments[f.env.OLUME_GATEWAY_DEPLOYMENT_ID] = { id: f.env.OLUME_GATEWAY_DEPLOYMENT_ID, url: "https://different.test.invalid" };
    const bytes = sealState(state, Buffer.from(f.env.OLUME_ACCOUNT_STORAGE_KEY, "hex"));
    writeFileSync(stateFile, bytes);
    expect(() => runOperation(["preflight", candidate], {})).toThrow();
    expect(readFileSync(stateFile)).toEqual(bytes);
  });

  it("真实 CLI smoke：preflight/check/backup/restore 全程离线，阻断退出 2，错误输出不含私密值", () => {
    const f = fixture();
    const cwd = fileURLToPath(new URL("../../", import.meta.url));
    const cli = ["--import", "tsx", "src/operations-cli.ts"];
    const invoke = (args: string[], env: NodeJS.ProcessEnv = {}) => spawnSync(process.execPath, [...cli, ...args], { cwd, env, encoding: "utf8" });
    const good = invoke(["preflight", f.candidate, f.reference], { OLUME_ACCOUNT_PUBLIC_URL: "INVALID_AMBIENT_SECRET" });
    expect(good.status).toBe(0);
    expect(JSON.parse(good.stdout)).toMatchObject({ status: "checked" });
    const blocked = invoke(["preflight", f.candidate, f.candidate]);
    expect(blocked.status).toBe(2);
    expect(JSON.parse(blocked.stdout)).toMatchObject({ status: "blocked" });
    const invalid = f.writeEnv("invalid.env", { ...f.env, OLUME_ACCOUNT_SIGNING_KEY: "SYNTHETIC_PRIVATE_INVALID_KEY" });
    const failure = invoke(["preflight", invalid]);
    expect(failure.status).toBe(1);
    expect(failure.stderr).not.toContain("SYNTHETIC_PRIVATE_INVALID_KEY");
    expect(failure.stderr).not.toContain(f.directory);
    const env = { ...f.env, OLUME_ACCOUNT_DATA_DIR: f.directory };
    const stateFile = path.join(f.directory, "state.enc");
    writeFileSync(stateFile, sealState(emptyState(), Buffer.from(env.OLUME_ACCOUNT_STORAGE_KEY, "hex")));
    const backup = path.join(f.directory, "synthetic-backup.enc");
    for (const args of [["check"], ["backup", backup], ["restore", backup]]) {
      const output = execFileSync(process.execPath, [...cli, ...args], { cwd, env, encoding: "utf8" });
      expect(JSON.parse(output)).toMatchObject({ status: "ok" });
    }
    expect(existsSync(path.join(f.directory, "service.lock"))).toBe(false);
  });
});
