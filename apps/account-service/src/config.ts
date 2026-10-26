import path from "node:path";
import os from "node:os";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import {
  parseListModelsResponse,
  type ListModelsResponseV5,
} from "@cindy/model-providers";

function serviceUrl(value: string | undefined, label: string): string {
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

function canonicalDirectory(value: string): string {
  const target = path.resolve(value);
  let ancestor = target;
  while (!existsSync(ancestor)) ancestor = path.dirname(ancestor);
  return path.resolve(realpathSync(ancestor), path.relative(ancestor, target));
}

export function readConfig(env: NodeJS.ProcessEnv = process.env) {
  const publicUrl = serviceUrl(
    env.OLUME_ACCOUNT_PUBLIC_URL,
    "OLUME_ACCOUNT_PUBLIC_URL",
  );
  const gatewayUrl = serviceUrl(env.OLUME_GATEWAY_URL, "OLUME_GATEWAY_URL");
  const signingKey = key(
    env.OLUME_ACCOUNT_SIGNING_KEY,
    "OLUME_ACCOUNT_SIGNING_KEY",
  );
  const storageKey = key(
    env.OLUME_ACCOUNT_STORAGE_KEY,
    "OLUME_ACCOUNT_STORAGE_KEY",
  );
  if (signingKey.equals(storageKey)) throw new Error("签名和存储密钥必须不同");
  const region = z.enum(["cn", "global"]).parse(env.OLUME_ACCOUNT_REGION);
  const dataDirectory = canonicalDirectory(
    env.OLUME_ACCOUNT_DATA_DIR ??
      path.join(os.homedir(), ".olume-account-service", region),
  );
  const repository = realpathSync(
    fileURLToPath(new URL("../../../", import.meta.url)),
  );
  if (
    dataDirectory === path.parse(dataDirectory).root ||
    dataDirectory === os.homedir()
  )
    throw new Error("请使用独立的账户数据子目录");
  const relative = path.relative(repository, dataDirectory);
  if (
    !relative.startsWith(`..${path.sep}`) &&
    relative !== ".." &&
    !path.isAbsolute(relative)
  )
    throw new Error("账户数据必须存放于仓库外");
  const port = z.coerce
    .number()
    .int()
    .min(1)
    .max(65535)
    .parse(env.OLUME_ACCOUNT_PORT ?? "8787");
  const host = env.OLUME_ACCOUNT_HOST ?? "127.0.0.1";
  let catalog: ListModelsResponseV5 | undefined;
  if (env.OLUME_MODEL_CATALOG_FILE) {
    const parsed = parseListModelsResponse(
      JSON.parse(readFileSync(env.OLUME_MODEL_CATALOG_FILE, "utf8")),
    );
    if (!parsed.ok || parsed.value.schemaVersion !== 5)
      throw new Error("模型目录必须符合 schemaVersion 5");
    // 共享 parser 已验证 v5 的必填字段，但返回类型保留多版本联合。
    catalog = parsed.value as ListModelsResponseV5;
  }
  return {
    publicUrl,
    gatewayUrl,
    signingKey,
    storageKey,
    region,
    dataDirectory,
    port,
    host,
    catalog,
  };
}
