import { randomUUID } from 'node:crypto';
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet, type JWTPayload } from 'jose';
import { z } from 'zod';
import type { CloudPrincipal } from '../../../services/cloud-contract.ts';
import { ServiceError, type Region, type StateStore } from './contracts.ts';
import type { createSessions } from './sessions.ts';

/** 仅供账户服务内部的受信授权源使用，不从请求字段或个人owner推导组织。 */
export interface ConnectionIdentity extends CloudPrincipal {
  membershipId: string;
  organizationId: string;
  membershipRole: 'owner' | 'admin' | 'member';
  accountGeneration: number;
}
export interface ConnectionGrant {
  organizationId: string;
  organizationSlug: string;
  audience: string;
  /** 撤销/重新授予必须更换revision，旧JWT不能随恢复权限复活。 */
  revision: string;
}
/** 材料由宿主显式提供；候选不生成密钥，也不自动借用登录/名片keyring。 */
export interface ConnectionSigner {
  ready(): boolean;
  readKeys(): JSONWebKeySet;
  sign(claims: JWTPayload): Promise<string>;
}
interface Options {
  store: StateStore;
  sessions: Pick<ReturnType<typeof createSessions>, 'authenticate'>;
  issuer: string;
  region: Region;
  signer?: ConnectionSigner;
  authorize?(identity: ConnectionIdentity, audience: string, signal?: AbortSignal): Promise<ConnectionGrant | null>;
  now?: () => number;
}
interface Proof {
  identity: ConnectionIdentity;
  grant: ConnectionGrant;
}
export interface VerifiedConnection extends ConnectionIdentity {
  organizationSlug: string;
  audience: string;
}
const audienceSchema = z.string().max(64).regex(/^[a-z0-9][a-z0-9-]{0,31}:[a-z][a-z0-9-]{0,31}$/);
const requestSchema = z.object({ audience: audienceSchema }).strict();
const grantSchema = z.object({
  organizationId: z.string().min(1).max(256),
  organizationSlug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/),
  audience: audienceSchema,
  revision: z.string().min(1).max(128),
}).strict();
const claimsSchema = z.object({
  typ: z.literal('olume-connection'), sub: z.string().min(1).max(256),
  sid: z.string().min(1).max(256), region: z.enum(['cn', 'global']),
  org_id: z.string().min(1).max(256), org_slug: grantSchema.shape.organizationSlug,
  membership_role: z.enum(['owner', 'admin', 'member']),
  account_generation: z.number().int().nonnegative(), grant_revision: grantSchema.shape.revision,
  aud: audienceSchema, iss: z.string(), iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(), jti: z.string().uuid(),
}).strict();
const TTL_SECONDS = 300;
const MAX_TOKEN_CHARS = 32 * 1024;

function checkCancellation(signal?: AbortSignal): void {
  if (signal?.aborted) throw new ServiceError('USER_CANCELLED', 409);
}
function sameProof(left: Proof, right: Proof): boolean {
  const a = left.identity, b = right.identity;
  return a.ownerId === b.ownerId && a.region === b.region && a.sessionId === b.sessionId &&
    a.deviceId === b.deviceId && a.expiresAt === b.expiresAt && a.membershipId === b.membershipId &&
    a.organizationId === b.organizationId && a.membershipRole === b.membershipRole && a.accountGeneration === b.accountGeneration &&
    left.grant.organizationSlug === right.grant.organizationSlug &&
    left.grant.audience === right.grant.audience && left.grant.revision === right.grant.revision;
}

