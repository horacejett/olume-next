# 市场移植与原消费者验证来源

固定 makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`；2026-11-03 核验官方仓库、正式 release、tag 与 Apache-2.0。完整 LICENSE 保留在本目录，原文件 SHA-256 见 protocol-source.json、package-source.json。

- protocol：完整公开 plugin-protocol/src 与其原测试、冻结 usage 夹具直接移植。只改两处测试的包入口/夹具相对路径；统计解析测试不是启用统计服务。
- pluginContributionContract.ts：固定原社区投稿 wire schema 直接移植。
- package：完整签名/权限/手册验证器；GhostManager 的流式限额、路径判据；shared/ghost.ts 的信任类型和完整 locale 验证函数依赖闭包；skillSlot/frontmatterValidation 的纯一致性检查。仅导入导出、宿主错误类型和 YAML 引擎边界适配，原函数体/字段判断保留。源码符号与哈希见 package-source.json。
- service 层没有私有 plugin-server 源码可用，按公开 HTTP/DTO 合同适配 JSON 原子持久化。不得称为私有服务直接移植。

source-suite.config.mjs 从固定 Git tree 重放原 19 文件 299 项协议及社区 API/Host/prepared/IPC、市场 API 测试。默认 Electron app.isPackaged=true 只用于原测试，原断言与 vi.mock 不改。

verify-upstream-contributions.ts 构建固定原 ContributionApi/Host、serverApiClient、原 PUT、PluginMarketApi 与完整下载器，连接真实 loopback 服务及 .cindy 字节。Electron 网络由 Node HTTP/fetch 代替；登录、端点、批准安装快照和准备文件只使用合成宿主边界。包检查、用户同意、安装落位及账本的原生路径没有运行，不等同桌面安装验收。

verify-account-integration.ts 只读根账户候选，逐加载文件记录源码哈希；真实 createSessions/createCloudAuthenticate/readIdentityCardProfile 的测试与上游 token 格式的消费者测试分开。实际云 JWT 的 sub 是 accountId，membership 附加字段与可信读取器提供 membershipId；未修改固定原 API 去掩盖该差异。

运行时依赖版本/integrity 见 ../runtime-dependencies.json，完整依赖许可见 ../RUNTIME-NOTICES.md。依赖仅在 ignored 本地验证目录安装；根依赖/锁及发布由总控接线。

原 Host 已成功 commit 但响应丢失、重启后版本预检拦住恢复的缺口，保留复现测试与红测日志说明，见 docs/plugin-contributions-2026-11-03.md。正式客户端接入与该恢复修复由客户端专项负责，不能把本服务通过称为正式 UI 已可达。
