import type { SkillPackageLimits } from "./packageLimits.ts";

export interface ZipDirectoryEntry {
  name: string;
  sizeBytes: number;
  crc32: number;
}

function requireZip(condition: unknown): asserts condition {
  if (!condition) throw new Error("Skill ZIP 目录、路径或文件头无效");
}

function validatePath(name: string): void {
  requireZip(!/[\u0000-\u001f\u007f\\:<>"|?*]/.test(name));
  const segments = name.replace(/\/$/, "").split("/");
  requireZip(
    segments.every(
      (part) =>
        part !== "" &&
        part !== "." &&
        part !== ".." &&
        !/[ .]$/.test(part) &&
        !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
    ),
  );
}

/** 在 JSZip 规范化或覆盖条目前检查原始目录，保留原 ZIP 字节。 */
export function readZipDirectory(
  bytes: Buffer,
  limits: SkillPackageLimits,
): ZipDirectoryEntry[] {
  let end = -1;
  for (
    let at = bytes.length - 22;
    at >= Math.max(0, bytes.length - 65557);
    at--
  ) {
    if (
      bytes.readUInt32LE(at) === 0x06054b50 &&
      at + 22 + bytes.readUInt16LE(at + 20) === bytes.length
    ) {
      end = at;
      break;
    }
  }
  requireZip(end >= 0);
  const count = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  const directoryStart = bytes.readUInt32LE(end + 16);
  requireZip(
    bytes.readUInt16LE(end + 4) === 0 && bytes.readUInt16LE(end + 6) === 0,
  );
  requireZip(
    count > 0 &&
      count <= limits.entries &&
      bytes.readUInt16LE(end + 8) === count,
  );
  requireZip(directoryStart + directorySize === end);
  const names = new Set<string>();
  const files = new Set<string>();
  const ranges: Array<[number, number]> = [];
  const entries: ZipDirectoryEntry[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let cursor = directoryStart;
  let expandedBytes = 0;
  for (let index = 0; index < count; index++) {
    requireZip(cursor + 46 <= end && bytes.readUInt32LE(cursor) === 0x02014b50);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const checksum = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const sizeBytes = bytes.readUInt32LE(cursor + 24);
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
    validatePath(name);
    const directory = name.endsWith("/");
    const mode = bytes.readUInt32LE(cursor + 38) >>> 16;
    const fileType = mode & 0o170000;
    requireZip(
      fileType === 0 || fileType === (directory ? 0o040000 : 0o100000),
    );
    requireZip(!directory || (sizeBytes === 0 && checksum === 0));
    const canonical = name.replace(/\/$/, "").normalize("NFC").toLowerCase();
    requireZip(!names.has(canonical));
    names.add(canonical);
    if (!directory) files.add(canonical);
    let extra = cursor + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra < extraEnd) {
      requireZip(extra + 4 <= extraEnd);
      const kind = bytes.readUInt16LE(extra);
      const size = bytes.readUInt16LE(extra + 2);
      // 当前上限无需 ZIP64；Unicode 扩展不能另起未检查的名字。
      requireZip(extra + 4 + size <= extraEnd && kind !== 0x0001);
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
    if ((flags & 8) === 0) {
      requireZip(
        bytes.readUInt32LE(local + 14) === checksum &&
          bytes.readUInt32LE(local + 18) === compressedSize &&
          bytes.readUInt32LE(local + 22) === sizeBytes,
      );
    }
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
    expandedBytes += sizeBytes;
    requireZip(expandedBytes <= limits.expandedBytes);
    ranges.push([local, dataStart + compressedSize]);
    entries.push({ name, sizeBytes, crc32: checksum });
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
  return entries;
}