/** 仅满足公开请求/响应合同；JWT内部claim和在线撤销是明确的OLUME候选合同。 */
export function createConnectionTokens(options: Options) {
  const now = options.now ?? Date.now;
  const connectionIssuer = `${options.issuer.replace(/\/$/, '')}/connections`;

  function authority() {
    try {
      if (options.signer?.ready() && options.authorize)
        return { signer: options.signer, authorize: options.authorize };
    } catch { /* 签名器健康检查失败也关闭能力，不转发内部异常。 */ }
    throw new ServiceError('CONNECTION_AUTHORITY_UNAVAILABLE', 503);
  }
  function identity(sessionId: string): ConnectionIdentity {
    const state = options.store.read();
    const session = Object.hasOwn(state.sessions, sessionId) ? state.sessions[sessionId] : undefined;
    const account = session && Object.hasOwn(state.accounts, session.accountId) ? state.accounts[session.accountId] : undefined;
    if (!session || !account || session.issuer !== options.issuer || session.expiresAt <= now() ||
        account.region !== options.region || account.status !== 'active' ||
        !Number.isSafeInteger(account.statusChangedAt)) throw new ServiceError('UNAUTHORIZED', 401);
    if (account.membership.kind !== 'org' || !account.membership.orgId)
      throw new ServiceError('CONNECTION_FORBIDDEN', 403);
    return { ownerId: session.accountId, region: options.region, sessionId, deviceId: session.deviceId,
      expiresAt: session.expiresAt, membershipId: account.membership.id,
      organizationId: account.membership.orgId, membershipRole: account.membership.role,
      accountGeneration: account.statusChangedAt };
  }
  async function proof(sessionId: string, audience: string, signal?: AbortSignal): Promise<Proof> {
    checkCancellation(signal);
    const before = identity(sessionId);
    let raw: unknown;
    try { raw = await authority().authorize({ ...before }, audience, signal); }
    catch { checkCancellation(signal); throw new ServiceError('CONNECTION_AUTHORITY_UNAVAILABLE', 503); }
    checkCancellation(signal);
    const result = grantSchema.safeParse(raw);
    if (!result.success || result.data.organizationId !== before.organizationId ||
        result.data.audience !== audience || audience.split(':')[0] !== result.data.organizationSlug)
      throw new ServiceError('CONNECTION_FORBIDDEN', 403);
    const captured = { identity: before, grant: result.data };
    const current = { identity: identity(sessionId), grant: result.data };
    if (!sameProof(captured, current)) throw new ServiceError('CONNECTION_FORBIDDEN', 403);
    return current;
  }
  async function verifySignature(token: string, audience: string) {
    if (!audienceSchema.safeParse(audience).success || !token || token.length > MAX_TOKEN_CHARS)
      throw new ServiceError('INVALID_CONNECTION_TOKEN', 401);
    const { signer } = authority();
    const { payload, protectedHeader } = await jwtVerify(token, createLocalJWKSet(signer.readKeys()), {
      algorithms: ['RS256'], issuer: connectionIssuer, audience, currentDate: new Date(now()),
    });
    const claims = claimsSchema.parse(payload);
    const seconds = Math.floor(now() / 1000);
    if (protectedHeader.typ !== 'JWT' || claims.region !== options.region || claims.iat > seconds ||
        claims.exp <= seconds || claims.exp <= claims.iat || claims.exp - claims.iat > TTL_SECONDS)
      throw new ServiceError('INVALID_CONNECTION_TOKEN', 401);
    return claims;
  }
  function matches(claims: z.infer<typeof claimsSchema>, current: Proof): boolean {
    return claims.sid === current.identity.sessionId && claims.sub === current.identity.membershipId &&
      claims.org_id === current.identity.organizationId && claims.membership_role === current.identity.membershipRole &&
      claims.account_generation === current.identity.accountGeneration && claims.org_slug === current.grant.organizationSlug &&
      claims.grant_revision === current.grant.revision && claims.exp * 1000 <= current.identity.expiresAt;
  }

  return {
    async issue(accessToken: string, raw: unknown, signal?: AbortSignal) {
      const { signer } = authority();
      checkCancellation(signal);
      const parsed = requestSchema.safeParse(raw);
      if (!parsed.success) throw new ServiceError('INVALID_PARAMS', 400);
      const { audience } = parsed.data;
      const authenticated = await options.sessions.authenticate(accessToken);
      const before = await proof(authenticated.session.id, audience, signal);
      const issuedAt = Math.floor(now() / 1000);
      const expiresAt = Math.min(issuedAt + TTL_SECONDS, Math.floor(authenticated.expiresAt / 1000), Math.floor(before.identity.expiresAt / 1000));
      if (expiresAt <= issuedAt) throw new ServiceError('UNAUTHORIZED', 401);
      let token: string;
      try {
        token = await signer.sign({
          typ: 'olume-connection', iss: connectionIssuer, sub: before.identity.membershipId, aud: audience,
          iat: issuedAt, exp: expiresAt, jti: randomUUID(), sid: before.identity.sessionId, region: options.region,
          org_id: before.identity.organizationId, org_slug: before.grant.organizationSlug,
          membership_role: before.identity.membershipRole,
          account_generation: before.identity.accountGeneration, grant_revision: before.grant.revision,
        });
        const signed = await verifySignature(token, audience);
        if (!matches(signed, before) || signed.iat !== issuedAt || signed.exp !== expiresAt)
          throw new ServiceError('CONNECTION_AUTHORITY_UNAVAILABLE', 503);
      } catch { checkCancellation(signal); throw new ServiceError('CONNECTION_AUTHORITY_UNAVAILABLE', 503); }
      checkCancellation(signal);
      const after = await proof(before.identity.sessionId, audience, signal);
      if (!sameProof(before, after)) throw new ServiceError('CONNECTION_FORBIDDEN', 403);
      const expiresIn = expiresAt - Math.floor(now() / 1000);
      if (expiresIn <= 0) throw new ServiceError('UNAUTHORIZED', 401);
      return { token, expiresIn, audience };
    },
    async verify(token: string, audience: string): Promise<VerifiedConnection> {
      try {
        const claims = await verifySignature(token, audience);
        const current = await proof(claims.sid, audience);
        if (!matches(claims, current) || claims.exp * 1000 <= now())
          throw new ServiceError('INVALID_CONNECTION_TOKEN', 401);
        return { ...current.identity, expiresAt: claims.exp * 1000,
          organizationSlug: current.grant.organizationSlug, audience };
      } catch { throw new ServiceError('INVALID_CONNECTION_TOKEN', 401); }
    },
  };
}
export type ConnectionTokens = ReturnType<typeof createConnectionTokens>;
