import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import { SignJWT, jwtVerify } from "jose";
import type { AuthTokenPair } from "@cindy/auth-client";
import type { CloudAccountAuthorization, CloudPrincipal } from "../../../services/cloud-contract.ts";
import { botOwnerKey } from "../../../services/bot-owner-key.ts";
import {
  ServiceError,
  TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID,
  type AccountRecord,
  type AccountStatusSnapshot,
  type AccountPublicProfile,
  type GatewayAccount,
  type GatewayDeployment,
  type GatewayBinding,
  type GatewayLoginIdentity,
  type ServiceState,
  type Region,
  type SessionAccountSnapshot,
  type SessionRecord,
  type StateStore,
  type PasswordCredential,
} from "./contracts.ts";

import { normalizeLogin, verifyPassword } from "./passwords.ts";
import { ensureDeployment } from "./state-migration.ts";
import { selectAccountStatus, selectSessionAccount } from "./store.ts";

import type { IdentityCardProfile } from "./identity-cards.ts";

interface ProfilePatch {
  displayName?: string;
  avatarUrl?: string;
}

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
  deployment?: GatewayDeployment;
  internationalDeployment?: GatewayDeployment;
  now?: () => number;
}) {
  const now = options.now ?? Date.now;
  const duration = 30 * 24 * 60 * 60_000;
  const { store } = options;
  if (options.deployment) ensureDeployment(store.read(), options.deployment);
  if (options.internationalDeployment) ensureDeployment(store.read(), options.internationalDeployment);

  function requireDeployment(): GatewayDeployment {
    if (!options.deployment) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
    return options.deployment;
  }

  function deploymentFor(account: AccountRecord | undefined): GatewayDeployment | undefined {
    if (options.region === "cn" && account?.loginIdentities.some((identity) =>
      identity.deploymentId === TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID))
      return options.internationalDeployment;
    return options.deployment;
  }

  async function tokens(
    session: SessionRecord,
    account: AccountRecord,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    const seconds = Math.floor(now() / 1000);
    const accessToken = await new SignJWT({
      sid: session.id,
      region: options.region,
      // 保留内部sub兼容已有服务；客户端以显式附加合同核对公开membership。
      olume_membership_v: 1,
      membership_id: account.membership.id,
      ctx: account.membership.kind,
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
    account: AccountStatusSnapshot | undefined,
  ): session is SessionRecord {
    return (
      !!session &&
      session.expiresAt > now() &&
      session.issuer === options.issuer &&
      account?.region === options.region &&
      account.status === "active"
    );
  }

  function activeInState(session: SessionRecord | undefined, state: ServiceState): session is SessionRecord {
    return active(session, session ? state.accounts[session.accountId] : undefined);
  }

  function currentSession(sessionId: string): SessionAccountSnapshot | undefined {
    const snapshot = store.readSessionAccount
      ? store.readSessionAccount(sessionId)
      : selectSessionAccount(store.read(), sessionId);
    if (!snapshot || snapshot.session.id !== sessionId || !active(snapshot.session, snapshot.account)) return undefined;
    return snapshot;
  }

  function findBinding(state: ServiceState, accountId: string): GatewayBinding | undefined {
    const deploymentId = deploymentFor(state.accounts[accountId])?.id;
    return Object.values(state.bindings).find((binding) =>
      binding.accountId === accountId && binding.deploymentId === deploymentId,
    );
  }

  function resolveLoginIdentity(state: ServiceState, gateway: GatewayLoginIdentity, deploymentId?: string) {
    if (!Number.isSafeInteger(gateway.id) || gateway.id <= 0)
      throw new ServiceError("GATEWAY_CONTRACT_CHANGED", 502);
    const deployment = deploymentId === options.internationalDeployment?.id && options.internationalDeployment
      ? options.internationalDeployment : requireDeployment();
    if (deploymentId !== undefined && deployment.id !== deploymentId)
      throw new ServiceError("GATEWAY_DEPLOYMENT_CHANGED", 409);
    ensureDeployment(state, deployment);
    const existing = Object.entries(state.accounts).find(([, account]) =>
      account.loginIdentities.some((identity) =>
        identity.deploymentId === deployment.id && identity.gatewayUserId === gateway.id),
    );
    if (existing) {
      const [accountId, account] = existing;
      if (account.region !== options.region)
        throw new ServiceError("GATEWAY_ACCOUNT_REGION_MISMATCH", 409);
      if (account.status !== "active") throw new ServiceError("INVALID_CREDENTIALS", 401);
      return { accountId, account, deployment, created: false };
    }
    // 已作为模型绑定的身份不能用来接管既有账户，也不能在未核对归属时创建第二个账户。
    if (Object.values(state.bindings).some((binding) =>
      binding.deploymentId === deployment.id && binding.gateway.id === gateway.id))
      throw new ServiceError("LOGIN_IDENTITY_NOT_ENROLLED", 409);
    const accountId = randomUUID();
    const account: AccountRecord = {
      status: "active", statusChangedAt: now(), region: options.region,
      loginIdentities: [{ deploymentId: deployment.id, gatewayUserId: gateway.id }],
      membership: {
        id: randomUUID(), passportId: randomUUID(), kind: "personal", role: "owner",
        displayName: gateway.displayName, email: null, orgId: null, orgName: null,
      },
    };
    state.accounts[accountId] = account;
    return { accountId, account, deployment, created: true };
  }

  function requireSession(state: ServiceState, id: string): SessionRecord {
    const session = state.sessions[id];
    if (!activeInState(session, state)) throw new ServiceError("UNAUTHORIZED", 401);
    return session;
  }

  function matchesActor(session: SessionRecord, actor: CloudPrincipal): boolean {
    return actor.ownerId === session.accountId && actor.region === options.region &&
      actor.sessionId === session.id && actor.deviceId === session.deviceId &&
      Number.isFinite(actor.expiresAt) && actor.expiresAt > now();
  }

  function requireActor(state: ServiceState, actor: CloudPrincipal): SessionRecord {
    const session = requireSession(state, actor.sessionId);
    if (!matchesActor(session, actor))
      throw new ServiceError("UNAUTHORIZED", 401);
    return session;
  }

  function requireCurrentActor(actor: CloudPrincipal): SessionAccountSnapshot {
    const snapshot = currentSession(actor.sessionId);
    if (!snapshot || !matchesActor(snapshot.session, actor))
      throw new ServiceError("UNAUTHORIZED", 401);
    return snapshot;
  }

  function resolveGateway(state: ServiceState, session: SessionRecord): GatewayAccount {
    const deployment = deploymentFor(state.accounts[session.accountId]);
    if (!deployment) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
    const binding = session.bindingId ? state.bindings[session.bindingId] : undefined;
    if (!binding || binding.accountId !== session.accountId ||
        binding.deploymentId !== deployment.id)
      throw new ServiceError("GATEWAY_BINDING_REQUIRED", 409);
    return binding.gateway;
  }

  function isSessionActiveSync(identity: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId" | "sessionId">): boolean {
    if (identity.region !== options.region) return false;
    const snapshot = currentSession(identity.sessionId);
    return !!snapshot && snapshot.session.accountId === identity.ownerId && snapshot.session.deviceId === identity.deviceId;
  }

  function accountAuthorization(
    account: AccountStatusSnapshot | undefined, region: Region,
  ): CloudAccountAuthorization | null {
    if (!account || account.region !== region || !Number.isSafeInteger(account.statusChangedAt)) return null;
    return { active: account.status === "active", generation: account.statusChangedAt };
  }

  return {
    isSessionActiveSync,
    deploymentFor,
    /** 当前会话绑定的最小会员身份；不向业务模块暴露账户正本。 */
    readMembership(actor: CloudPrincipal): Pick<AccountRecord['membership'], 'id' | 'kind'> {
      const { account: { membership } } = requireCurrentActor(actor);
      return { id: membership.id, kind: membership.kind };
    },
    /** 仅会员公开字段；subject来自membership.id，绝不是内部ownerId或请求自报。 */
    readIdentityCardProfile(actor: CloudPrincipal): IdentityCardProfile {
      const { account } = requireCurrentActor(actor);
      return { subject: account.membership.id, displayName: account.membership.displayName,
        avatarUrl: account.membership.avatarUrl ?? null, region: account.region };
    },
    /** 最小只读视图；持久分享不能用旧登录会话代替账户状态检查。 */
    readAccountAuthorization(
      identity: Pick<CloudPrincipal, "ownerId" | "region">,
    ): CloudAccountAuthorization | null {
      if (identity.region !== options.region) return null;
      const account = store.readAccountStatus
        ? store.readAccountStatus(identity.ownerId)
        : selectAccountStatus(store.read(), identity.ownerId);
      return accountAuthorization(account, identity.region);
    },
    /** 独立 BOT 服务的请求级投影，同一快照复核会话及关联账号的现行授权。 */
    readAccountAuthorizations(actor: CloudPrincipal, ownerKeys: readonly string[]) {
      const state = store.read();
      requireActor(state, actor);
      const selected = new Set(ownerKeys);
      const result = new Map<string, CloudAccountAuthorization | null>();
      for (const [ownerId, account] of Object.entries(state.accounts)) {
        if (account.region !== actor.region) continue;
        const identity = { ownerId, region: actor.region };
        const key = botOwnerKey(identity);
        if (selected.has(key)) result.set(key, accountAuthorization(account, identity.region));
      }
      return ownerKeys.map(ownerKey => ({ ownerKey, access: result.get(ownerKey) ?? null }));
    },
    /** 供加密推送注册表逐次复核；使用持久会话期限，不沿用注册时的 JWT 到期时间。 */
    async isSessionActive(
      identity: Pick<CloudPrincipal, "ownerId" | "region" | "deviceId" | "sessionId">,
    ): Promise<boolean> {
      return isSessionActiveSync(identity);
    },
    async registerIdentity(gateway: GatewayLoginIdentity, expiresAt: number, signal?: AbortSignal, deploymentId?: string): Promise<string> {
      return store.transaction((state) => {
        if (signal?.aborted || expiresAt <= now()) throw new ServiceError("AUTHORIZATION_EXPIRED", 401);
        const { accountId, account } = resolveLoginIdentity(state, gateway, deploymentId);
        if (!account.displayNameSet) account.membership.displayName = gateway.displayName;
        return accountId;
      });
    },
    /** 保留已带模型绑定的内部夹具合同。托管登录使用 registerIdentity。 */
    async register(gateway: GatewayAccount, signal?: AbortSignal): Promise<string> {
      return store.transaction((state) => {
        if (signal?.aborted) throw new ServiceError("USER_CANCELLED", 409);
        const { accountId, account, deployment, created } = resolveLoginIdentity(state, gateway);
        if (!created) {
          const binding = findBinding(state, accountId);
          if (binding?.gateway.id === gateway.id) binding.gateway = gateway;
          if (!account.displayNameSet) account.membership.displayName = gateway.displayName;
          return accountId;
        }
        const bindingId = randomUUID();
        state.bindings[bindingId] = {
          id: bindingId, accountId, deploymentId: deployment.id, gateway,
        };
        return accountId;
      });
    },
    async issue(accountId: string, deviceId: string, gatewayUserId?: number, credentialRevision?: string, gatewayDeploymentId?: string): Promise<AuthTokenPair> {
      return store.transaction(async (state) => {
        const account = state.accounts[accountId];
        const binding = findBinding(state, accountId);
        const verifiedDeploymentId = gatewayDeploymentId ?? options.deployment?.id;
        if (!account || account.status !== "active" || account.region !== options.region ||
            (gatewayUserId !== undefined && !account.loginIdentities.some((identity) =>
              identity.deploymentId === verifiedDeploymentId && identity.gatewayUserId === gatewayUserId)) ||
            (credentialRevision !== undefined && account.passwordCredential?.revision !== credentialRevision))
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
          bindingId: binding?.id ?? null,
          deviceId,
          issuer: options.issuer,
          expiresAt: now() + duration,
          refreshHash: "",
          inferenceToken: `olume_${secret()}`,
        };
        const pair = await tokens(session, account);
        state.sessions[session.id] = session;
        return { ...pair, membership: account.membership };
      });
    },
    async enrollPassword(
      gateway: GatewayLoginIdentity, credential: PasswordCredential, expiresAt: number, signal?: AbortSignal, deploymentId?: string,
    ): Promise<string> {
      return store.transaction((state) => {
        if (signal?.aborted || expiresAt <= now()) throw new ServiceError("AUTHORIZATION_EXPIRED", 401);
        const { accountId, account } = resolveLoginIdentity(state, gateway, deploymentId);
        if (account.passwordCredential) throw new ServiceError("PASSWORD_ALREADY_ENROLLED", 409);
        if (Object.values(state.accounts).some((item) => item.passwordCredential?.login === credential.login))
          throw new ServiceError("LOGIN_NAME_UNAVAILABLE", 409);
        account.passwordCredential = credential;
        // 新认证器绑定后撤销已有会话；普通 bearer 不能进入本路径。
        for (const [id, session] of Object.entries(state.sessions)) {
          if (session.accountId === accountId) delete state.sessions[id];
        }
        return accountId;
      });
    },
    async passwordLogin(login: string, password: string) {
      let normalized: string;
      try { normalized = normalizeLogin(login); }
      catch { normalized = ""; }
      const existing = Object.entries(store.read().accounts).find(([, account]) =>
        account.region === options.region && account.status === "active" && account.passwordCredential?.login === normalized,
      );
      const credential = existing?.[1].passwordCredential;
      if (!await verifyPassword(password, credential) || !existing || !credential)
        throw new ServiceError("INVALID_CREDENTIALS", 401);
      return { accountId: existing[0], credentialRevision: credential.revision };
    },
    async refresh(
      refreshToken: string,
      deviceId: string,
    ): Promise<AuthTokenPair> {
      // 事务串行化使同时刷新返回同一对令牌；短暂重试不误伤有效会话。
      const outcome = await store.transaction(async (state) => {
        const session = state.sessions[refreshToken.split(".")[0] ?? ""];
        if (!activeInState(session, state) || session.deviceId !== deviceId) return null;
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
        session.rotatedTokens = await tokens(session, account);
        return { ...session.rotatedTokens, membership: account.membership };
      });
      if (!outcome) throw new ServiceError("INVALID_REFRESH_TOKEN", 401);
      return outcome;
    },
    async authenticate(
      token: string,
    ): Promise<{ session: SessionRecord; account: AccountRecord; expiresAt: number }> {
      try {
        const { payload } = await jwtVerify(token, options.signingKey, {
          algorithms: ["HS256"],
          issuer: options.issuer,
          audience: "olume-desktop",
          currentDate: new Date(now()),
        });
        if (typeof payload.sid !== "string" || payload.region !== options.region ||
            typeof payload.exp !== "number" || !Number.isFinite(payload.exp))
          throw new Error("invalid");
        const snapshot = currentSession(payload.sid);
        if (!snapshot) throw new Error("invalid");
        const { session, account } = snapshot;
        const currentSubject = payload.sub === session.accountId;
        const legacySubject = payload.sub === session.legacySubject &&
          (session.legacyAccessUntil ?? 0) > now();
        if (!currentSubject && !legacySubject) throw new Error("invalid");
        if (payload.olume_membership_v !== undefined &&
            (payload.olume_membership_v !== 1 || payload.membership_id !== account.membership.id ||
              payload.ctx !== account.membership.kind)) throw new Error("invalid");
        return { session, account, expiresAt: Math.min(payload.exp * 1000, session.expiresAt) };
      } catch {
        throw new ServiceError("UNAUTHORIZED", 401);
      }
    },
    inference(token: string): {
      session: SessionRecord;
      account: AccountRecord;
      gateway: GatewayAccount;
    } {
      const state = store.read();
      const session = Object.values(state.sessions).find(
        (value) => activeInState(value, state) && equalSecret(value.inferenceToken, token),
      );
      if (!session || !state.accounts[session.accountId])
        throw new ServiceError("UNAUTHORIZED", 401);
      return {
        session,
        account: state.accounts[session.accountId],
        gateway: resolveGateway(state, session),
      };
    },
    gateway(sessionId: string): GatewayAccount {
      const state = store.read();
      return resolveGateway(state, requireSession(state, sessionId));
    },
    binding(sessionId: string) {
      const state = store.read();
      const session = requireSession(state, sessionId);
      const deployment = deploymentFor(state.accounts[session.accountId]);
      if (!deployment) return { deploymentId: null, binding: null, configured: false };
      const binding = findBinding(state, session.accountId);
      return {
        deploymentId: deployment.id,
        binding: binding ? {
          id: binding.id,
          gatewayUserId: binding.gateway.id,
          username: binding.gateway.username,
        } : null,
      };
    },
    async rebind(
      sessionId: string,
      expectedBindingId: string | null,
      gateway: GatewayAccount,
      signal?: AbortSignal,
    ): Promise<void> {
      await store.transaction((state) => {
        const session = requireSession(state, sessionId);
        if (signal?.aborted) throw new ServiceError("USER_CANCELLED", 409);
        const deployment = deploymentFor(state.accounts[session.accountId]);
        if (!deployment) throw new ServiceError("GATEWAY_NOT_CONFIGURED", 503);
        ensureDeployment(state, deployment);
        const current = findBinding(state, session.accountId);
        if ((current?.id ?? null) !== expectedBindingId)
          throw new ServiceError("GATEWAY_BINDING_CHANGED", 409);
        const conflict = Object.values(state.bindings).find((binding) =>
          binding.deploymentId === deployment.id && binding.gateway.id === gateway.id &&
          binding.accountId !== session.accountId,
        );
        if (conflict) throw new ServiceError("GATEWAY_BINDING_IN_USE", 409);
        const id = current?.gateway.id === gateway.id ? current.id : randomUUID();
        if (current && current.id !== id) delete state.bindings[current.id];
        state.bindings[id] = {
          id, accountId: session.accountId, deploymentId: deployment.id, gateway,
        };
        session.bindingId = id;
        session.inferenceToken = `olume_${secret()}`;
      });
    },
    async updateProfile(sessionId: string, patch: ProfilePatch, signal?: AbortSignal) {
      return store.transaction((state) => {
        const session = requireSession(state, sessionId);
        if (signal?.aborted) throw new ServiceError("USER_CANCELLED", 409);
        const account = state.accounts[session.accountId];
        if (account.membership.kind !== "personal")
          throw new ServiceError("PROFILE_NOT_SUPPORTED", 403);
        if (patch.displayName !== undefined) {
          account.membership.displayName = patch.displayName;
          account.displayNameSet = true;
        }
        if (patch.avatarUrl !== undefined) account.membership.avatarUrl = patch.avatarUrl;
        return account.membership;
      });
    },
    async revoke(sessionId: string): Promise<void> {
      await store.transaction((state) => {
        delete state.sessions[sessionId];
      });
    },
    async revokeDeviceSessions(actor: CloudPrincipal, deviceId: string): Promise<void> {
      await store.transaction((state) => {
        // actor 来自可信鉴权注入；必须在执行事务时重验，不能沿用排队前的会话状态。
        const current = requireActor(state, actor);
        // owner 与区域已由当前账户核实，连同其他 issuer 遗留的同设备会话一并撤销。
        for (const [id, session] of Object.entries(state.sessions)) {
          if (session.accountId === current.accountId && session.deviceId === deviceId)
            delete state.sessions[id];
        }
      });
    },
    async readAccountProfile(actor: CloudPrincipal): Promise<AccountPublicProfile> {
      const { session, account } = requireCurrentActor(actor);
      return {
        ownerId: session.accountId,
        region: account.region,
        displayName: account.membership.displayName,
        avatarUrl: account.membership.avatarUrl ?? null,
      };
    },
    async rotateInference(sessionId: string): Promise<string> {
      return store.transaction((state) => {
        const session = state.sessions[sessionId];
        if (!activeInState(session, state)) throw new ServiceError("UNAUTHORIZED", 401);
        session.inferenceToken = `olume_${secret()}`;
        return session.inferenceToken;
      });
    },
  };
}
