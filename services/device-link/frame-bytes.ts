import type { RawData } from "ws";

/** ws 已提供 Buffer 时直接读取，避免在 UTF-8/JSON 解析前再复制一份帧内容。 */
export function frameBytes(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  return Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
}
