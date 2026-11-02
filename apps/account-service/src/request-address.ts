import { isIP } from "node:net";

export function isExactLoopbackAddress(value: string | undefined): boolean {
  return value === "127.0.0.1" || value === "::1";
}

interface RequestAddressInput {
  trustLoopbackProxy?: boolean;
  listenAddress?: string;
  remoteAddress?: string;
  rawHeaders: readonly string[];
}

/** 仅用于来源限流；IP 不能作为账户身份或权限依据。坏头共用 socket 桶。 */
export function resolveRequestAddress(input: RequestAddressInput): string {
  const fallback = input.remoteAddress ?? "unknown";
  if (input.trustLoopbackProxy !== true || !isExactLoopbackAddress(input.listenAddress) ||
      !isExactLoopbackAddress(input.remoteAddress)) return fallback;

  let realIp: string | undefined;
  for (let index = 0; index < input.rawHeaders.length; index += 2) {
    if (input.rawHeaders[index].toLowerCase() !== "x-real-ip") continue;
    // rawHeaders 保留重复字段；不能信任 Node 合并后的 headers 或只取首/末值。
    if (realIp !== undefined) return fallback;
    realIp = input.rawHeaders[index + 1];
  }
  if (!realIp || realIp.includes("%")) return fallback;
  const family = isIP(realIp);
  if (family === 0) return fallback;
  // IPv6 压缩、大小写等价写法必须落在同一个桶；不保留原始请求头。
  return family === 6 ? new URL(`http://[${realIp}]/`).hostname.slice(1, -1) : realIp;
}
