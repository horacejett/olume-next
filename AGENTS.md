# OLUME 云服务开发约定

- 伙伴工作提示仅在隔离回环验证。保持正式入口关闭、缺省不声明 `workNotificationsVersion`。提示与补扫均不签发租约，只有单伙伴领取可取得执行权。修改群任务时双向复验发起者与伙伴主人原授权、延期时的权限版本、无事件续租和无通知回退。到期纯提示沿用该连接已投递的本人游标。见[专项边界](docs/upstream-parity/work-notifications-v180.md)。

- 伙伴本机停用的安装条件只在合成回环验证。两步均须使用首次确认的安装 ID 与版本，冲突后不能删条件重试。显式账户删除保持旧合同。真实桌面联验前不声明 `companionInstallRetirementVersion`。见[同机接管与冷恢复](docs/upstream-parity/companion-install-v184.md)。

- 伙伴删除须核验当前账户、两步请求和主力变化。不能凭单条事件、待定标记或缺失的处置方式清理项目。修改时覆盖两种换机顺序、撤权、旧注册回执、重连与冷恢复，见[云端契约](docs/upstream-parity/companion-v180.md)。

- **统一交接必须持续更新**：维护者2026-11-04指定客户端分支 `docs/olume/HANDOVER.md` 为跨项目、跨Agent/模型正本（本机 `/Users/horacejett/Documents/OLume-next/docs/olume/HANDOVER.md`；[GitHub入口](https://github.com/horacejett/olume-next/blob/codex/olume-foundation/docs/olume/HANDOVER.md)）。每次开工/恢复先读；每次进展、用户决定、失败或部署变化由整合者串行回写功能状态、证据、问题和下一动作，不能只写本仓或聊天。云PROJECT-STATE和专项报告保留细节，不复制一份会漂移的全文。文档维护已明确授权。

- 语音身份/准入外部等待必须有界，取消后的迟到结果不能打开供应商；双向心跳不能由代理代答掩盖故障，零字节帧也计入队列和累计帧数预算。有限试用配置不要求尚未实现的账本接口，仍不代表全员付费语音已可用。

本分支 `codex/olume-cloud` 是服务端独立源码根，与 `codex/olume-foundation` 客户端分开版本、依赖、构建和发布。不得把此分支整体 merge 回客户端。首次提取保留 Git 来源历史；当前树只有服务与必要协议包，不包含 Electron/移动工程。

- 每次恢复先读 README、docs/PROJECT-STATE.md 与自己的专项报告；核对实际目录、分支及未提交修改。旧 OLume开发 仓与用户数据只读。
- **每轮云端开发同步追平 Cindy 最新正式版**。功能、修复、优化和专项均适用。开工核验正式 tag、完整 commit、LICENSE/NOTICE 和公开源码，逐项对照当前基线及客户端契约。无冲突的公开实现和原测试原样引入。上游完整覆盖同类自研能力时，默认替换自研实现。有缺口时保留上游主体，仅用现有 OLUME 代码补齐。只将影响自有功能、数据兼容或既定原则的实质冲突交维护者决定，其余继续。云分支保留独立发布和生产保护边界。 [跨仓执行流程](https://github.com/horacejett/olume-next/blob/codex/olume-foundation/docs/olume/iterations/release-readiness.md#7-u01-可重复上游升级流程)
- 维护者已授权本地云能力开发、并行专项、创建服务分支及及时同步 GitHub，并授权在其提供的阿里云新服务器自主部署与新版客户端接入。新 Ubuntu 已核对无既有业务，通过 olume-admin@c.olume.cn 管理，服务由各自普通用户运行。专用连接路径、真实部署版本与回退见 docs/alicloud-deployment-2026-11-02.md。2026-12-04 维护者追加授权，仅可在该新机用现有密钥登录 olume-admin 后通过 sudo 完成系统管理，包含管理员级权限。保持 SSH 密码认证关闭，沿用普通运维账户和服务专用运行用户；系统管理授权与旧生产权限隔离。未批准的旧生产 DNS、账户库、密钥、额度、令牌、旧更新源与在用 IM 均不可变更，无需重复请求已给出的新机部署许可。
- OAuth broker仅由受控服务商profile与显式账户准入开启；普通登录不能冒充插件安装证明。缺配置返回503；登录撤销/普通服务商401不映射为invalid_grant，避免Host误删第三方refresh token。第三方token仍留客户端保险库，broker不持久化；本地断开不等于服务商撤权。
- OAuth配置只读显式私有文件，固定服务authority/region、provider app、回调和当前个人membership准入；与测试依赖注入互斥，不接受请求提供token URL。配置随全加密冷备，空目标恢复前须核对快照后的app轮换/撤权/准入变更。没有真实平台应用与Host全链验证时不得称授权可用。SkillHub六条受限审核与200MiB上传代理独立安装，固定已批准release/CLI，不更改已经下发的市场26安装材料或自动切换current。
- 托管语音缺省关闭，仅显式私有配置和有限个人membership名单可进入limited-pilot。内存会话/频率/字节限制不是持久计费额度；没有供应商凭据及预算合同不开放全员服务。单次ticket、录音和session不落盘，冷备只携带显式加密配置；重启不恢复旧录音或票据。异步准入、注销/停用、流中取消与宿主关闭须核验，不能仅查JWT到期或把503预热写成成功。
- 身份名片使用独立持久RS256密钥，不改变HS256登录签名。普通启动只读取现有keyring，不自动生成；缺失或损坏须关闭分享能力。init/check/rotate只能走明确离线管理入口，运行实例锁、精确发布包和配置边界仍有效。加密冷备包含keyring与required标记，但空目录旧快照恢复不能推断快照之后的轮换/撤销决定。禁止借备份wrapper或启动脚本绕过受限权限。
- 登录JWT保留历史内部sub；公开membership合同由可信discovery的olume_membership_v明确协商，不能信任JWT自报marker或把名片JWKS当登录公钥。组织Connection发证仅有受限模块/路由，缺真实组织目录、独立签名材料与接收方信任合同保持503；个人投稿不依赖或伪装组织身份。
- 个人投稿成功只表示待审；审核与上架分开，下载/上传票据每次复核当前账户及市场权限。审核仅同UID私有Unix socket，不增加普通HTTP管理权限。全冷备需同时校验市场状态/包/图标且排除瞬时socket/锁，空目标恢复仍须核对快照后的下架、撤回、投稿权限与账户安全决定。固定管理委派是独立待安装规则，每次current切换须重新核对批准记录；不能以可写发布目录绕过root固定CLI副本。
- 技能市场与插件市场保持独立合同和目录。SkillHub作者只读当前账户membership；公开版本与待审资料隔离，public申请固定快照，资料变化/私有化/下架/删除后旧审核不可复活。schema3为首个整合候选，schema1/2不猜测迁移。删除保留审计/原包且不释放配额；同UID私有审核socket不提供HTTP管理权。客户端47已补commit丢回执的显式恢复及文件/取消/换号守卫，已知ossKey重放本身仍不能代替UI证据；200MiB上传代理及受限审核工具与服务发布分别验收，正式端点尚未开放。
- 在线改密/全部会话退出只接受当前个人身份及当前独立密码证明，凭据更新与本人会话删除必须原子提交，不返回替代token。原地恢复必须拒绝密码凭据差异；新空目录恢复不知道快照后改密/撤权，须核对后才能切入。不能把普通logout、accountToken或分享授权混为本批全部资源会话。
- V5账户格式有必填active/disabled状态。升级前保留旧格式全冷备，迁移后建立V5冷备；不可让旧binary读取新状态或自动回退。账户原地恢复不能遗漏当前V5账户或回退授权代次，避免分步复活旧分享。新目录恢复须核对快照之后的停用决定，不能靠会话清空宣称安全决策已恢复。账户/keyring管理wrapper只准七个固定动作，实际安装和权限核验记录在部署台账；不能添加通用shell/解释器/restore入口。
- 0.1.2 已将账户、设备中继、伙伴文本链路接入统一宿主；实际检查与下一批缺口见 docs/INTEGRATION.md。正式客户端端点不因后端代码存在而自动开放；账户 backup/restore 不等于全服务数据恢复。
- A 负责 apps/account-service 和其部署产物，B 负责 services/device-link 及 packages/device-link-relay，C 负责 services/companion-cloud。每轮明确共享文件归属，模型网关等跨区专项与账户线先协调。并行子线程沿用主线程模型，各用独立工作树。总控维护根版本、锁文件、服务宿主、services/cloud-contract.ts 与公共文档，提交串行整合。
- 外部伙伴的profile/主力/私有配置留在其真实账户，群数据仍在房间宿主；每次领取/心跳/交付核对请求者及伙伴主人当前授权。冷备必须携带所有关联账户分桶，旧轮不能重新取得新代次授权；共享讨论/分工逐步冻结创建者与伙伴主人授权，自动交接/重试/冷恢复不续签；旧无证明计划只能由实际创建者补齐，不能自动降为宿主owner执行。
- 群owner角色与数据/伙伴归属分离。真人转让不移动旧数据或赋予他人伙伴工具权；原主本人降为member，离群后其伙伴与执行/分工/邀请按当前权限撤销。转让后的JSON不被旧loader兼容，不能直接回退旧binary；必须兼容修复版或审阅完整恢复目标。changes分页cursor和最新head必须分别保留，手机订阅依赖head。
- 共享任务只能路由已授权单任务scope，不能据此授予整机远控或普通账户媒体。runtime库的sharedTasks默认关闭，统一server在完成同版发布/冷恢复验收后显式启用；任务关闭、host会话撤销或账户代次变化后，旧成员/邀请码/媒体票据不能复活。已发字节不可追回；正式开启必须有真实入口与同版冷恢复证据。
- 框架沿用 Node 22、pnpm、TypeScript 和既有库。依赖优先复用锁定版本；新依赖先核验来源和版本。原协议包内部 @cindy 名称保留以维持兼容，许可证/NOTICE/来源必须可追溯。
- 公共ModelRegistry与账户模型合同分开：匿名/api/model-catalog/catalog的registrySchemaVersion=6/5只发布静态非秘密数据；/api/model-access/models仍schemaVersion=5，凭据/成员资格不得由公共目录推断。固定快照同revision不可悄悄换内容，V5必须原投影；旧私有冻结版本缺证据须明示缺口。
- 服务端按已核验的公开客户端合同实现；记录路径、请求/响应、错误、状态/重连及测试映射。未知行为标缺口，不编造成功或 capabilities。不能声称从客户端还原了私有后端实现。
- 2026-12-04 维护者明确认证、协调与重业务分离。认证站保留 New API 身份适配、会话和撤销、服务发现及轻量协调。模型推理与协议转换、托管转写、媒体大对象等进入独立业务进程、入口和资源预算。已有路径通过边缘兼容，先验隔离及回退。账户卷继续单写。见 [云职责和迁移](docs/cloud-service-boundaries-2026-12-04.md)。
- 现有服务通过 CloudAuthenticate 注入身份判断；每次验证签名、issuer、audience、区域、会话归属与撤销。不能仅 decode JWT，不能由请求自报 owner。WebSocket 要验证绑定设备及持续会话有效性。
- 单实例持久目录在仓库外；合成验证用临时目录、loopback 和假网关。不读取实际 .env、生产凭据、旧数据或已登录演示资料。机密不得入 Git/日志，上传对象必须 owner 隔离、限额且可回收。
- 保持 TapDB 永久禁用，不将统计作为待开发服务。业务需要的在线状态与产品统计分开。
- 源码与合成 HTTP/WS/CLI 测试可自主执行；不自行启动 Electron/手机、签名安装、真实模型/ASR/IM 或操作旧生产；新机器部署遵守已给授权。真实运行证据与合成证据分开。
- 每个完整批次必要 typecheck、行为测试和 code-simplifier 复核后 DCO commit、及时 push；记录 CHANGELOG、实际结果及未完成项。不重复小改动全仓/实机。
- 注释与日志优先中文，接口命名保持兼容；不得为追求新框架重写已成熟的账户实现。
