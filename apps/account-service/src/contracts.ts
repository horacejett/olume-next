import type { AuthMembership } from "@cindy/auth-client";
import type { ListModelsResponseV5 } from "@cindy/model-providers";

export type Region = "cn" | "global";

/** 网关边界只在服务端流转，永远不作为客户端响应体。 */
export interface GatewayAccount {
  id: number;
  username: string;
  displayName: string;
  cookie: string;
  apiKey: string;
}

export interface GatewayAdapter {
  login(
    username: string,
    password: string,
    signal?: AbortSignal,
  ): Promise<GatewayAccount>;
  models(
    account: GatewayAccount,
    signal?: AbortSignal,
  ): Promise<ListModelsResponseV5>;
  usage(account: GatewayAccount, signal?: AbortSignal): Promise<unknown>;
  infer(
    account: GatewayAccount,
    request: Request,
    path: string,
  ): Promise<Response>;
}

export interface AccountRecord {
  membership: AuthMembership;
  gateway: GatewayAccount;
}

/** 短期 JWT 仍需查会话记录，退出立即失效；推理令牌不直接使用网关 Key。 */
export interface SessionRecord {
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

export interface ServiceState {
  version: 1;
  accounts: Record<string, AccountRecord>;
  sessions: Record<string, SessionRecord>;
}

export interface StateStore {
  read(): ServiceState;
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
