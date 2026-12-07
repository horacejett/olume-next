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
import type { AccountStatusSnapshot, ServiceState, SessionAccountSnapshot, StateStore, StoredState } from "./contracts.ts";
import { stateSchema, storedStateSchema } from "./state-schema.ts";
import { emptyState, prepareState, type StoreOptions } from "./state-migration.ts";
import { LOGIN_FLOW_FILE, LOGIN_FLOW_TEMP_PREFIX, openFileLoginFlow, type LoginFlow } from "./login-flow.ts";
export { emptyState } from "./state-migration.ts";

/** 从同一个调用者持有的状态版本取关联记录，不暴露其他会话与账户。 */
export function selectSessionAccount(state: ServiceState, sessionId: string): SessionAccountSnapshot | undefined {
  if (!Object.hasOwn(state.sessions, sessionId)) return undefined;
  const session = state.sessions[sessionId];
  if (!session || session.id !== sessionId || !Object.hasOwn(state.accounts, session.accountId)) return undefined;
  const account = state.accounts[session.accountId];
  return account ? { session, account } : undefined;
}

export function selectAccountStatus(state: ServiceState, accountId: string): AccountStatusSnapshot | undefined {
  if (!Object.hasOwn(state.accounts, accountId)) return undefined;
  const account = state.accounts[accountId];
  if (!account) return undefined;
  return { region: account.region, status: account.status, statusChangedAt: account.statusChangedAt };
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
    readSessionAccount(sessionId) {
      const snapshot = selectSessionAccount(current, sessionId);
      return snapshot ? structuredClone(snapshot) : undefined;
    },
    readAccountStatus: accountId => selectAccountStatus(current, accountId),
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
export function sealState(state: StoredState, key: Buffer): Buffer {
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

export function unsealState(bytes: Buffer, key: Buffer): StoredState {
  if (key.length !== 32 || bytes.length < 29) throw new Error("账户存储无效");
  const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  decipher.setAAD(Buffer.from("olume-account-state-v1"));
  decipher.setAuthTag(bytes.subarray(12, 28));
  const text = Buffer.concat([
    decipher.update(bytes.subarray(28)),
    decipher.final(),
  ]).toString("utf8");
  return storedStateSchema.parse(JSON.parse(text));
}

/** 仅支持单服务进程；留存的锁必须由运维确认，不能猜测持有者后删除。 */
export function lockDirectory(directory: string): () => void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lock = path.join(directory, "service.lock");
  const fd = openSync(lock, "wx", 0o600);
  try {
    writeFileSync(fd, String(process.pid));
  } catch (error) {
    closeSync(fd);
    unlinkSync(lock);
    throw error;
  }
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    closeSync(fd);
    unlinkSync(lock);
  };
}

export function writeAtomic(file: string, bytes: Buffer, tempPrefix = "state-"): void {
  const directory = path.dirname(file);
  const tmp = path.join(directory, `${tempPrefix}${randomBytes(12).toString("hex")}.tmp`);
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } finally {
    try {
      unlinkSync(tmp);
    } catch { /* rename 成功后临时文件已不存在。 */ }
  }
  // rename 后不将可选目录同步失败误报为事务未提交。
  if (process.platform !== "win32") {
    let dirFd: number | undefined;
    try {
      dirFd = openSync(directory, "r");
      fsyncSync(dirFd);
    } catch { /* 文件已提交；卷级断电耐久性仍由运维检查。 */ }
    finally {
      if (dirFd !== undefined) closeSync(dirFd);
    }
  }
}

/** 备份不可覆盖；中断后的重试只有原始字节相同时才复用备份。 */
export function writeBackup(file: string, bytes: Buffer, reuse = false): void {
  let fd: number;
  try {
    fd = openSync(file, "wx", 0o600);
  } catch (error) {
    if (reuse && isFileError(error, "EEXIST") && readFileSync(file).equals(bytes)) return;
    throw error;
  }
  let complete = false;
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    complete = true;
  } finally {
    closeSync(fd);
    if (!complete) {
      try { unlinkSync(file); } catch { /* 原始数据文件未改动。 */ }
    }
  }
}

export function isFileError(error: unknown, code: string): boolean {
  return error instanceof Error && "code" in error && error.code === code;
}

export function openFileStore(
  directory: string,
  key: Buffer,
  options: StoreOptions,
): { store: StateStore; assertLocked(): void; close(): void } {
  const close = lockDirectory(directory);
  let isOpen = true;
  const file = path.join(directory, "state.enc");
  try {
    let original: Buffer | undefined;
    try { original = readFileSync(file); }
    catch (error) { if (!isFileError(error, "ENOENT")) throw error; }
    const input = original ? unsealState(original, key) : emptyState();
    const initial = prepareState(input, options);
    if (input.version !== 5 && original)
      writeBackup(path.join(directory, `state.v${input.version}-backup.enc`), original, true);
    if (!original || JSON.stringify(initial) !== JSON.stringify(input))
      writeAtomic(file, sealState(initial, key));
    function assertLocked() { if (!isOpen) throw new Error("账户存储已关闭"); }
    const store = createStateStore(initial, (state) => {
      assertLocked();
      writeAtomic(file, sealState(state, key));
    });
    let loginFlow: { origin: string; flow: LoginFlow } | undefined;
    store.openLoginFlow = (origin) => {
      assertLocked();
      if (loginFlow) {
        if (loginFlow.origin !== origin) throw new Error("账户登录发行源已变化");
        return loginFlow.flow;
      }
      const file = path.join(directory, LOGIN_FLOW_FILE);
      const flow = openFileLoginFlow({
        file, key, region: options.region, origin,
        write(bytes) {
          assertLocked();
          writeAtomic(file, bytes, LOGIN_FLOW_TEMP_PREFIX);
        },
      });
      loginFlow = { origin, flow };
      return flow;
    };
    return {
      store,
      assertLocked,
      close() {
        isOpen = false;
        close();
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}
