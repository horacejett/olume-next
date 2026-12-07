import type { AuthMembership } from "@cindy/auth-client";
import type { ListModelsResponseV5 } from "@cindy/model-providers";
import type { GatewayImageModel } from "./gateway-model-catalog.ts";

export type Region = "cn" | "global";
export type GatewayMode = "new-api" | "disabled" | "identity-only";
export const TEMPORARY_INTERNATIONAL_DEPLOYMENT_ID = "olume-international";

/** 只读公开资料；同形兼容总控的 CloudAccountProfile，不包含 membership 或认证秘密。 */
export interface AccountPublicProfile {
  ownerId: string;
  region: Region;
  displayName: string;
  avatarUrl: string | null;
}

/** 网关边界只在服务端流转，永远不作为客户端响应体。 */
export interface GatewayAccount {
  id: number;
  username: string;
  displayName: string;
  cookie: string;
  apiKey: string;
}

export type GatewayLoginIdentity = Pick<GatewayAccount, "id" | "displayName">;

export interface GatewayAdapter {
  authenticateIdentity?(username: string, password: string, signal?: AbortSignal): Promise<GatewayLoginIdentity>;
  login(
    username: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<GatewayAccount>;
  models(
    account: GatewayAccount,
    signal?: AbortSignal,
  ): Promise<ListModelsResponseV5>;
  imageModels?(account: GatewayAccount, signal?: AbortSignal): Promise<GatewayImageModel[]>;
  usage(account: GatewayAccount, signal?: AbortSignal): Promise<unknown>;
  balance?(account: GatewayAccount, signal?: AbortSignal): Promise<{
    available: number;
    unit: "CNY" | "USD" | "TOKENS";
  }>;
  infer(
    account: GatewayAccount,
    request: Request,
    path: string,
    assertCurrent?: () => void | Promise<void>,
  ): Promise<Response>;
}

export interface PasswordCredential {
  login: string;
  revision: string;
  algorithm: "scrypt-v1";
  salt: string;
  hash: string;
  createdAt: number;
}

export interface LoginIdentity {
  deploymentId: string;
  gatewayUserId: number;
}

export interface AccountRecord {
  status: "active" | "disabled";
  statusChangedAt: number;
  loginIdentities: LoginIdentity[];
  passwordCredential?: PasswordCredential;
  membership: AuthMembership;
  region: Region;
  displayNameSet?: boolean;
}

export interface GatewayDeployment {
  id: string;
  url: string;
}

export interface GatewayBinding {
  id: string;
  accountId: string;
  deploymentId: string;
  gateway: GatewayAccount;
}

/** 短期 JWT 仍需查会话记录，退出立即失效；推理令牌不直接使用网关 Key。 */
export interface LegacySessionRecord {
  id: string;
  accountId: string;
  deviceId: string;
  issuer: string;
  expiresAt: number;
  refreshHash: string;
  inferenceToken: string;
  previousRefreshHash?: string;
  previousRefreshUntil?: number;
  rotatedTokens?: { accessToken: string; refreshToken: string };
}

export interface SessionRecord extends LegacySessionRecord {
  bindingId: string | null;
  legacySubject?: string;
  legacyAccessUntil?: number;
}

/** 仅用于读取既有密文，不允许新事务继续写 V1。 */
export interface LegacyServiceState {
  version: 1;
  accounts: Record<string, { membership: AuthMembership; gateway: GatewayAccount }>;
  sessions: Record<string, LegacySessionRecord>;
}

export interface LegacyServiceStateV2 {
  version: 2;
  accounts: Record<string, Omit<AccountRecord, "loginIdentities" | "passwordCredential" | "status" | "statusChangedAt">>;
  bindings: Record<string, GatewayBinding>;
  deployments: Record<string, GatewayDeployment>;
  sessions: Record<string, SessionRecord & { bindingId: string }>;
  migratedAt?: number;
}

export interface LegacyServiceStateV3 {
  version: 3;
  accounts: Record<string, Omit<AccountRecord, "passwordCredential" | "status" | "statusChangedAt">>;
  bindings: Record<string, GatewayBinding>;
  deployments: Record<string, GatewayDeployment>;
  sessions: Record<string, SessionRecord>;
  migratedAt?: number;
}

export interface LegacyServiceStateV4 {
  version: 4;
  accounts: Record<string, Omit<AccountRecord, "status" | "statusChangedAt">>;
  bindings: Record<string, GatewayBinding>;
  deployments: Record<string, GatewayDeployment>;
  sessions: Record<string, SessionRecord>;
  migratedAt?: number;
}

export interface ServiceState {
  version: 5;
  accounts: Record<string, AccountRecord>;
  bindings: Record<string, GatewayBinding>;
  deployments: Record<string, GatewayDeployment>;
  sessions: Record<string, SessionRecord>;
  migratedAt?: number;
}

export type StoredState = LegacyServiceState | LegacyServiceStateV2 | LegacyServiceStateV3 | LegacyServiceStateV4 | ServiceState;

export interface SessionAccountSnapshot {
  session: SessionRecord;
  account: AccountRecord;
}

export type AccountStatusSnapshot = Pick<AccountRecord, "region" | "status" | "statusChangedAt">;

export interface StateStore {
  read(): ServiceState;
  openLoginFlow?(origin: string): import("./login-flow.ts").LoginFlow;
  /** 同一已提交版本的会话与账户副本，调用者不能修改持久记录。 */
  readSessionAccount?(sessionId: string): SessionAccountSnapshot | undefined;
  /** 持久资源授权只需要区域、启用状态和代次。 */
  readAccountStatus?(accountId: string): AccountStatusSnapshot | undefined;
  transaction<T>(mutate: (state: ServiceState) => T | Promise<T>): Promise<T>;
}

/** 对外只暴露稳定错误码，不转发网关响应、请求头或内部异常堆栈。 */
export class ServiceError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfter?: number;
  constructor(code: string, status = 400, retryAfter?: number) {
    super(code);
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
  }
}
