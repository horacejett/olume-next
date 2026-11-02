/** 名片专有密文；与账户state分域，不复用access签名密钥。 */
import {
  createCipheriv,
  createDecipheriv,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { JWK } from "jose";
import { record, text } from "../protocol.ts";
export interface PublicKey {
  kid: string;
  kty: "RSA";
  n: string;
  e: string;
  alg: "RS256";
  use: "sig";
}
export interface RetiredKey {
  key: PublicKey;
  verifyUntil: number;
}
export interface KeyringState {
  version: 1;
  ringId: string;
  issuer: string;
  region: "cn" | "global";
  revision: number;
  updatedAt: number;
  current: { key: PublicKey; privatePem: string };
  previous: RetiredKey[];
}
export interface KeyringPersistenceOptions {
  directory: string;
  issuer: string;
  region: "cn" | "global";
  storageKey: Uint8Array;
  /** 宿主必须持有该data目录的单实例锁；关闭后应抛错。 */
  assertLocked(): void;
}
export const KEYRING_FILE = "identity-card-keys.enc";
export const KEYRING_MARKER = "identity-card-keys.required";
const format = "olume-identity-card-keys-v1";
const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const time = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) >= 0;
export function publicKey(value: JWK): PublicKey {
  if (
    value.kty !== "RSA" ||
    !text(value.kid) ||
    !text(value.n, 2048) ||
    !text(value.e, 16) ||
    ["d", "p", "q", "dp", "dq", "qi", "oth"].some((name) => name in value) ||
    (value.alg !== undefined && value.alg !== "RS256") ||
    (value.use !== undefined && value.use !== "sig")
  )
    throw Error("名片公钥无效");
  return {
    kty: "RSA",
    kid: value.kid!,
    n: value.n!,
    e: value.e!,
    alg: "RS256",
    use: "sig",
  };
}
function validPublic(value: unknown): value is PublicKey {
  if (!record(value)) return false;
  try {
    publicKey(value);
    return value.alg === "RS256" && value.use === "sig";
  } catch {
    return false;
  }
}
function decode(
  value: unknown,
  options: KeyringPersistenceOptions,
): KeyringState {
  if (
    !record(value) ||
    value.version !== 1 ||
    typeof value.ringId !== "string" ||
    !uuid.test(value.ringId) ||
    value.issuer !== options.issuer ||
    value.region !== options.region ||
    !time(value.revision) ||
    value.revision < 1 ||
    !time(value.updatedAt) ||
    !record(value.current) ||
    !validPublic(value.current.key) ||
    !(
      typeof value.current.privatePem === "string" &&
      value.current.privatePem.length <= 16384 &&
      /^-----BEGIN PRIVATE KEY-----\n[\s\S]+\n-----END PRIVATE KEY-----$/.test(
        value.current.privatePem,
      )
    ) ||
    !Array.isArray(value.previous) ||
    value.previous.length > 8
  )
    throw Error("名片密钥状态损坏");
  const kids = new Set([value.current.key.kid]);
  for (const previous of value.previous) {
    if (
      !record(previous) ||
      !validPublic(previous.key) ||
      !time(previous.verifyUntil) ||
      kids.has(previous.key.kid)
    )
      throw Error("名片旧公钥损坏");
    kids.add(previous.key.kid);
  }
  const state = value as unknown as KeyringState;
  return {
    ...state,
    current: {
      key: publicKey(state.current.key),
      privatePem: state.current.privatePem,
    },
    previous: state.previous.map((row) => ({
      key: publicKey(row.key),
      verifyUntil: row.verifyUntil,
    })),
  };
}
function privateBytes(file: string, maximum: number): Buffer | undefined {
  let stat;
  try {
    stat = lstatSync(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.size > maximum ||
    (process.platform !== "win32" && (stat.mode & 0o077) !== 0)
  )
    throw Error("名片密钥文件权限或类型无效");
  const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const opened = fstatSync(fd);
    if (
      opened.dev !== stat.dev ||
      opened.ino !== stat.ino ||
      opened.size !== stat.size ||
      opened.mode !== stat.mode ||
      opened.nlink !== 1
    )
      throw Error("名片密钥读取期间被替换");
    return readFileSync(fd);
  } finally {
    closeSync(fd);
  }
}
function atomic(file: string, bytes: Buffer): void {
  const temporary = file + "." + randomUUID() + ".tmp";
  try {
    const fd = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(fd, bytes);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temporary, file);
    if (process.platform !== "win32") {
      const directory = openSync(path.dirname(file), "r");
      try {
        fsyncSync(directory);
      } finally {
        closeSync(directory);
      }
    }
  } finally {
    try {
      unlinkSync(temporary);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
}
export function keyringPersistence(options: KeyringPersistenceOptions) {
  if (!path.isAbsolute(options.directory) || options.storageKey.length !== 32)
    throw Error("名片密钥配置无效");
  const directory = lstatSync(options.directory);
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    (process.platform !== "win32" && (directory.mode & 0o077) !== 0)
  )
    throw Error("名片密钥目录无效");
  const file = path.join(options.directory, KEYRING_FILE),
    marker = path.join(options.directory, KEYRING_MARKER);
  const context = Buffer.from(
    format + "\0" + options.issuer + "\0" + options.region,
  );
  const key = Buffer.from(
    hkdfSync("sha256", options.storageKey, Buffer.from(format), context, 32),
  );
  return {
    load(): KeyringState | undefined {
      options.assertLocked();
      const bytes = privateBytes(file, 128 * 1024),
        required = privateBytes(marker, 128);
      if (!bytes) {
        if (required) throw Error("已初始化的名片密钥丢失");
        return;
      }
      if (bytes.length < 29) throw Error("名片密文无效");
      const decipher = createDecipheriv(
        "aes-256-gcm",
        key,
        bytes.subarray(0, 12),
      );
      decipher.setAAD(context);
      decipher.setAuthTag(bytes.subarray(12, 28));
      const state = decode(
        JSON.parse(
          Buffer.concat([
            decipher.update(bytes.subarray(28)),
            decipher.final(),
          ]).toString("utf8"),
        ),
        options,
      );
      if (required && required.toString("utf8") !== state.ringId + "\n")
        throw Error("名片密钥实例不匹配");
      // 初次密文提交后marker写入失败可以显式重试，绝不生成替代key。
      if (!required) atomic(marker, Buffer.from(state.ringId + "\n"));
      return state;
    },
    save(state: KeyringState): void {
      options.assertLocked();
      decode(state, options);
      const required = privateBytes(marker, 128);
      if (required && required.toString("utf8") !== state.ringId + "\n")
        throw Error("名片密钥实例不匹配");
      const nonce = randomBytes(12),
        cipher = createCipheriv("aes-256-gcm", key, nonce);
      cipher.setAAD(context);
      const bytes = Buffer.concat([
        cipher.update(JSON.stringify(state), "utf8"),
        cipher.final(),
      ]);
      atomic(file, Buffer.concat([nonce, cipher.getAuthTag(), bytes]));
      if (!privateBytes(marker, 128))
        atomic(marker, Buffer.from(state.ringId + "\n"));
    },
  };
}
