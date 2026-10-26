import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  openSync,
  closeSync,
  fsyncSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import { z } from "zod";
import { membershipSchema } from "@cindy/auth-client";
import type { ServiceState, StateStore } from "./contracts.ts";

const stateSchema = z.object({
  version: z.literal(1),
  accounts: z.record(
    z.string(),
    z.object({
      membership: membershipSchema,
      gateway: z.object({
        id: z.number().int().positive(),
        username: z.string(),
        displayName: z.string(),
        cookie: z.string(),
        apiKey: z.string(),
      }),
    }),
  ),
  sessions: z.record(
    z.string(),
    z.object({
      id: z.string(),
      accountId: z.string(),
      deviceId: z.string(),
      issuer: z.string().url(),
      expiresAt: z.number(),
      refreshHash: z.string(),
      inferenceToken: z.string(),
      previousRefreshHash: z.string().optional(),
      previousRefreshUntil: z.number().optional(),
      rotatedTokens: z
        .object({ accessToken: z.string(), refreshToken: z.string() })
        .optional(),
    }),
  ),
});

export function emptyState(): ServiceState {
  return { version: 1, accounts: {}, sessions: {} };
}

/** 串行事务先持久化再发布，写盘失败不会让内存领先于磁盘。 */
export function createStateStore(
  initial: ServiceState = emptyState(),
  persist: (state: ServiceState) => void = () => {},
): StateStore {
  let current = stateSchema.parse(initial);
  let pending: Promise<unknown> = Promise.resolve();
  return {
    read: () => structuredClone(current),
    transaction<T>(
      mutate: (state: ServiceState) => T | Promise<T>,
    ): Promise<T> {
      const task = pending.then(async () => {
        const draft = structuredClone(current);
        const result = await mutate(draft);
        const checked = stateSchema.parse(draft);
        persist(checked);
        current = checked;
        return result;
      });
      pending = task.catch(() => undefined);
      return task;
    },
  };
}

/** AES-GCM 同时保护凭据与文件完整性；损坏或错误密钥必须拒绝启动。 */
export function sealState(state: ServiceState, key: Buffer): Buffer {
  if (key.length !== 32) throw new Error("存储密钥必须是 32 字节");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("olume-account-state-v1"));
  const payload = Buffer.concat([
    cipher.update(JSON.stringify(state), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([nonce, cipher.getAuthTag(), payload]);
}

export function unsealState(bytes: Buffer, key: Buffer): ServiceState {
  if (key.length !== 32 || bytes.length < 29) throw new Error("账户存储无效");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from("olume-account-state-v1"));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const text = Buffer.concat([
    decipher.update(bytes.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
  return stateSchema.parse(JSON.parse(text));
}

/** 仅支持单服务进程；锁文件留存时不猜测持有者，避免并发覆盖用户凭据。 */
export function openFileStore(
  directory: string,
  key: Buffer,
): { store: StateStore; close(): void } {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, "service.lock");
  const lockFd = openSync(lock, "wx", 0o600);
  writeFileSync(lockFd, String(process.pid));
  const file = path.join(directory, "state.enc");
  try {
    let initial = emptyState();
    try {
      initial = unsealState(readFileSync(file), key);
    } catch (error) {
      if (!(
        error instanceof Error &&
        "code" in error &&
        error.code === "ENOENT"
      ))
        throw error;
    }
    const store = createStateStore(initial, (state) => {
      const tmp = path.join(
        directory,
        `state-${randomBytes(12).toString("hex")}.tmp`,
      );
      const fd = openSync(tmp, "wx", 0o600);
      try {
        try {
          writeFileSync(fd, sealState(state, key));
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(tmp, file);
      } finally {
        try {
          unlinkSync(tmp);
        } catch {
          /* rename 成功时临时文件已不存在。 */
        }
      }
      // 文件已 fsync 且原子替换完成。目录同步失败不能让内存回滚到旧版本；
      // 此处不把 rename 后的可选耐久性增强当作事务失败。
      if (process.platform !== "win32") {
        let dirFd: number | undefined;
        try {
          dirFd = openSync(directory, "r");
          fsyncSync(dirFd);
        } catch {
          /* 文件内容已提交；异常断电时仍应检查卷级持久性。 */
        } finally {
          if (dirFd !== undefined) closeSync(dirFd);
        }
      }
    });
    let closed = false;
    return {
      store,
      close() {
        if (closed) return;
        closed = true;
        closeSync(lockFd);
        unlinkSync(lock);
      },
    };
  } catch (error) {
    closeSync(lockFd);
    unlinkSync(lock);
    throw error;
  }
}
