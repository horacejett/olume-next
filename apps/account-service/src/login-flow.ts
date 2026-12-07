import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { z } from "zod";
import { ServiceError, type Region } from "./contracts.ts";

export const LOGIN_FLOW_DIRECTORY = "account-login-flow";
export const LOGIN_FLOW_FILE = "flow.sqlite3";
const CAPACITY = 1000;
const MAX_DATABASE_BYTES = 16 * 1024 * 1024;
const MAX_RECORD_BYTES = 8192;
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
export type Authorization = z.infer<typeof browserSchema>;
export type AuthorizationCode = z.infer<typeof codeSchema>;

export interface LoginFlow {
  prune(now: number): void;
  assertCodeCapacity(): void;
  putBrowser(key: string, value: Authorization): void;
  browser(key: string): Authorization | undefined;
  lockBrowser(key: string): void;
  unlockBrowser(key: string): void;
  issueCode(key: string, value: AuthorizationCode, browserKey?: string): void;
  code(key: string): AuthorizationCode | undefined;
  consumeCode(key: string): void;
}

function assertCapacity(count: number) {
  if (count >= CAPACITY) throw new ServiceError("SERVICE_CAPACITY", 503);
}

export function createLoginFlow(): LoginFlow {
  const pending = new Map<string, Authorization>();
  const codes = new Map<string, AuthorizationCode>();
  const busy = new Set<string>();
  return {
    prune(now: number) {
      for (const [key, entry] of pending)
        if (entry.expiresAt + PENDING_RESTART_WINDOW <= now) pending.delete(key);
      for (const [key, entry] of codes)
        if (entry.expiresAt <= now) codes.delete(key);
    },
    assertCodeCapacity() { assertCapacity(codes.size); },
    putBrowser(key: string, authorization: Authorization) {
      assertCapacity(pending.size);
      assertCapacity(codes.size);
      pending.set(key, authorization);
    },
    browser(key: string) { return busy.has(key) ? undefined : pending.get(key); },
    lockBrowser(key: string) { busy.add(key); },
    unlockBrowser(key: string) { busy.delete(key); },
    issueCode(key: string, authorization: AuthorizationCode, browserKey?: string) {
      assertCapacity(codes.size);
      if (browserKey !== undefined) pending.delete(browserKey);
      codes.set(key, authorization);
    },
    code(key: string) { return codes.get(key); },
    consumeCode(key: string) { codes.delete(key); },
  };
}

function checkPrivateFile(file: string, create = false): void {
  const mode = create ? constants.O_RDWR | constants.O_CREAT : constants.O_RDONLY;
  let fd: number;
  try { fd = openSync(file, constants.O_NOFOLLOW | constants.O_NONBLOCK | mode, 0o600); }
  catch (error) {
    if (!create && error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 ||
        (process.getuid && stat.uid !== process.getuid()) || stat.size > MAX_DATABASE_BYTES)
      throw new Error("登录交接文件权限或大小无效");
  } finally { closeSync(fd); }
}

function checkPrivateDirectory(directory: string) {
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid()))
    throw new Error("登录交接目录权限无效");
}

export function invalidateFileLoginFlow(accountDirectory: string) {
  const directory = path.join(accountDirectory, LOGIN_FLOW_DIRECTORY);
  const retired = `${directory}.retired-${randomUUID()}`;
  try {
    checkPrivateDirectory(directory);
    // 整体移走活动库和回滚日志，离线恢复中断不能重新打开半套旧登录数据。
    renameSync(directory, retired);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
    throw error;
  }
  rmSync(retired, { recursive: true, force: true });
}

const BROWSER = 0;
const CODE = 1;
type Kind = typeof BROWSER | typeof CODE;

