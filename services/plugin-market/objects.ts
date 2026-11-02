import {
  constants,
  openSync,
  readFileSync,
  fstatSync,
  closeSync,
  mkdirSync,
  renameSync,
  unlinkSync,
  fsyncSync,
  readdirSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import type { IncomingMessage } from "node:http";
import { requireMarket } from "./errors.ts";
import type { Operation } from "./state.ts";

export function createPackageObjects(dataDir: string) {
  const directory = path.join(dataDir, "objects");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const filename = (id: string, kind: "package" | "icon" = "package") => {
    requireMarket(/^[a-f0-9-]{36}$/.test(id));
    return path.join(
      directory,
      `${id}.${kind === "package" ? "cindy" : "icon"}`,
    );
  };
  function syncDirectory() {
    if (process.platform === "win32") return;
    const directoryFd = openSync(directory, "r");
    try {
      fsyncSync(directoryFd);
    } finally {
      closeSync(directoryFd);
    }
  }
  function read(id: string, kind: "package" | "icon" = "package") {
    const fd = openSync(
      filename(id, kind),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0),
    );
    try {
      const stat = fstatSync(fd);
      requireMarket(
        stat.isFile() &&
          stat.size <= (kind === "package" ? 128 * 1024 * 1024 : 512 * 1024),
        503,
        "STORAGE_UNAVAILABLE",
      );
      const bytes = readFileSync(fd);
      requireMarket(bytes.length === stat.size, 503, "STORAGE_UNAVAILABLE");
      return bytes;
    } finally {
      closeSync(fd);
    }
  }
  async function write(
    id: string,
    kind: "package" | "icon",
    source: AsyncIterable<Uint8Array>,
    expectedSize: number,
    expectedHash: string,
    assertCurrent: () => Promise<void>,
    assertReady: () => void = () => {},
  ) {
    const temporary = path.join(directory, `${randomUUID()}.tmp`);
    const file = await open(temporary, "wx", 0o600);
    let total = 0;
    const hash = createHash("sha256");
    try {
      for await (const chunk of source) {
        total += chunk.byteLength;
        requireMarket(total <= expectedSize, 413, "UPLOAD_SIZE_MISMATCH");
        hash.update(chunk);
        await file.writeFile(chunk);
      }
      requireMarket(total === expectedSize, 400, "UPLOAD_SIZE_MISMATCH");
      requireMarket(
        hash.digest("hex") === expectedHash,
        400,
        "UPLOAD_SHA256_MISMATCH",
      );
      await file.sync();
      await file.close();
      await assertCurrent();
      assertReady();
      renameSync(temporary, filename(id, kind));
      syncDirectory();
    } finally {
      await file.close().catch(() => {});
      try {
        unlinkSync(temporary);
      } catch {
        /* 已原子落盘或失败清理。 */
      }
    }
  }
  return {
    read,
    upload: (
      operation: Operation,
      request: IncomingMessage,
      assertCurrent: () => Promise<void>,
      assertReady: () => void,
    ) =>
      write(
        operation.id,
        "package",
        request,
        operation.request.sizeBytes,
        operation.request.sha256,
        assertCurrent,
        assertReady,
      ),
    writeIcon: (
      operation: Operation,
      bytes: Buffer,
      sha256: string,
      assertCurrent: () => Promise<void>,
    ) =>
      write(
        operation.id,
        "icon",
        (async function* () {
          yield bytes;
        })(),
        bytes.length,
        sha256,
        assertCurrent,
      ),
    /** 崩溃残留仅删除临时对象和无有效操作引用的包，不改历史回执。 */
    sweep(keep: Set<string>) {
      for (const name of readdirSync(directory)) {
        const match = /^([a-f0-9-]{36})\.(cindy|icon|tmp)$/.exec(name);
        if (match && (match[2] === "tmp" || !keep.has(match[1])))
          unlinkSync(path.join(directory, name));
      }
    },
  };
}
