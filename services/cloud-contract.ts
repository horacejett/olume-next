/** 由账户服务验证 JWT 与当前会话后提供；业务服务不能自行信任 payload。 */
export interface CloudPrincipal {
  ownerId: string;
  region: "cn" | "global";
  sessionId: string;
  deviceId: string;
  /** JWT 与服务端会话到期时间中的较早值，Unix 毫秒。 */
  expiresAt: number;
}

/** 验证失败或已撤销时拒绝 Promise；令牌不得进入日志或持久化记录。 */
export type CloudAuthenticate = (accessToken: string) => Promise<CloudPrincipal>;

/** 伙伴资料同步只读视图，不包含账户库、网关绑定或凭据。 */
export interface CloudAccountProfile {
  ownerId: string;
  region: CloudPrincipal["region"];
  displayName: string;
  avatarUrl: string | null;
}

/** 每次读取重新校验该身份的当前会话与归属。 */
export type CloudReadAccountProfile = (principal: CloudPrincipal) => Promise<CloudAccountProfile>;

/** 持久授权只核对账户生命周期，不依赖发行时的会话是否过期或退出。 */
export interface CloudAccountAuthorization {
  active: boolean;
  /** 每次停用/恢复严格递增；旧分享不能在恢复账户后复活。 */
  generation: number;
}

export type CloudReadAccountAuthorization = (
  identity: Pick<CloudPrincipal, "ownerId" | "region">,
) => CloudAccountAuthorization | null;
