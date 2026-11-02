# OAuth broker 来源与边界

生产 `index.ts` 是 OLUME 根据公开客户端合同编写的独立 HTTP 宿主，不是 Cindy 私有 oauth-broker 服务源码。

测试从 https://github.com/makecindy/cindy 的固定 commit `727afb1ad6902176e2ec55254154b900c489a998`（v0.1.121，Apache-2.0）读取并执行原消费者及原测试。保留原注释/断言；未把编译产物作为发行包提交。完整源码指纹、合同映射、测试命令及未完成项见 `docs/upstream-parity/oauth-broker-2026-11-03.md` 和同目录 sources.json。

`transport.ts` 是依照服务商官方公开协议编写的独立实现，来源快照见 `transport-sources.json`，实施映射及验证见 `TRANSPORT.md`。构造时不读取环境、文件或发起网络请求；只有宿主显式注入完整 profile 并调用 exchange/refresh 后，才向固定官方端点发送请求。测试全部重路由到 loopback，未使用真实凭据或请求第三方 OAuth 接口。

未配置 provider 或账户准入策略时返回 503；提供畸形 profile 会拒绝构造。此目录没有共享 runtime/客户端正式端点的接线；不表示第三方授权已经可用。
