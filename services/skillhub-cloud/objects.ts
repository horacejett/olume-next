import {
  constants,
  openSync,
  closeSync,
  fstatSync,
  readFileSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  fsyncSync,
  readdirSync,
  existsSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { requireSkillHub } from "./errors.ts";
import { SKILL_PACKAGE_LIMITS } from "./packageLimits.ts";
import { skillPackageHash } from "./package.ts";

/** 与市场对象分目录；先刷盘，再经身份复核和同步状态门禁原子落盘。 */
export function createSkillObjects(dataDir: string) {
  const directory = path.join(dataDir, "objects");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  function filename(id: string) {
    requireSkillHub(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id),
    );
    return path.join(directory, `${id}.zip`);
  }
  function read(id: string): Buffer {
    const fd = openSync(
      filename(id),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const stat = fstatSync(fd);
      requireSkillHub(
        stat.isFile() &&
          stat.size > 0 &&
          stat.size <= SKILL_PACKAGE_LIMITS.zipBytes,
        503,
        "STORAGE_UNAVAILABLE",
      );
      const bytes = readFileSync(fd);
      requireSkillHub(bytes.length === stat.size, 503, "STORAGE_UNAVAILABLE");
      return bytes;
    } finally {
      closeSync(fd);
    }
  }
  function size(id: string): number | null {
    let fd: number;
    try {
      fd = openSync(
        filename(id),
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
    try {
      const stat = fstatSync(fd);
      requireSkillHub(
        stat.isFile() &&
          stat.size > 0 &&
          stat.size <= SKILL_PACKAGE_LIMITS.zipBytes,
        503,
        "STORAGE_UNAVAILABLE",
      );
      return stat.size;
    } finally {
      closeSync(fd);
    }
  }
  async function write(
    id: string,
    source: AsyncIterable<Uint8Array>,
    assertCurrent: () => Promise<void>,
    assertReady: () => void,
    reserve: (sizeBytes: number) => void,
  ) {
    const temporary = path.join(directory, `${randomUUID()}.tmp`);
    const replay = existsSync(filename(id));
    const file = replay ? null : await open(temporary, "wx", 0o600);
    let sizeBytes = 0;
    const hash = createHash("sha256");
    try {
      for await (const chunk of source) {
        sizeBytes += chunk.byteLength;
        requireSkillHub(
          sizeBytes <= SKILL_PACKAGE_LIMITS.zipBytes,
          413,
          "SKILL_FILE_TOO_LARGE",
        );
        reserve(sizeBytes);
        hash.update(chunk);
        await file?.writeFile(chunk);
      }
      requireSkillHub(sizeBytes > 0, 400, "MANIFEST_INVALID");
      const sha256 = hash.digest("hex");
      await file?.sync();
      await file?.close();
      await assertCurrent();
      assertReady();
      if (replay) {
        const previous = read(id);
        requireSkillHub(
          previous.length === sizeBytes &&
            skillPackageHash(previous) === sha256,
          409,
          "CHECKSUM_MISMATCH",
        );
      } else {
        renameSync(temporary, filename(id));
        if (process.platform !== "win32") {
          const fd = openSync(directory, "r");
          try {
            fsyncSync(fd);
          } finally {
            closeSync(fd);
          }
        }
      }
      return { sizeBytes, sha256 };
    } finally {
      await file?.close().catch(() => {});
      try {
        unlinkSync(temporary);
      } catch {
        /* 已落盘或清理。 */
      }
    }
  }
  function sweep(keep: Set<string>) {
    for (const name of readdirSync(directory)) {
      const match = /^([a-f0-9-]{36})\.(tmp|zip)$/.exec(name);
      if (match && (match[2] === "tmp" || !keep.has(match[1])))
        unlinkSync(path.join(directory, name));
    }
  }
  return { read, write, sweep, size };
}
