import { readFile } from "node:fs/promises";
import manifest from "../resources/avatars/manifest.json";
import { ServiceError } from "./contracts.ts";

// 只从随包清单构造文件地址，请求参数不能参与文件系统路径解析。
const files = new Map(manifest.map(({ id }) => [
  `/assets/avatars/${id}.png`,
  new URL(`../resources/avatars/${id}.png`, import.meta.url),
]));

export function isPresetAvatarUrl(value: string, origin: string): boolean {
  return value.startsWith(origin) && files.has(value.slice(origin.length));
}

/** 公共预设资源与个人资料无关；不读取令牌、用户数据或网关。 */
export async function servePresetAvatar(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const file = files.get(url.pathname);
  if (!file || url.search || url.hash || !["GET", "HEAD"].includes(request.method))
    throw new ServiceError("NOT_FOUND", 404);
  const bytes = new Uint8Array(await readFile(file));
  return new Response(request.method === "HEAD" ? null : bytes, {
    headers: {
      "Content-Type": "image/png",
      "Content-Length": String(bytes.byteLength),
      "Cache-Control": "public, max-age=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
