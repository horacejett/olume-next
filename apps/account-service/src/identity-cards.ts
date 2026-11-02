/** v121身份名片合同。支持宿主注入的RSA材料或持久keyring，不改变HS256登录令牌。 */
import {
  SignJWT,
  createLocalJWKSet,
  jwtVerify,
  type JWK,
  type JWTPayload,
  type JSONWebKeySet,
} from "jose";
import { z } from "zod";
import type { Region } from "./contracts.ts";

export interface IdentityCardProfile {
  subject: string;
  displayName: string;
  avatarUrl: string | null;
  region: Region;
}
export interface IdentityCardKey {
  privateKey: CryptoKey;
  publicJwk: JWK;
}
export interface IdentityCardSigner {
  ready(): boolean;
  readKeys(): JSONWebKeySet;
  sign(claims: JWTPayload): Promise<string>;
}
export interface IdentityCardIssuer {
  ready(): boolean;
  readKeys(): JSONWebKeySet;
  issue(
    profile: IdentityCardProfile,
    input: unknown,
  ): Promise<{ card: string; expiresAt: string }>;
}
const requestSchema = z
  .object({
    audience: z.literal("cindy-provider-share"),
    purpose: z.enum(["share-link", "share-request", "share-session"]),
    nonce: z.string().min(1).max(128),
  })
  .strict();

/** 启动即核对公私钥一致，避免名片签发成功但同宿主无法验签。 */
export async function createIdentityCardIssuer(
  material: IdentityCardKey,
  issuer: string,
  now: () => number = Date.now,
): Promise<IdentityCardIssuer> {
  const jwk = structuredClone(material.publicJwk),
    key = material.privateKey;
  const algorithm = key.algorithm as RsaHashedKeyAlgorithm;
  if (
    key.type !== "private" ||
    !key.usages.includes("sign") ||
    algorithm.name !== "RSASSA-PKCS1-v1_5" ||
    algorithm.hash?.name !== "SHA-256" ||
    algorithm.modulusLength < 2048 ||
    jwk.kty !== "RSA" ||
    typeof jwk.kid !== "string" ||
    !jwk.kid ||
    jwk.kid.length > 128 ||
    (jwk.alg !== undefined && jwk.alg !== "RS256") ||
    (jwk.use !== undefined && jwk.use !== "sig") ||
    ["d", "p", "q", "dp", "dq", "qi", "oth"].some((field) => field in jwk)
  )
    throw Error("名片签名材料无效");
  const publicKeys = {
    keys: [
      {
        kty: "RSA",
        n: jwk.n,
        e: jwk.e,
        kid: jwk.kid,
        alg: "RS256",
        use: "sig",
      },
    ],
  };
  const seconds = Math.floor(now() / 1000);
  const proof = await new SignJWT({ typ: "key-check" })
    .setProtectedHeader({ alg: "RS256", kid: jwk.kid })
    .setIssuer(issuer)
    .setAudience("olume-key-check")
    .setIssuedAt(seconds)
    .setExpirationTime(seconds + 60)
    .sign(key);
  await jwtVerify(proof, createLocalJWKSet(publicKeys), {
    algorithms: ["RS256"],
    issuer,
    audience: "olume-key-check",
    currentDate: new Date(now()),
  });
  let ready = true;
  return createIdentityCardIssuerFromSigner({
    ready: () => ready,
    readKeys: () => structuredClone(publicKeys),
    async sign(claims) {
      try {
        return await new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: jwk.kid, typ: "JWT" }).sign(key);
      } catch { ready = false; throw Error("名片签名失败"); }
    },
  }, issuer, now);
}

/** 会员映射和名片声明只维护一份；密钥来源负责签名、轮换及健康状态。 */
export function createIdentityCardIssuerFromSigner(
  signer: IdentityCardSigner, issuer: string, now: () => number = Date.now,
): IdentityCardIssuer {
  return {
    ready: () => signer.ready(),
    readKeys: () => signer.readKeys(),
    async issue(profile, raw) {
      if (!signer.ready()) throw Error("名片签名不可用");
      const input = requestSchema.parse(raw), issuedAt = Math.floor(now() / 1000), expiresAt = issuedAt + 300;
      const card = await signer.sign({ typ: "identity-card", name: profile.displayName, picture: profile.avatarUrl,
        region: profile.region, purpose: input.purpose, nonce: input.nonce,
        iss: issuer, aud: input.audience, sub: profile.subject, iat: issuedAt, exp: expiresAt });
      if (!signer.ready()) throw Error("名片签名不可用");
      return { card, expiresAt: new Date(expiresAt * 1000).toISOString() };
    },
  };
}
