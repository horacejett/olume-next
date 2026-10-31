# OLUME 云服务开发约定

本分支 `codex/olume-cloud` 是服务端独立源码根，与 `codex/olume-foundation` 客户端分开版本、依赖、构建和发布。不得把此分支整体 merge 回客户端。首次提取保留 Git 来源历史；当前树只有服务与必要协议包，不包含 Electron/移动工程。

- 每次恢复先读 README、docs/PROJECT-STATE.md 与自己的专项报告；核对实际目录、分支及未提交修改。旧 OLume开发 仓与用户数据只读。
- 维护者已授权本地云能力开发、并行专项、创建服务分支及及时同步 GitHub。未批准的生产 DNS、账户库、密钥、额度、令牌、旧更新源与在用 IM 均不可变更。待维护者提供新云机器后按具体部署清单执行。
- 0.1.2 已将账户、设备中继、伙伴文本链路接入统一宿主；实际检查与下一批缺口见 docs/INTEGRATION.md。正式客户端端点不因后端代码存在而自动开放；账户 backup/restore 不等于全服务数据恢复。
- A 独占 apps/account-service 和其部署产物；B 独占 services/device-link；C 独占 services/companion-cloud；总控维护根版本、锁文件、服务宿主、services/cloud-contract.ts 与公共文档。各自工作树，提交串行整合，不覆盖其他分支。
- 框架沿用 Node 22、pnpm、TypeScript 和既有库。依赖优先复用锁定版本；新依赖先核验来源和版本。原协议包内部 @cindy 名称保留以维持兼容，许可证/NOTICE/来源必须可追溯。
- 服务端按已核验的公开客户端合同实现；记录路径、请求/响应、错误、状态/重连及测试映射。未知行为标缺口，不编造成功或 capabilities。不能声称从客户端还原了私有后端实现。
- 默认模块化单实例服务，业务服务注入 CloudAuthenticate；每次验证签名、issuer、audience、区域、会话归属与撤销。不能仅 decode JWT，不能由请求自报 owner。WebSocket 要验证绑定设备及持续会话有效性。
- 单实例持久目录在仓库外；合成验证用临时目录、loopback 和假网关。不读取实际 .env、生产凭据、旧数据或已登录演示资料。机密不得入 Git/日志，上传对象必须 owner 隔离、限额且可回收。
- 保持 TapDB 永久禁用，不将统计作为待开发服务。业务需要的在线状态与产品统计分开。
- 源码与合成 HTTP/WS/CLI 测试可自主执行；不自行启动 Electron/手机、签名安装、真实模型/ASR/IM 或生产部署。真实运行证据与合成证据分开。
- 每个完整批次必要 typecheck、行为测试和 code-simplifier 复核后 DCO commit、及时 push；记录 CHANGELOG、实际结果及未完成项。不重复小改动全仓/实机。
- 注释与日志优先中文，接口命名保持兼容；不得为追求新框架重写已成熟的账户实现。
