import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { AuthTokenPair } from "@cindy/auth-client";
import {
  ServiceError,
  type AccountRecord,
  type GatewayAccount,
  type Region,
  type SessionRecord,
  type StateStore,
} from "./contracts.ts";

export const digest = (value: string): string =>
  createHash("sha256").update(value).digest("base64url");
export const secret = (): string => randomBytes(32).toString("base64url");
export function equalSecret(a: string, b: string): boolean {
  return timingSafeEqual(Buffer.from(digest(a)), Buffer.from(digest(b)));
}

/** OLUME 会话独立签发与撤销，客户端永远拿不到网关登录 Cookie 和 API Key。 */
export function createSessions(options: {
  store: StateStore;
  signingKey: Uint8Array;
  issuer: string;
  region: Region;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const duration = 30 * 24 * 60 * 60_000;
  const { store } = options;

  async function tokens(
    session: SessionRecord,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const seconds = Math.floor(now() / 1000);
    const accessToken = await new SignJWT({
      sid: session.id,
      region: options.region,
    })
      .setProtectedHeader({ alg: "HS256", typ: "JWT" })
      .setIssuer(options.issuer)
      .setAudience("olume-desktop")
      .setSubject(session.accountId)
      .setIssuedAt(seconds)
      .setExpirationTime(seconds + 3600)
      .sign(options.signingKey);
    const refreshToken = `${session.id}.${secret()}`;
    session.refreshHash = digest(refreshToken);
    return { accessToken, refreshToken };
  }

  function active(
    session: SessionRecord | undefined,
  ): session is SessionRecord {
    return (
      !!session &&
      session.expiresAt > now() &&
      session.issuer === options.issuer &&
      session.accountId.startsWith(`${options.region}:`)
    );
  }

  return {
    async register(account: GatewayAccount): Promise<string> {
      return store.transaction((state) => {
        const accountId = `${options.region}:${account.id}`;
        const existing = state.accounts[accountId];
        const membership = existing?.membership ?? {
          id: randomUUID(),
          passportId: randomUUID(),
          kind: "personal" as const,
          role: "owner" as const,
          displayName: account.displayName,
          email: null,
          orgId: null,
          orgName: null,
        };
        state.accounts[accountId] = {
          gateway: account,
          membership: { ...membership, displayName: account.displayName },
        };
        return accountId;
      });
    },
    async issue(accountId: string, deviceId: string): Promise<AuthTokenPair> {
      return store.transaction(async (state) => {
        const account = state.accounts[accountId];
        if (!account || !accountId.startsWith(`${options.region}:`))
          throw new ServiceError("INVALID_GRANT", 401);
        for (const [id, session] of Object.entries(state.sessions)) {
          if (
            session.expiresAt <= now() ||
            (session.issuer === options.issuer &&
              session.accountId === accountId &&
              session.deviceId === deviceId)
          )
            delete state.sessions[id];
        }
        if (Object.keys(state.sessions).length >= 10_000)
          throw new ServiceError("SERVICE_CAPACITY", 503);
        const session: SessionRecord = {
          id: randomUUID(),
          accountId,
          deviceId,
          issuer: options.issuer,
          expiresAt: now() + duration,
          refreshHash: "",
          inferenceToken: `olume_${secret()}`,
        };
        const pair = await tokens(session);
        state.sessions[session.id] = session;
        return { ...pair, membership: account.membership };
      });
    },
    async refresh(
      refreshToken: string,
      deviceId: string,
    ): Promise<AuthTokenPair> {
      // 事务串行化使同时刷新返回同一对令牌；短暂重试不误伤有效会话。
      const outcome = await store.transaction(async (state) => {
        const session = state.sessions[refreshToken.split(".")[0] ?? ""];
        if (!active(session) || session.deviceId !== deviceId) return null;
        const hash = digest(refreshToken);
        const account = state.accounts[session.accountId];
        if (!account) return null;
        if (hash === session.previousRefreshHash) {
          if (
            (session.previousRefreshUntil ?? 0) >= now() &&
            session.rotatedTokens
          ) {
            return { ...session.rotatedTokens, membership: account.membership };
          }
          delete state.sessions[session.id];
          return null;
        }
        if (hash !== session.refreshHash) return null;
        session.previousRefreshHash = session.refreshHash;
        session.previousRefreshUntil = now() + 30_000;
        session.rotatedTokens = await tokens(session);
        return { ...session.rotatedTokens, membership: account.membership };
      });
      if (!outcome) throw new ServiceError("INVALID_REFRESH_TOKEN", 401);
      return outcome;
    },
    async authenticate(
      token: string,
    ): Promise<{ session: SessionRecord; account: AccountRecord }> {
      try {
        const { payload } = await jwtVerify(token, options.signingKey, {
          algorithms: ["HS256"],
          issuer: options.issuer,
          audience: "olume-desktop",
          currentDate: new Date(now()),
        });
        const state = store.read();
        const session =
          typeof payload.sid === "string"
            ? state.sessions[payload.sid]
            : undefined;
        if (
          !active(session) ||
          payload.sub !== session.accountId ||
          payload.region !== options.region
        )
          throw new Error("invalid");
        const account = state.accounts[session.accountId];
        if (!account) throw new Error("invalid");
        return { session, account };
      } catch {
        throw new ServiceError("UNAUTHORIZED", 401);
      }
    },
    inference(token: string): {
      session: SessionRecord;
      account: AccountRecord;
    } {
      const state = store.read();
      const session = Object.values(state.sessions).find(
        (value) => active(value) && equalSecret(value.inferenceToken, token),
      );
      if (!session || !state.accounts[session.accountId])
        throw new ServiceError("UNAUTHORIZED", 401);
      return { session, account: state.accounts[session.accountId] };
    },
    async revoke(sessionId: string): Promise<void> {
      await store.transaction((state) => {
        delete state.sessions[sessionId];
      });
    },
    async rotateInference(sessionId: string): Promise<string> {
      return store.transaction((state) => {
        const session = state.sessions[sessionId];
        if (!active(session)) throw new ServiceError("UNAUTHORIZED", 401);
        session.inferenceToken = `olume_${secret()}`;
        return session.inferenceToken;
      });
    },
  };
}
