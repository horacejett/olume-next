export interface ByteRange {
  start: number;
  end: number;
}

/** 只支持单段；未知单位、多段及无效语法按 RFC 9110 忽略并发送完整对象。 */
export function byteRange(
  value: string | undefined,
  size: number,
): ByteRange | "unsatisfiable" | undefined {
  if (!value || value.length > 512) return;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value.trim());
  if (!match || (!match[1] && !match[2])) return;
  const length = BigInt(size);
  if (!match[1]) {
    const suffix = BigInt(match[2]!);
    if (suffix === 0n || length === 0n) return "unsatisfiable";
    return {
      start: Number(suffix >= length ? 0n : length - suffix),
      end: size - 1,
    };
  }
  const start = BigInt(match[1]);
  const end = match[2] ? BigInt(match[2]) : length - 1n;
  if (match[2] && end < start) return;
  if (start >= length) return "unsatisfiable";
  return {
    start: Number(start),
    end: Number(end >= length ? length - 1n : end),
  };
}

export function matchesEntityTag(
  value: string | undefined,
  tag: string,
  weak = false,
) {
  if (!value) return false;
  if (value.trim() === "*") return true;
  return value.split(",").some((item) => {
    const candidate = item.trim();
    return (weak ? candidate.replace(/^W\//, "") : candidate) === tag;
  });
}
