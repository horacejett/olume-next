import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import { privateDirectory, readConfig } from "./config.ts";

type ServiceConfig = ReturnType<typeof readConfig>;

/** 只读取操作员显式提供的文件；不展开 Shell，不继承服务环境，不回退用户目录。 */
export function readPreflightConfig(file: string): ServiceConfig {
  if (!path.isAbsolute(file)) throw new Error("预检配置必须使用绝对路径");
  const resolved = realpathSync(file);
  privateDirectory(path.dirname(resolved));
  const stat = statSync(resolved);
  if (!stat.isFile() || stat.size > 65_536) throw new Error("预检配置必须是至多 64 KiB 的普通文件");
  const env = parseEnv(readFileSync(resolved, "utf8"));
  if (!env.OLUME_ACCOUNT_DATA_DIR || !path.isAbsolute(env.OLUME_ACCOUNT_DATA_DIR))
    throw new Error("预检必须显式指定绝对数据目录");
  if (env.OLUME_MODEL_CATALOG_FILE && !path.isAbsolute(env.OLUME_MODEL_CATALOG_FILE))
    throw new Error("预检模型目录必须使用绝对文件路径");
  if (env.OLUME_INTERNATIONAL_MODEL_CATALOG_FILE && !path.isAbsolute(env.OLUME_INTERNATIONAL_MODEL_CATALOG_FILE))
    throw new Error("预检国际模型目录必须使用绝对文件路径");
  return readConfig(env);
}

function containsDirectory(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative));
}

/** 比较的是提供的配置，不据此推定生产配置、卷权限、密钥来源或远端健康状态。 */
export function inspectPreflight(config: ServiceConfig, reference?: ServiceConfig) {
  const blockingIssues: string[] = [];
  if (config.gatewayMode !== "disabled" && config.publicUrl === config.gatewayUrl)
    blockingIssues.push("PUBLIC_GATEWAY_ORIGIN_COLLISION");
  if (config.gatewayMode === "new-api" && !config.liveModels) {
    if (!config.catalog) blockingIssues.push("MODEL_CATALOG_MISSING");
    else if (config.catalog.models.length === 0) blockingIssues.push("MODEL_CATALOG_EMPTY");
  }
  if (config.internationalGatewayConfig?.catalog?.models.length === 0)
    blockingIssues.push("INTERNATIONAL_MODEL_CATALOG_EMPTY");
  if (reference) {
    if (containsDirectory(config.dataDirectory, reference.dataDirectory) ||
        containsDirectory(reference.dataDirectory, config.dataDirectory)) blockingIssues.push("DATA_DIRECTORY_OVERLAP");
    if (config.publicUrl === reference.publicUrl) blockingIssues.push("ISSUER_REUSED");
    if (config.gatewayUrl && reference.gatewayUrl && config.tokenNamespace === reference.tokenNamespace)
      blockingIssues.push("TOKEN_NAMESPACE_REUSED");
    const referenceKeys = [reference.signingKey, reference.storageKey];
    if ([config.signingKey, config.storageKey].some(value => referenceKeys.some(other => value.equals(other))))
      blockingIssues.push("KEY_MATERIAL_REUSED");
  }
  const externalChecks = [
    "SINGLE_INSTANCE_VOLUME_LOCK",
    "KEY_PROVENANCE_ACCESS_BACKUP",
    "EDGE_TLS_ORIGIN_RATE_LIMIT_STREAMING",
    ...(config.gatewayMode === "new-api" ? ["GATEWAY_LOGIN_TOKEN_QUOTA", "CATALOG_ENTITLEMENT_PROTOCOL"] : []),
    ...(config.gatewayMode === "identity-only" ? ["GATEWAY_IDENTITY_PROVIDER_APPROVAL"] : []),
    ...(config.internationalGatewayConfig ? ["INTERNATIONAL_GATEWAY_LOGIN_FALLBACK_CANARY"] : []),
    "CLIENT_CANARY_ROLLBACK",
  ];
  if (!reference) externalChecks.unshift("REFERENCE_CONFIGURATION_REQUIRED");
  return {
    operation: "preflight", status: blockingIssues.length ? "blocked" : "checked",
    scope: "offline-configuration-only", mode: "single-instance", region: config.region,
    isolationCompared: !!reference,
    gatewayMode: config.gatewayMode,
    gatewayShared: reference ? !!config.gatewayUrl && config.gatewayUrl === reference.gatewayUrl : null,
    tokenNamespace: config.tokenNamespace,
    publicTransport: config.publicUrl.startsWith("https:") ? "https" : "loopback-http",
    listener: ["127.0.0.1", "::1", "localhost"].includes(config.host) ? "loopback" : "non-loopback",
    trustLoopbackProxy: config.trustLoopbackProxy,
    catalogModelCount: config.catalog?.models.length ?? 0,
    liveModels: config.liveModels,
    internationalLoginEnabled: Boolean(config.internationalGatewayConfig),
    blockingIssues, externalChecks,
  };
}
