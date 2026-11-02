import { hasNonCanonicalZipPath } from "./upstream/package/zipValidation.js";

function requireZip(condition: unknown): asserts condition {
  if (!condition) throw new Error("ZIP 目录、路径或文件头无效");
}

/** JSZip 会覆盖重名条目；读取前核对未经规范化的目录和本地文件头。 */
export function validateZipDirectory(bytes: Buffer): void {
  let end = -1;
  for (
    let index = bytes.length - 22;
    index >= Math.max(0, bytes.length - 65557);
    index--
  ) {
    if (
      bytes.readUInt32LE(index) === 0x06054b50 &&
      index + 22 + bytes.readUInt16LE(index + 20) === bytes.length
    ) {
      end = index;
      break;
    }
  }
  requireZip(end >= 0);
  const count = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  const directoryStart = bytes.readUInt32LE(end + 16);
  // 128 MiB / 2048 条目的服务预算不需要 ZIP64 或多卷归档。
  requireZip(
    bytes.readUInt16LE(end + 4) === 0 && bytes.readUInt16LE(end + 6) === 0,
  );
  requireZip(
    count > 0 && count <= 2048 && bytes.readUInt16LE(end + 8) === count,
  );
  requireZip(directoryStart + directorySize === end);
  const names = new Set<string>();
  const files = new Set<string>();
  const ranges: Array<[number, number]> = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let cursor = directoryStart;
  for (let index = 0; index < count; index++) {
    requireZip(cursor + 46 <= end && bytes.readUInt32LE(cursor) === 0x02014b50);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const local = bytes.readUInt32LE(cursor + 42);
    const next = cursor + 46 + nameLength + extraLength + commentLength;
    requireZip(next <= end && nameLength > 0 && nameLength <= 1024);
    requireZip(
      (flags & 1) === 0 &&
        (method === 0 || method === 8) &&
        bytes.readUInt16LE(cursor + 34) === 0,
    );
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    const name = decoder.decode(nameBytes);
    requireZip(
      !hasNonCanonicalZipPath(name) &&
        !/[\u0000-\u001f\u007f\\:<>"|?*]/.test(name),
    );
    const segments = name.replace(/\/$/, "").split("/");
    requireZip(
      segments.every(
        (segment) =>
          !/[ .]$/.test(segment) &&
          !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(segment),
      ),
    );
    const canonical = name.replace(/\/$/, "").normalize("NFC").toLowerCase();
    requireZip(!names.has(canonical));
    names.add(canonical);
    if (!name.endsWith("/")) files.add(canonical);
    let extra = cursor + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra < extraEnd) {
      requireZip(extra + 4 <= extraEnd);
      const kind = bytes.readUInt16LE(extra);
      const size = bytes.readUInt16LE(extra + 2);
      requireZip(extra + 4 + size <= extraEnd && kind !== 0x0001);
      // Unicode 路径扩展不能给相同字节另起一个检查时不可见的名字。
      if (kind === 0x7075)
        requireZip(
          size >= 5 &&
            decoder.decode(bytes.subarray(extra + 9, extra + 4 + size)) ===
              name,
        );
      extra += 4 + size;
    }
    requireZip(
      local + 30 <= directoryStart && bytes.readUInt32LE(local) === 0x04034b50,
    );
    requireZip(
      bytes.readUInt16LE(local + 6) === flags &&
        bytes.readUInt16LE(local + 8) === method,
    );
    const localNameLength = bytes.readUInt16LE(local + 26);
    const dataStart =
      local + 30 + localNameLength + bytes.readUInt16LE(local + 28);
    requireZip(dataStart + compressedSize <= directoryStart);
    requireZip(
      localNameLength === nameLength &&
        bytes
          .subarray(local + 30, local + 30 + localNameLength)
          .equals(nameBytes),
    );
    ranges.push([local, dataStart + compressedSize]);
    cursor = next;
  }
  requireZip(cursor === end);
  for (const name of names) {
    const parts = name.split("/");
    for (let index = 1; index < parts.length; index++)
      requireZip(!files.has(parts.slice(0, index).join("/")));
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let index = 1; index < ranges.length; index++)
    requireZip(ranges[index][0] >= ranges[index - 1][1]);
}