export function openFileLoginFlow(options: {
  directory: string;
  key: Buffer;
  region: Region;
  origin: string;
}): LoginFlow & { close(): void } {
  // 接受既有 service.lock 下的私有卷。冷备排除短期数据库和并发中断时的日志。
  mkdirSync(options.directory, { mode: 0o700, recursive: true });
  checkPrivateDirectory(options.directory);
  const file = path.join(options.directory, LOGIN_FLOW_FILE);
  checkPrivateFile(file, true);
  checkPrivateFile(`${file}-journal`);
  const database = new DatabaseSync(file);
  try {
    if (database.prepare("PRAGMA journal_mode = DELETE").get()?.journal_mode !== "delete")
      throw new Error("登录交接数据库必须使用回滚日志");
    database.exec(`PRAGMA synchronous = FULL; PRAGMA trusted_schema = OFF; PRAGMA page_size = 4096;
      PRAGMA max_page_count = 4096;
      CREATE TABLE IF NOT EXISTS flows (
        kind INTEGER NOT NULL CHECK(kind IN (0, 1)), digest TEXT NOT NULL CHECK(length(digest) = 43),
        expires_at INTEGER NOT NULL, sealed BLOB NOT NULL CHECK(length(sealed) <= 8192),
        PRIMARY KEY (kind, digest)
      ) STRICT, WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS deadline ON flows (kind, expires_at);`);
    const count = database.prepare("SELECT count(*) AS total FROM flows WHERE kind = ?");
    const find = database.prepare("SELECT expires_at, sealed FROM flows WHERE kind = ? AND digest = ?");
    const insert = database.prepare("INSERT INTO flows (kind, digest, expires_at, sealed) VALUES (?, ?, ?, ?)");
    const remove = database.prepare("DELETE FROM flows WHERE kind = ? AND digest = ?");
    const expire = database.prepare("DELETE FROM flows WHERE kind = ? AND expires_at <= ?");
    const busy = new Set<string>();
    const scope = ["olume-account-login-flow-row-v1", options.region, options.origin];
    const context = (kind: Kind, key: string, expiry: number) => Buffer.from(JSON.stringify([...scope, kind, key, expiry]));
    const slots = (kind: Kind) => assertCapacity(Number(count.get(kind)?.total));
    function transaction(run: () => void) {
      database.exec("BEGIN IMMEDIATE");
      try { run(); database.exec("COMMIT"); }
      catch (error) {
        if (database.isTransaction) database.exec("ROLLBACK");
        throw error;
      }
    }
    function read<T>(kind: Kind, key: string, schema: z.ZodType<T>): T | undefined {
      const row = find.get(kind, key);
      if (!(row?.sealed instanceof Uint8Array) || row.sealed.length < 29 ||
          row.sealed.length > MAX_RECORD_BYTES || typeof row.expires_at !== "number") return;
      try {
        const bytes = row.sealed;
        const decipher = createDecipheriv("aes-256-gcm", options.key, bytes.subarray(0, 12));
        decipher.setAAD(context(kind, key, row.expires_at));
        decipher.setAuthTag(bytes.subarray(12, 28));
        const opened = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]);
        return schema.parse(JSON.parse(opened.toString("utf8")));
      } catch {
        // 行绑定发行源、区域、阶段、索引及期限。异常行不能转为有效授权。
        return;
      }
    }
    function add(kind: Kind, key: string, input: Authorization | AuthorizationCode) {
      const nonce = randomBytes(12);
      const cipher = createCipheriv("aes-256-gcm", options.key, nonce);
      cipher.setAAD(context(kind, key, input.expiresAt));
      const payload = Buffer.concat([cipher.update(JSON.stringify(input)), cipher.final()]);
      if (payload.length + 28 > MAX_RECORD_BYTES) throw new ServiceError("SERVICE_CAPACITY", 503);
      insert.run(kind, key, input.expiresAt, Buffer.concat([nonce, cipher.getAuthTag(), payload]));
    }
    return {
      close: () => database.close(),
      prune(now) {
        transaction(() => {
          expire.run(BROWSER, now - PENDING_RESTART_WINDOW);
          expire.run(CODE, now);
        });
      },
      assertCodeCapacity() { slots(CODE); },
      putBrowser(key, input) {
        slots(BROWSER);
        slots(CODE);
        add(BROWSER, key, input);
      },
      browser: key => busy.has(key) ? undefined : read(BROWSER, key, browserSchema),
      lockBrowser: key => { busy.add(key); },
      unlockBrowser: key => { busy.delete(key); },
      issueCode(key, input, browserKey) {
        slots(CODE);
        if (browserKey === undefined) {
          add(CODE, key, input);
          return;
        }
        transaction(() => {
          if (Number(remove.run(BROWSER, browserKey).changes) !== 1)
            throw new ServiceError("INVALID_AUTHORIZATION", 403);
          add(CODE, key, input);
        });
      },
      code: key => read(CODE, key, codeSchema),
      consumeCode(key) {
        if (Number(remove.run(CODE, key).changes) !== 1) throw new ServiceError("INVALID_AUTH_CODE", 401);
      },
    };
  } catch (error) {
    database.close();
    throw error;
  }
}
