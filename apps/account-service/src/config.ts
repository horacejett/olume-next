import path from "node:path";
import { createHash } from "node:crypto";
import os from "node:os";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { readMobileWebAuthCallback, readWebAuthCallback } from "./auth-redirect.ts";
import { deploymentSchema } from "./state-schema.ts";
import { TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID } from "./contracts.ts";
import { isExactLoopbackAddress } from "./request-address.ts";
import {
  parseListModelsResponse,
  type ListModelsResponseV5,
} from "@cindy/model-providers";

export function serviceUrl(value: string | undefined, label: string): string {
  if (!value) throw new Error(`缺少 ${label}`);
  const url = new URL(value);
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (
    (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  ) {
    throw new Error(
      `${label} 必须是无凭据的 HTTPS 根地址；仅本机联调允许 HTTP`,
    );
  }
  return url.origin;
}
function key(value: string | undefined, label: string): Buffer {
  if (!value || !/^[0-9a-f]{64}$/i.test(value))
    throw new Error(`${label} 必须是独立生成的 32 字节十六进制密钥`);
  return Buffer.from(value, "hex");
}

function readCatalog(filename: string | undefined): ListModelsResponseV5 | undefined {
  if (!filename) return;
  const parsed = parseListModelsResponse(JSON.parse(readFileSync(filename, "utf8")));
  if (!parsed.ok || parsed.value.schemaVersion !== 5)
    throw new Error("模型目录必须符合 schemaVersion 5");
  return parsed.value as ListModelsResponseV5;
}

function canonicalDirectory(value: string): string {
  const target = path.resolve(value);
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = path.dirname(ancestor);
  return path.resolve(realpathSync(ancestor), path.relative(ancestor, target));
}

export function privateDirectory(value: string): string {
  const directory = canonicalDirectory(value);
  const repository = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
  const relative = path.relative(repository, directory);
  if (directory === path.parse(directory).root || directory === os.homedir())
    throw new Error("请使用独立的账户数据子目录");
  if (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative))
    throw new Error("账户数据必须存放于仓库外");
  return directory;
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const publicUrl = serviceUrl(
    env.OLUME_ACCOUNT_PUBLIC_URL,
    "OLUME_ACCOUNT_PUBLIC_URL",
  );
  const gatewayMode = z.enum(["new-api", "disabled", "identity-only"]).parse(env.OLUME_GATEWAY_MODE ?? "new-api");
  const region = z.enum(["cn", "global"]).parse(env.OLUME_ACCOUNT_REGION);
  const liveModels = z.enum(["true", "false"]).parse(env.OLUME_GATEWAY_LIVE_MODELS ?? "false") === "true";
  if (liveModels && gatewayMode !== "new-api")
    throw new Error("实时模型目录仅支持模型网关模式");
  const webCallbackUrl = readWebAuthCallback(env.OLUME_ACCOUNT_WEB_CALLBACK_URL, region);
  const mobileWebCallbackUrl = readMobileWebAuthCallback(env.OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL, region, webCallbackUrl);
  if (gatewayMode === "disabled" && [env.OLUME_GATEWAY_URL, env.OLUME_GATEWAY_DEPLOYMENT_ID,
      env.OLUME_ACCOUNT_MIGRATE_V1_FROM, env.OLUME_MODEL_CATALOG_FILE].some(Boolean))
    throw new Error("网关禁用时须移除网关地址、部署 ID、V1 迁移来源与模型目录配置");
  const gatewayUrl = gatewayMode === "disabled" ? undefined : serviceUrl(env.OLUME_GATEWAY_URL, "OLUME_GATEWAY_URL");
  if (gatewayMode === "identity-only") {
    if (env.OLUME_MODEL_CATALOG_FILE !== undefined)
      throw new Error("仅身份验证模式不接受模型目录配置");
    const source = new URL(gatewayUrl!);
    const expected = region === "cn" ? "https://api.olume.cn" : "https://api.olume.ai";
    if (source.origin !== expected && !["127.0.0.1", "[::1]", "localhost"].includes(source.hostname))
      throw new Error("仅身份验证模式须明确使用当前区域的旧站地址，仅本机联调允许回环地址");
  }
  const deployment = gatewayUrl === undefined ? undefined : deploymentSchema.parse({
    id: env.OLUME_GATEWAY_DEPLOYMENT_ID,
    url: gatewayUrl,
  });
  if (deployment?.id === TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID && region === "cn")
    throw new Error("国内网关不能使用国际站的固定部署 ID");
  const temporaryInternationalLogin = z.enum(["true", "false"])
    .parse(env.OLUME_TEMPORARY_INTERNATIONAL_LOGIN ?? "false") === "true";
  const internationalCatalogFile = env.OLUME_INTERNATIONAL_MODEL_CATALOG_FILE;
  if ((!temporaryInternationalLogin && internationalCatalogFile) ||
      (temporaryInternationalLogin && (region !== "cn" || gatewayUrl !== "https://api.olume.cn" || publicUrl === "https://api.olume.ai")) ||
      (internationalCatalogFile && gatewayMode !== "new-api"))
    throw new Error("临时国际站接入必须搭配正式国内网关，模型目录仅支持模型网关模式");
  // issuer 和部署共同隔离产品令牌名，不接管旧产品或另一套账户服务的 Key。
  const namespaceFor = (id: string | null) => `olume-${createHash("sha256")
    .update(JSON.stringify([publicUrl, id])).digest("hex").slice(0, 12)}`;
  const tokenNamespace = namespaceFor(deployment?.id ?? null);
  const internationalGatewayConfig = temporaryInternationalLogin ? {
    deployment: { id: TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID, url: "https://api.olume.ai" },
    tokenNamespace: namespaceFor(TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID),
    catalog: readCatalog(internationalCatalogFile),
    liveModels,
  } : undefined;
  const legacyGatewayUrl = env.OLUME_ACCOUNT_MIGRATE_V1_FROM
    ? serviceUrl(env.OLUME_ACCOUNT_MIGRATE_V1_FROM, "OLUME_ACCOUNT_MIGRATE_V1_FROM")
    : undefined;
  const signingKey = key(
    env.OLUME_ACCOUNT_SIGNING_KEY,
    "OLUME_ACCOUNT_SIGNING_KEY",
  );
  const storageKey = key(
    env.OLUME_ACCOUNT_STORAGE_KEY,
    "OLUME_ACCOUNT_STORAGE_KEY",
  );
  if (signingKey.equals(storageKey)) throw new Error("签名和存储密钥必须不同");
  const dataDirectory = privateDirectory(
    env.OLUME_ACCOUNT_DATA_DIR ??
      path.join(os.homedir(), ".olume-account-service", region),
  );
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(env.OLUME_ACCOUNT_PORT ?? "8787");
  const host = env.OLUME_ACCOUNT_HOST ?? "127.0.0.1";
  const trustLoopbackProxy = z.enum(["true", "false"])
    .parse(env.OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY ?? "false") === "true";
  if (trustLoopbackProxy && !isExactLoopbackAddress(host))
    throw new Error("信任回环代理时监听地址必须为 127.0.0.1 或 ::1");
  const catalog = readCatalog(env.OLUME_MODEL_CATALOG_FILE);
  return {
    publicUrl,
    gatewayMode,
    liveModels,
    gatewayUrl,
    deployment,
    internationalGatewayConfig,
    tokenNamespace,
    legacyGatewayUrl,
    signingKey,
    storageKey,
    region,
    webCallbackUrl,
    mobileWebCallbackUrl,
    dataDirectory,
    port,
    host,
    trustLoopbackProxy,
    catalog,
  };
}
