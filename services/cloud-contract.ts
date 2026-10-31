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
