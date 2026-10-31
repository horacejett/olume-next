# 业务服务身份合同

首批采用单实例模块化宿主，账户服务与 Device Link/伙伴模块共同使用账户验证函数。不会把签名密钥分发给客户端，也不为每项服务另造账号库。

`services/cloud-contract.ts` 的 CloudAuthenticate 由 A 实现并通过依赖注入交给 B/C：ownerId 使用固定 OLUME accountId，region 来自服务端可信状态，sessionId/deviceId 来自当前有效会话，expiresAt 是 JWT 与会话 expiry 的较早值（毫秒）。沿用 sessions.authenticate 的签名/issuer/audience/region/状态与撤销检查；不得只解码 JWT。原手机授权入口是否兼容须单独验证，不能假定当前仅 desktop loopback 合同已支持手机登录。

B/C 自己处理 HTTP/WS 输入、资源归属和尺寸限制，调用注入验证函数；验证失败映射明确未认证，不输出令牌。长连接不能永久缓存首次成功身份：消息/敏感操作与重连重新确认，过期/撤销及时断开并清理。device-link hello 的设备 ID 必须与登录绑定的 deviceId 相同。账户密钥/网关 Key 不通过业务响应暴露。

此为内部服务合同，不改变上游客户端 wire envelope 或公开 endpoint 形状。服务路由组合由总控串行接线；各专项先通过真实 loopback 测试验证自己的模块。
