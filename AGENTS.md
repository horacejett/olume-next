# OLUME 云服务开发约定

本分支 `codex/olume-cloud` 是服务端独立源码根，与 `codex/olume-foundation` 客户端分开版本、依赖、构建和发布。不得把此分支整体 merge 回客户端。首次提取保留 Git 来源历史；当前树只有服务与必要协议包，不包含 Electron/移动工程。

- 每次恢复先读 README、docs/PROJECT-STATE.md 与自己的专项报告；核对实际目录、分支及未提交修改。旧 OLume开发 仓与用户数据只读。
- 2026-11-02 维护者要求持续推进直到云能力逐项对齐，批次提交后继续下一项；每轮先核验最新正式上游tag/commit/LICENSE与完整源码链，默认直接引入公开实现及原测试，仅实质自有冲突单列。新公开relay优先复用，不因已有自写实现排斥。
- 维护者已授权本地云能力开发、并行专项、创建服务分支及及时同步 GitHub，并授权在其提供的阿里云新服务器自主部署与新版客户端接入。新 Ubuntu 已核对无既有业务，通过 olume-admin@c.olume.cn 管理、olume 用户运行；不得直接 root 登录或以 root 运行应用。专用连接路径、真实部署版本与回退见 docs/alicloud-deployment-2026-11-02.md；2026-11-02已撤销bootstrap宽sudo，使用固定管理helper和olume身份备份入口，不恢复通用root授权。未批准的旧生产 DNS、账户库、密钥、额度、令牌、旧更新源与在用 IM 均不可变更，无需重复请求已给出的新机部署许可。
- 身份名片使用独立持久RS256密钥，不改变HS256登录签名。普通启动只读取现有keyring，不自动生成；缺失或损坏须关闭分享能力。init/check/rotate只能走明确离线管理入口，运行实例锁、精确发布包和配置边界仍有效。加密冷备包含keyring与required标记，但空目录旧快照恢复不能推断快照之后的轮换/撤销决定。禁止借备份wrapper或启动脚本绕过受限权限。
- V5账户格式有必填active/disabled状态。升级前保留旧格式全冷备，迁移后建立V5冷备；不可让旧binary读取新状态或自动回退。账户原地恢复不能遗漏当前V5账户或回退授权代次，避免分步复活旧分享。新目录恢复须核对快照之后的停用决定，不能靠会话清空宣称安全决策已恢复。账户/keyring管理wrapper只准七个固定动作，实际安装和权限核验记录在部署台账；不能添加通用shell/解释器/restore入口。
- 0.1.2 已将账户、设备中继、伙伴文本链路接入统一宿主；实际检查与下一批缺口见 docs/INTEGRATION.md。正式客户端端点不因后端代码存在而自动开放；账户 backup/restore 不等于全服务数据恢复。
- A 独占 apps/account-service 和其部署产物；B 独占 services/device-link 及新 packages/device-link-relay；C 独占 services/companion-cloud；总控维护根版本、锁文件、服务宿主、services/cloud-contract.ts 与公共文档。各自工作树，提交串行整合，不覆盖其他分支。
- 外部伙伴的profile/主力/私有配置留在其真实账户，群数据仍在房间宿主；每次领取/心跳/交付核对请求者及伙伴主人当前授权。冷备必须携带所有关联账户分桶，旧轮不能重新取得新代次授权；外部讨论/分工未完成前拒绝而非自动降为宿主owner执行。
- 群owner角色与数据/伙伴归属分离。真人转让不移动旧数据或赋予他人伙伴工具权；原主本人降为member，离群后其伙伴与执行/分工/邀请按当前权限撤销。转让后的JSON不被旧loader兼容，不能直接回退旧binary；必须兼容修复版或审阅完整恢复目标。changes分页cursor和最新head必须分别保留，手机订阅依赖head。
- 共享任务只能路由已授权单任务scope，不能据此授予整机远控或普通账户媒体。runtime库的sharedTasks默认关闭，统一server在完成同版发布/冷恢复验收后显式启用；任务关闭、host会话撤销或账户代次变化后，旧成员/邀请码/媒体票据不能复活。已发字节不可追回；正式开启必须有真实入口与同版冷恢复证据。
- 框架沿用 Node 22、pnpm、TypeScript 和既有库。依赖优先复用锁定版本；新依赖先核验来源和版本。原协议包内部 @cindy 名称保留以维持兼容，许可证/NOTICE/来源必须可追溯。
- 公共ModelRegistry与账户模型合同分开：匿名/api/model-catalog/catalog的registrySchemaVersion=6/5只发布静态非秘密数据；/api/model-access/models仍schemaVersion=5，凭据/成员资格不得由公共目录推断。固定快照同revision不可悄悄换内容，V5必须原投影；旧私有冻结版本缺证据须明示缺口。
- 服务端按已核验的公开客户端合同实现；记录路径、请求/响应、错误、状态/重连及测试映射。未知行为标缺口，不编造成功或 capabilities。不能声称从客户端还原了私有后端实现。
- 默认模块化单实例服务，业务服务注入 CloudAuthenticate；每次验证签名、issuer、audience、区域、会话归属与撤销。不能仅 decode JWT，不能由请求自报 owner。WebSocket 要验证绑定设备及持续会话有效性。
- 单实例持久目录在仓库外；合成验证用临时目录、loopback 和假网关。不读取实际 .env、生产凭据、旧数据或已登录演示资料。机密不得入 Git/日志，上传对象必须 owner 隔离、限额且可回收。
- 保持 TapDB 永久禁用，不将统计作为待开发服务。业务需要的在线状态与产品统计分开。
- 源码与合成 HTTP/WS/CLI 测试可自主执行；不自行启动 Electron/手机、签名安装、真实模型/ASR/IM 或操作旧生产；新机器部署遵守已给授权。真实运行证据与合成证据分开。
- 每个完整批次必要 typecheck、行为测试和 code-simplifier 复核后 DCO commit、及时 push；记录 CHANGELOG、实际结果及未完成项。不重复小改动全仓/实机。
- 注释与日志优先中文，接口命名保持兼容；不得为追求新框架重写已成熟的账户实现。
