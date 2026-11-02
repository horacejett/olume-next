/** 固定RS256名片keyring：离线显式初始化/轮换，在线只签名与公布当前+未到期旧公钥。 */
import { randomUUID } from "node:crypto";
import {
  exportJWK,
  exportPKCS8,
  generateKeyPair,
  importPKCS8,
  importJWK,
  jwtVerify,
  SignJWT,
  type JSONWebKeySet,
  type JWTPayload,
} from "jose";
import {
  keyringPersistence,
  publicKey,
  type KeyringPersistenceOptions,
  type KeyringState,
} from "./persistence.ts";
export interface IdentityKeyringOptions extends KeyringPersistenceOptions {
  now?: () => number;
}
export interface IdentityKeyring {
  ready(): boolean;
  readKeys(): JSONWebKeySet;
  sign(claims: JWTPayload): Promise<string>;
  rotate(): Promise<{ kid: string; revision: number }>;
  summary(): { kid: string; revision: number; previousKeys: number };
  close(): void;
}
const validity = 300_000;
async function material() {
  const pair = await generateKeyPair("RS256", {
    modulusLength: 3072,
    extractable: true,
  });
  return {
    key: publicKey({ ...(await exportJWK(pair.publicKey)), kid: randomUUID() }),
    privatePem: await exportPKCS8(pair.privateKey),
  };
}
async function importCurrent(state: KeyringState): Promise<CryptoKey> {
  const key = await importPKCS8(state.current.privatePem, "RS256");
  const proof = await new SignJWT({ typ: "key-check" })
    .setProtectedHeader({ alg: "RS256", kid: state.current.key.kid })
    .sign(key);
  await jwtVerify(proof, await importJWK(state.current.key, "RS256"), {
    algorithms: ["RS256"],
  });
  return key;
}
export async function openIdentityKeyring(
  options: IdentityKeyringOptions,
  initialize = false,
): Promise<IdentityKeyring | undefined> {
  const persistence = keyringPersistence(options),
    now = options.now ?? Date.now;
  let state = persistence.load();
  if (!state) {
    if (!initialize) return;
    const current = await material();
    options.assertLocked();
    state = {
      version: 1,
      ringId: randomUUID(),
      issuer: options.issuer,
      region: options.region,
      revision: 1,
      updatedAt: now(),
      current,
      previous: [],
    };
    persistence.save(state);
  }
  let current = state,
    key = await importCurrent(state),
    stopped = false,
    rotating = false,
    lastTime = state.updatedAt;
  function time(): number {
    options.assertLocked();
    const value = now();
    if (!Number.isSafeInteger(value) || value < lastTime) {
      stopped = true;
      throw Error("名片时钟回退或无效");
    }
    lastTime = value;
    return value;
  }
  function available(): void {
    if (stopped) throw Error("名片签名不可用");
    time();
  }
  function commit(next: KeyringState): void {
    try {
      persistence.save(next);
      current = next;
    } catch {
      stopped = true;
      throw Error("名片密钥提交失败");
    }
  }
  available();
  return {
    ready() {
      try {
        available();
        return true;
      } catch {
        return false;
      }
    },
    readKeys() {
      available();
      // 过期旧公钥不重新出现；持久清理也使同revision的旧快照恢复检查有依据。
      const previous = current.previous.filter(
        (row) => row.verifyUntil > lastTime,
      );
      if (previous.length !== current.previous.length)
        commit({
          ...current,
          previous,
          revision: current.revision + 1,
          updatedAt: lastTime,
        });
      return {
        keys: structuredClone([
          current.current.key,
          ...previous.map((row) => row.key),
        ]),
      };
    },
    async sign(claims) {
      available();
      const signingKey = key,
        kid = current.current.key.kid;
      if (
        claims.typ !== "identity-card" ||
        claims.iss !== options.issuer ||
        claims.aud !== "cindy-provider-share" ||
        claims.region !== options.region ||
        typeof claims.iat !== "number" ||
        !Number.isSafeInteger(claims.iat) ||
        typeof claims.exp !== "number" ||
        !Number.isSafeInteger(claims.exp) ||
        claims.exp !== claims.iat + 300 ||
        claims.iat > Math.floor(lastTime / 1000) ||
        claims.exp * 1000 <= lastTime
      )
        throw Error("名片签名声明无效");
      try {
        const token = await new SignJWT({ ...claims })
          .setProtectedHeader({ alg: "RS256", typ: "JWT", kid })
          .sign(signingKey);
        available();
        if (claims.exp * 1000 <= lastTime) throw Error("名片签名已过期");
        return token;
      } catch {
        stopped = true;
        throw Error("名片签名失败");
      }
    },
    async rotate() {
      available();
      if (rotating) throw Error("名片轮换正在进行");
      rotating = true;
      try {
        let previous = current.previous.filter(
          (row) => row.verifyUntil > lastTime,
        );
        if (previous.length >= 8) throw Error("名片轮换过于频繁");
        const replacement = await material(),
          imported = await importCurrent({ ...current, current: replacement });
        available();
        previous = current.previous.filter((row) => row.verifyUntil > lastTime);
        commit({
          ...current,
          current: replacement,
          previous: [
            ...previous,
            { key: current.current.key, verifyUntil: lastTime + validity },
          ],
          revision: current.revision + 1,
          updatedAt: lastTime,
        });
        key = imported;
        return { kid: current.current.key.kid, revision: current.revision };
      } finally {
        rotating = false;
      }
    },
    summary() {
      available();
      return {
        kid: current.current.key.kid,
        revision: current.revision,
        previousKeys: current.previous.length,
      };
    },
    close() {
      stopped = true;
    },
  };
}
