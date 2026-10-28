import { randomBytes, randomUUID, scrypt, timingSafeEqual } from "node:crypto";
import { ServiceError, type PasswordCredential } from "./contracts.ts";

// OWASP scrypt 基线；Node 22 原生异步实现，不阻塞事件循环或增加依赖。
const parameters = { N: 131_072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 };
const dummySalt = randomBytes(16).toString("hex");
const dummyHash = randomBytes(32);
let activeHashes = 0;

async function derive(password: string, salt: string): Promise<Buffer> {
  // 不排无限队列；进程级预算同时约束所有服务实例与不存在的账户探测。
  if (activeHashes >= 2)
    throw new ServiceError("PASSWORD_SERVICE_BUSY", 429, 1);
  activeHashes++;
  try {
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(
        password,
        Buffer.from(salt, "hex"),
        32,
        parameters,
        (error, key) => {
          if (error) reject(error);
          else resolve(key);
        },
      );
    });
  } finally {
    activeHashes--;
  }
}

export function normalizeLogin(value: string): string {
  const login = value.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(login))
    throw new ServiceError("INVALID_LOGIN_NAME");
  return login;
}

function normalizePassword(value: string): string {
  const password = value.normalize("NFC");
  if (
    value.length > 1024 ||
    [...password].length > 128 ||
    password.includes("\0")
  )
    throw new ServiceError("INVALID_PASSWORD");
  return password;
}

export async function createPasswordCredential(
  login: string,
  password: string,
  now: number,
): Promise<PasswordCredential> {
  login = normalizeLogin(login);
  password = normalizePassword(password);
  if (
    [...password].length < 15 ||
    password.trim().length === 0 ||
    password.toLowerCase() === login ||
    /^(.)\1+$/u.test(password)
  )
    throw new ServiceError("INVALID_PASSWORD");
  const salt = randomBytes(16).toString("hex");
  const hash = await derive(password, salt);
  return {
    login,
    revision: randomUUID(),
    algorithm: "scrypt-v1",
    salt,
    hash: hash.toString("hex"),
    createdAt: now,
  };
}

export async function verifyPassword(
  password: string,
  credential?: PasswordCredential,
): Promise<boolean> {
  const hash = await derive(
    normalizePassword(password),
    credential?.salt ?? dummySalt,
  );
  const matches = timingSafeEqual(
    hash,
    credential ? Buffer.from(credential.hash, "hex") : dummyHash,
  );
  return credential !== undefined && matches;
}
