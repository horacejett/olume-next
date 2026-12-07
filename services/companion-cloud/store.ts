import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  openSync,
  closeSync,
  readFileSync,
  writeFileSync,
  fsyncSync,
  renameSync,
  unlinkSync,
  statSync,
} from "node:fs";
import path from "node:path";

export class CloudError extends Error {
  constructor(
    public status: number,
    public code: string,
    public details?: unknown,
    public retryAfter?: number,
  ) {
    super(code);
  }
}
export function requireValue(
  condition: unknown,
  status = 400,
  code = "INVALID_INPUT",
  details?: unknown,
): asserts condition {
  if (!condition) throw new CloudError(status, code, details);
}
export function object(value: unknown): Record<string, unknown> {
  requireValue(value && typeof value === "object" && !Array.isArray(value));
  return value as Record<string, unknown>;
}
export function text(value: unknown, max = 200): string {
  requireValue(
    typeof value === "string" && value.length > 0 && value.length <= max,
  );
  return value;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export const hash = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** 单实例锁不自动抢占；崩溃后由运维确认进程退出，再移除锁，避免双写。 */
export function acquireStateWriter(directory: string) {
  requireValue(path.isAbsolute(directory), 500, "ABSOLUTE_DATA_DIR_REQUIRED");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, ".writer.lock");
  const fd = openSync(lock, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, `${process.pid}\n`);
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    unlinkSync(lock);
    throw error;
  }
  return () => unlinkSync(lock);
}

export function openStore<T>(
  directory: string,
  initial: () => T,
  validate: (state: unknown) => void = () => {},
  validateEngine: () => void = () => {},
) {
  const release = acquireStateWriter(directory);
  const filename = path.join(directory, "state.json");
  let state: T;
  try {
    validateEngine();
    try {
      requireValue(
        statSync(filename).size <= 64 * 1024 * 1024,
        500,
        "INVALID_STORE",
      );
      state = JSON.parse(readFileSync(filename, "utf8")) as T;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      state = initial();
    }
    validate(state);
  } catch (error) {
    release();
    throw error;
  }
  let closed = false;
  return {
    read: () => {
      requireValue(!closed, 503, "SERVICE_CLOSED");
      return state;
    },
    transaction<R>(change: (draft: T) => R): R {
      requireValue(!closed, 503, "SERVICE_CLOSED");
      const draft = structuredClone(state);
      const result = change(draft);
      const bytes = JSON.stringify(draft);
      requireValue(
        Buffer.byteLength(bytes) <= 64 * 1024 * 1024,
        507,
        "STORAGE_LIMIT",
      );
      const temporary = `${filename}.${randomUUID()}.tmp`;
      try {
        const file = openSync(temporary, "wx", 0o600);
        try {
          writeFileSync(file, bytes);
          fsyncSync(file);
        } finally {
          closeSync(file);
        }
        renameSync(temporary, filename);
        // rename 成功即以新状态为准，目录 fsync 失败不继续用旧内存覆盖新文件。
        state = draft;
        const dir = openSync(directory, "r");
        try {
          fsyncSync(dir);
        } finally {
          closeSync(dir);
        }
      } finally {
        try {
          unlinkSync(temporary);
        } catch {
          /* 已完成 rename。 */
        }
      }
      return result;
    },
    close() {
      if (!closed) {
        closed = true;
        release();
      }
    },
  };
}
