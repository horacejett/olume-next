import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { z } from "zod";
import { ServiceError, type Region } from "./contracts.ts";

export const LOGIN_FLOW_FILE = "account-login-flow.enc";
export const LOGIN_FLOW_TEMP_PREFIX = "account-login-flow-";
const CAPACITY = 1000;
const FILE_LIMIT = 4 * 1024 * 1024;
const PENDING_RESTART_WINDOW = 5 * 60_000;
const bounded = z.string().min(1).max(256);
const digest = z.string().regex(/^[A-Za-z0-9_-]{43}$/);
const expires = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const browserSchema = z.strictObject({
  deviceId: bounded,
  clientType: z.enum(["desktop", "mobile", "web"]),
  redirectUri: z.string().url().max(512),
  challenge: digest,
  state: bounded,
  csrf: bounded,
  cookie: bounded,
  expiresAt: expires,
});
const codeSchema = z.strictObject({
  accountId: bounded,
  gatewayUserId: z.number().int().positive().optional(),
  gatewayDeploymentId: bounded.optional(),
  credentialRevision: bounded.optional(),
  deviceId: bounded,
  challenge: digest,
  expiresAt: expires,
});
const snapshotSchema = z.strictObject({
  version: z.literal(1),
  pending: z.array(z.tuple([digest, browserSchema])).max(CAPACITY),
  codes: z.array(z.tuple([digest, codeSchema])).max(CAPACITY),
});
export type Authorization = z.infer<typeof browserSchema>;
export type AuthorizationCode = z.infer<typeof codeSchema>;
type Snapshot = z.infer<typeof snapshotSchema>;

export function createLoginFlow(initial?: Snapshot, persist?: (snapshot: Snapshot) => void) {
  let pending = new Map(initial?.pending);
  let codes = new Map(initial?.codes);
  const busy = new Set<string>();

  function commit(nextPending = pending, nextCodes = codes) {
    persist?.({ version: 1, pending: [...nextPending], codes: [...nextCodes] });
    pending = nextPending;
    codes = nextCodes;
  }

  return {
    prune(now: number) {
      // 过期检查永远以当前时钟为准，删除过期数据不要求逐请求重写磁盘。
      for (const [key, entry] of pending)
        if (entry.expiresAt + PENDING_RESTART_WINDOW <= now) pending.delete(key);
      for (const [key, entry] of codes)
        if (entry.expiresAt <= now) codes.delete(key);
    },
    assertCodeCapacity() {
      if (codes.size >= CAPACITY) throw new ServiceError("SERVICE_CAPACITY", 503);
    },
    putBrowser(key: string, authorization: Authorization) {
      if (pending.size >= CAPACITY || codes.size >= CAPACITY)
        throw new ServiceError("SERVICE_CAPACITY", 503);
      commit(new Map(pending).set(key, authorization));
    },
    browser(key: string) { return busy.has(key) ? undefined : pending.get(key); },
    lockBrowser(key: string) { busy.add(key); },
    unlockBrowser(key: string) { busy.delete(key); },
    issueCode(key: string, authorization: AuthorizationCode, browserKey?: string) {
      if (codes.size >= CAPACITY) throw new ServiceError("SERVICE_CAPACITY", 503);
      const nextPending = browserKey === undefined ? pending : new Map(pending);
      if (browserKey !== undefined) nextPending.delete(browserKey);
      commit(nextPending, new Map(codes).set(key, authorization));
    },
    code(key: string) { return codes.get(key); },
    consumeCode(key: string) {
      const nextCodes = new Map(codes);
      nextCodes.delete(key);
      commit(pending, nextCodes);
    },
  };
}

export type LoginFlow = ReturnType<typeof createLoginFlow>;

function readSnapshot(file: string): Buffer | undefined {
  let fd: number;
  try {
    fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 ||
        (process.getuid && stat.uid !== process.getuid()) || stat.size > FILE_LIMIT)
      throw new Error("登录交接文件权限或大小无效");
    const buffer = Buffer.alloc(stat.size + 1);
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, null);
      if (n === 0) break;
      size += n;
    }
    if (size !== stat.size) throw new Error("登录交接文件在读取时发生变化");
    return buffer.subarray(0, size);
  } finally { closeSync(fd); }
}

export function openFileLoginFlow(options: {
  file: string;
  key: Buffer;
  region: Region;
  origin: string;
  write: (bytes: Buffer) => void;
}): LoginFlow {
  const scope = Buffer.from(JSON.stringify(["olume-account-login-flow-v1", options.region, options.origin]));
  const bytes = readSnapshot(options.file);
  let initial: Snapshot | undefined;
  if (bytes) {
    try {
      const decipher = createDecipheriv("aes-256-gcm", options.key, bytes.subarray(0, 12));
      decipher.setAAD(scope);
      decipher.setAuthTag(bytes.subarray(12, 28));
      const opened = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
      initial = snapshotSchema.parse(JSON.parse(opened.toString("utf8")));
    } catch {
      // 旧密钥、其他发行源或损坏的短期材料一律拒绝。新登录仍可重新发起。
    }
  }
  return createLoginFlow(initial, (snapshot) => {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", options.key, nonce);
    cipher.setAAD(scope);
    const encrypted = Buffer.concat([cipher.update(JSON.stringify(snapshot)), cipher.final()]);
    if (encrypted.length + 28 > FILE_LIMIT) throw new ServiceError("SERVICE_CAPACITY", 503);
    options.write(Buffer.concat([nonce, cipher.getAuthTag(), encrypted]));
  });
}
