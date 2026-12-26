# OLUME：项目工作约定

- **跨 Agent / 模型交接正本**：[统一工作原则与开发交接](docs/olume/HANDOVER.md)。每次开工、换模型或上下文恢复先读；每次开发进展、用户决定、失败或部署变化，更新其功能矩阵、问题状态、证据和下一动作。各专项由整合者串行回写，不能只写聊天或另建漂移副本；云分支同样必须回写此正本。本文档维护已获用户明确授权。

- **正式产品文案**：桌面、移动和云页面以用户实际使用场景为准，简洁说明功能、操作与结果。开发推理、实现细节、排障记录放在内部文档。原「伙伴」功能的导航、界面及公开描述统一使用 `BOT`，真人协作和第三方 IM 角色按实义命名。账号密码在可信桌面内登录，授权页仅用于需要外部验证的入口。

- **工作台、官方插件和自有云分线维护**：当前会话维护客户端及共享包的正式上游对标、桌面宿主、客户端协议及桌面发行。插件会话维护业务、供应商、数据升级、测试和独立发行。自有云用独立会话和 `codex/olume-cloud` 做服务端开发、验证与部署，按公开合同适配上游客户端。两端共同改协议时由云线负责服务实现与旧客户端兼容，客户端线负责接线及实际行为验收。 [统一交接](docs/olume/HANDOVER.md#2026-12-11-工作台主线与插件会话)

- **限制要有可核验的理由**：迁移旧能力或引入上游时，不新增无业务或协议依据的数量、体积、格式或流程硬上限。保留权限隔离和确实会造成数据损失、越权、崩溃等严重影响的防护。优先通过分页、流式处理、自动分段或可恢复操作解决资源风险；供应商确有上限时只对相应服务生效。验收包含原门槛以上的正常场景。

- **国内版插件使用完整中文界面**：按钮、设置、状态、提示、错误、权限说明和结果摘要用自然的简体中文。保留品牌、专有名词及有实际用途的技术标识，第三方原始接口文档按需展开。检查真正渲染的页面和异常态，不能只核对词条文件。

- **技能目录复用上游边界**：只发现直接技能和一层namespace，技能内部目录是资源，不继续递归；不遍历符号链接namespace，直接同名技能优先。重命名/删除只作用已授权技能自身，不删除容器或相邻技能。内置descriptor仅在同次同步列表读取复用已验证快照，执行时完整性校验仍保留；expectedErrors只改变日志等级，不吞兼容异常或绕过鉴权。

- **技能发布恢复**：commit结果未知时持久保存原owner/membership/端点与原请求回执，只允许显式恢复，不自动新init、上传或改版本；恢复不重写后来编辑的本地文件、快照或registry。取消覆盖首个await前的锁等待，init和commit的每次401重试都复核原身份/代次/端点。版本准备与失败回滚核对同一文件身份和字节；正式SkillHub端点需独立部署/运维验收后开启，源码通过不等于线上可用。

- **群规划取消必须显式协商**：groupCancelPlanning 精确为1才解除单发言的held替换限制；原groupDiscussionParity只保留旧取消合同。停止/替换复用现有真人source权限、重试与owner代次，不把局部能力冒充完整讨论；单发言显式分工无卡仍立即回答。客户端与云声明须同时到位，单方通过不算线上修复。
- **群分工与本机自动接续**：沿固定 v121 完整建卡/权限/执行合同；显式分工标签才发起 work，不把普通点名变分工。自动接续默认关闭，仅作用当前端点、owner 和本机记录的最近 50 张本人创建卡；关闭先落盘，CAS 防重复启动，失败/末步/停止仍停下。来源写入失败退回手动，不撤销已创建卡；手机原生暂缓。

- **个人社区插件投稿**：沿 v121 完整 UI/Host/Agent 合同，可信登录 discovery 协商 OLUME membership，不能把 accountId 当 membershipId。未知提交先核对原操作回执，禁止重复上传占用版本；成功提交仅为待审，审核和上架分开。投稿 IPC 仅可信桌面窗口，不给手机/访客或 restricted helper 借用个人身份。存量安装/批准/Library 不迁移；本批独立服务、验证和未完成项见 [投稿整合](docs/olume/iterations/plugin-contributions.md)。

- **群内伙伴能力设置**：从群内打开自己的伙伴能力页时保留群路由和场景，关闭清理settings/settingsPage/settingsBot；不能把groups当伙伴ID。编辑的是伙伴自身工具授权，不是群专属授权，沿原保存/取消守卫及demoted只读规则。

- **账户安全与群设置版本**：改密/本人全部设备退出仅从 Main 取当前个人云身份、端点和令牌，要求当前密码证明；网络结果不明不得自动重发，完成后复用原 logout/owner 清理，不清其他账户。群草稿与 expectedRevision 同源，保存后等待权威新快照，不重放旧 CAS；仅点名回复决定是否触发工作，singleSpeaker 只决定发言顺序。

- **本机应用API边界**：只监听loopback，授权必须来自当前可信本机窗口；应用名不证明身份。按profile/owner/授权隔离，撤权等待启动中执行关闭。旧归档先拒绝写入再处理接管；不因可见任务而授予应用访问其他任务。连接码及wire字段保持原协议，目录/深链遵循OLUMENext独立身份；手机来源标签仍待移植。

- **公共模型目录与网关分离**：modelCatalogApiBaseUrl只供匿名Catalog；空时沿上游modelAccessApiBaseUrl兼容回退。不得以目录可读开启canUseCindyGateway、账户凭据或付费模型；CN和Global信任边界/LKG隔离不变。OSS对象端点不自动开放账户任意头像编辑；群头像UI独立走能力声明、本人/自有伙伴校验及原nickname合同，本地选图group用途不能绕过账户PATCH权限。

- **0.0.38思考意图约束**：Pi模型/来源切换的thinking意图与effort独立；第七IPC参数仍为位置/窗口options，第八才是thinking。镜像只接当前owner/代次，退出运行态清空未确认意图；显式false与模型不支持思考不能混同。复用上游队列/恢复链，不绕过实时模型和账户授权。

- **2026-10-31 云服务优先、独立迭代**：后续服务开发放在 `/Users/horacejett/Documents/OLume-cloud`、`codex/olume-cloud` 服务专用分支，与客户端独立版本、依赖、构建和发布。不得整体互相 merge；本仓 `apps/account-service` 保留来源快照，后续服务修复只进服务分支。A/B/C 并行开发账户部署、设备中继、云伙伴，D 同步修客户端及遗漏品牌；先本地合成开发，取得新机器后再执行具体部署核验。协议标识、用户内容及必要版权声明保持真实语义，旧生产保护不变。当前分工以 [云开发交接](docs/olume/CLOUD-DEVELOPMENT-2026-10-31.md) 为准，覆盖下文早期“在本仓开发账户服务”的位置约定。

> 2026-10-27：本仓的产品、交付约定由 OLUME 维护者确认。下列约定优先于保留下来的工程规则中的上游发布流程。

- **0.0.37模型接口约束**：沿固定v121 V6原校验/目录/任务快照链，显式自定义端点不被预设覆盖；快照只固定非机密接口元数据，凭据、账户和成员授权仍实时判断。公共Registry的registrySchemaVersion=6与账户模型的schemaVersion=5是独立合同，不机械升级后者。手机原生继续暂缓。

- **0.0.36集成约束**：分享/Fast/会话迁移与Pi订阅按固定v121源码引入，OLU邀请应用身份只做边界适配，不改原wire字段；核心归档仍只读，TapDB仍禁用。成员额度与Fast设置保留原授权/撤销/重试合同；fixture或类型通过不代表云分享已启用。手机原生已明确暂缓，非手机净补丁不得带入冷更。V6/其余差异继续单列，不能称全量v121完成。

**持续迭代必读入口：[统一交接](docs/olume/HANDOVER.md)。** 每次新会话、上下文压缩后恢复或专项开工，先读本文件与统一交接，再核对实际分支、工作区和源码。[项目状态与接续](docs/olume/PROJECT-STATE.md)保留分阶段记录与历史证据；统一交接维护当前综合状态、有效决定、待决策和下一步，不要只依赖聊天摘要或旧快照。

- 每个完整批次交付前同步 HANDOVER、项目状态、根 CHANGELOG、对应验收和源码映射；重要决定或缺口一经确认就落文档，不能等到会话结束才补。规则/用户说明有变化时同步 AGENTS/README。
- 正式调研结论、关键测试命令与结果必须进入受 Git 管理的文档；`.codex-audit/` 只保留临时过程材料，不能作为唯一交接依据。已归档报告保留历史语境，后续进度更新到状态台账。
- 明确区分维护者已确认原则与建议方案、调研完成与实现完成、测试通过与实际部署/发布。不要把文档落库当成对未确认方案或外部动作的授权，也不要重复询问已有授权。
- **持续推进已授权目标**：维护者已明确要求自主完成整体迭代，技术小批次只是提交/验证节点，不是需要再次确认方向的停点。非根本且可回退的实现选择由执行者判断并留痕；发现缺口持续排入专项实施。仅真实环境/凭据/费用、实机测试或影响产品方向且无法合理推定的决定需要具体确认，其余工作继续。不要把历史 Q 编号、旧报告的阶段限制或首批完成当成重新请求授权的理由。
- 后续专项开发按 [会话分工](docs/olume/NEXT-PHASE.md) 继续。维护者要求并行专项子线程沿用主线程模型。并行修改先划定文件归属或隔离 worktree。状态正本、根版本和 CHANGELOG 一次只由一个会话整合，交接记录基线、证据、未完成项和下一动作。
- **旧版在用生产系统保护**：维护者确认旧版仍有大量用户，不能按已下线系统处理。新版必须与旧版并行；客户端、服务、更新、数据与凭据隔离，禁止借新版迭代擅自切换生产 DNS/路由、修改共享账户库/密钥/额度、撤销旧令牌或停止旧服务。共用网关/IM Bot/定时任务同样评估影响。真实切流或生产迁移前提供具体影响、兼容证据、灰度与回退方案并取得维护者对该动作的确认；独立开发与合成测试继续。详细边界见 [新旧并行约定](docs/olume/COEXISTENCE.md)。
- 产品显示名统一使用 `OLUME`，新版本独立仓库，不覆盖旧 OLume 工作区、用户数据或服务。
- 保留成熟的客户端架构、pnpm 工具链、状态管理与持久化。不要把旧 OLume 的技术栈规则机械应用到本仓。
- **2026-11-02 持续云对齐与部署授权**：整体目标是云能力逐项达到锁定上游版本的实际可用行为，批次检查/提交不作为停止点；本地可做的继续自主推进，真实依赖登记并继续其他项。维护者已授权在其提供的阿里云新服务器上自主部署并让新版客户端接入；收到准确连接资料后先核对已有业务，再独立目录/端口/服务部署与验收。无需重复请求这项已给出的部署授权；旧生产切流/共享资源修改仍不在授权范围。连续接续任务及完成条件见 [持续云对齐](docs/olume/CONTINUOUS-CLOUD-PARITY.md)。
- **长期原则：每轮开发同步追平 Cindy 最新正式发布。** 新功能、修复、优化和专项开发均适用，维护者无需另外提出合并。开工核验最新正式 release、tag、完整 commit、核验时间和 LICENSE/NOTICE，对照当前整合基线逐项追踪完整增量，并按桌面、H5、云的适用范围推进。单独记录 `main` 和预发行的状态，正式版作为整合基线。查询失败应记录，全部适用能力验收通过后再更新整体对齐基线。 [执行流程](docs/olume/iterations/release-readiness.md#7-u01-可重复上游升级流程)
- **在现有 OLUME 主线增量对标。** 2026-12-11 维护者决定继续以 `codex/olume-foundation` 和现有 OLUME 源码历史为底。每轮以最新正式上游作参照，把完整且可独立验证的上游代码、依赖及原测试分批移植到现有调用链。整块替换前核对模块边界、品牌/身份、自有端点和存量数据。涉及品牌或对外入口时对照本项目已有回归、异常态、多语言及发行资源，防止恢复旧标识或服务地址。
- **整版试合优先，按差异维护。** 从现有 OLUME 主线开隔离工作树，先按最新正式标签做整版合并预演。核实共同祖先；历史独立时，使用有证据的上游基准做三方对照，另查基准前未闭合的差异。禁止伪造合并历史或直接覆盖工作台。对无冲突模块优先整组复用源码、依赖、入口和原测试，仅保留有实际依据的品牌、自有服务、数据兼容、禁用统计和独有功能差异。上游已等价覆盖时移除重复实现。
- **分组验收，独立发行。** 按模块集中做行为回归，集成后统一类型检查，输入未变时复用证据。并行开发与冻结的发行提交隔离。桌面、H5、云、官方插件仅在共享合同变化时联验受影响的版本组合，分别记录已合入、实测、发包和上线状态。维护者明确范围的里程碑可独立交付，必须列出未验部分，继续追平剩余项。全量交付仍须通过严格核验和真实场景验收。
- **无实质冲突的正式上游更新直接引入。** 在许可范围内以代码级 1:1 为默认，采用上游源码、依赖改动、UI/IPC/服务入口、存储协议及原测试；保留来源和许可声明。普通文本冲突自行处理。按当前产品入口验收，接口或样例通过后继续贯通真实调用链，无冲突批次及时合入。
- **按完整补丁追踪，分开记录开发与发包。** 从已核验起点回看未闭合的历史补丁，核对同一改动的兄弟通道、后续修正、依赖、调用入口和原测试。逐项记明已接部分、冲突、实测结果和未覆盖入口。用 [回放工具](scripts/audit-upstream-patches.mjs) 对照公开正式版、主线与实际发包提交，并核对独立 H5 的构建来源。文件匹配、接口可调用和单项测试通过均不能作为整项已追平的依据。
- **上游覆盖同类能力时，默认用上游实现替换自研。** 对照实际入口、交互、失败/重试/恢复、权限和存量数据及升级。上游完整覆盖时移除重复实现，同时保留 OLUME 回归；上游只覆盖一部分时，以它为主体，复用本项目代码补齐剩余缺口。相同能力来自不同路径时，按调用链和行为核验。
- **主线长期保留必要差异。** 包括 OLUME 品牌与应用身份、自有端点和登录、TapDB 永久禁用、旧版数据和旧生产共存、桌面与 H5 的平台边界，以及上游尚未覆盖的 OLUME 能力或已证实的兼容修复。每项保留差异记录来源 tag/提交、实际代码边界、用户影响和对应回归。单列仍欠的上游能力和有实质冲突的决定；只在涉及既有用户行为、数据、权限或项目原则时提交影响和选项。公开源码按许可证直接复用，未公开云端行为按公开合同验收。 [主线审计](docs/upstream-parity/mainline-v172-audit-2026-12-11.md)
- **长期原则：禁止 TapDB 采集调用。** 桌面和移动端均不得调用 TapDB 初始化、用户绑定、活跃事件或其他统计上报；`BRAND_ANALYTICS_ENABLED` 固定为 `false`，用户同意、设置开关、开发环境变量及项目配置不得绕过。采用入口屏蔽/安全空操作，保留 SDK、原统计实现、声明及原合同测试，避免大面积删除或改写。合并上游、恢复远端服务或新增入口时必须复查调用链并运行禁用回归；不得把“服务已部署”当作重新启用统计的理由。
- 每次迭代必须同步更新根 `CHANGELOG.md`：写明用户可感知变化、验证结果、未完成项；不等维护者重复提醒。
- 每个通过对应检查的完整批次及时 commit 并 push 到 `horacejett/olume-next`，不要仅堆在本地；提交前检查凭据与生产数据未进入提交。提交使用 DCO 签名。
- 新增提交的标题、版本说明围绕“下一代 OLUME”及具体能力书写，不使用品牌迁移作为标题；源码来源与法律声明仍须真实可追溯。
- 默认采用定向行为测试、相关类型检查和分批构建；不要为每个小改动重复跑整仓检查。启动真实桌面应用、真机交互、安装包实测，先取得维护者同意；未实测如实登记。
- 未获 Electron 启动授权时，组件检查显式使用 `pnpm ui:check ... --engine chromium`；默认运行器可能选择 Electron，不能把“仅组件预览”自动当作该进程的启动授权。验收记录如实写实际引擎，既有误用不得改写为未启动。
- 每个完整代码迭代批次至少完成受影响包的 typecheck；并行桌面改动由总控合入后集中检查，不能以单测通过替代类型检查。检查和证据完成后继续下一轮已授权工作。
- 品牌替换包括界面、图标、系统身份、外链、社交媒体、默认联网端点与发布入口。内部协议名、历史迁移和包作用域不为外观目的随意重命名。
- 品牌验收须扫描 Git 跟踪的文本及资源路径，并追到真实运行出口。工具运行状态、展开详情、历史记录、原生回退、升级后恢复的偏好和安装提示须纳入复验。内部工具标识在展示处统一格式化，必要时用旧事件和新事件做回归。
- 头像沿用旧 OLume 的本地 Notionists 头像库；背景采用商务、政务、科技风格，不新增二次元人物素材。素材来源与许可记录到 `docs/olume/VISUAL-ASSETS.md`，不覆盖用户已保存的自定义图片。
- 系统身份还包括共享技能/锁目录、Linux 包与安装标记、浏览器显示名、授权回调素材和内置帮助。修改时核对完整消费链；不得接管原产品数据目录。
- `pnpm build:bundles` 仅构建桌面源码，不执行安装、签名或发布。Linux/Windows 静态检查不等于真机验收；移动端当前仍待独立验收。
- `apps/account-service` 保留账户服务来源快照，持续开发及实际部署在独立 cloud 分支。已有身份可在重新验证原登录来源后显式设置独立密码，此后登录不依赖模型网关；不得以 bearer 或模型绑定代替新验证。本人改密/全部资源会话退出已随 cloud22 部署，桌面42有入口；开放注册、找回、MFA 未实现，不得声称完整身份体系。部署与验收以状态正本及云仓记录为准。
- 账户服务由 OLUME 独立承接，网关差异封装在服务端适配器中；桌面端不直接依赖 New API / One API 的管理接口。 登录身份锚点不可随模型连接换绑改变；V2 没有原始身份历史，升级前必须核对现存映射可信，不能宣称自动恢复旧归属。
- 云能力按对应端点及已实现合同分别判断，不能以登录成功代替所有服务可用。账户显示名和固定 30 款头像预设分别按独立能力开放，任意头像上传/清除、账单与支付仍在 main 边界关闭；核对 [客户端实施记录](docs/olume/iterations/cloud-readiness.md) 与 [预设头像](docs/olume/iterations/avatar-presets-ui.md)，不得借单一能力放开其他资料写入。显式写入头像时核对响应一致性后再更新缓存；改名仍保留未提交的未知旧头像。
- 旧数据扫描器 `legacy-olume-import/scanLegacyOlume` 始终只读；用户在旧数据导入页可一键预检系统主目录下的 `.olume`，或使用原生选择器选目录。默认路径只由 Main 解析，Renderer 只传来源动作；两种来源共用 owner 隔离、匿名报告和独立导入编排。Chat/附件及支持类型的 Agent 归档只读，不恢复模型/工具或 SDK；消息写入、删除、回退和上下文清空由 main 拒绝，置顶/启动回填不自动生成模型摘要。保留标题/置顶等整理行为；复杂 SDK 上下文及未验证媒体明确拒绝，不丢弃片段冒充完整迁移。旧渠道仅生成无凭据、无运行效力的草稿，用户再通过既有供应商设置授权。v1–v3 在内存复用旧升级规则，保留显式图片输入覆盖；OpenAI Images 独立映射只使用已声明协议和等价请求路径。旧绘画槽加密字段仅提示重填；用户触发默认读取或完成手动选择后才扫描，本机开发验收使用合成文件。 [字段映射](docs/olume/LEGACY-MODEL-AND-DRAWING-MIGRATION.md) 不解密旧凭证、不自动启用模型/旧定时任务、不使用会修复/回写的旧读取器。源零修改、幂等、恢复与撤销见 [Chat 导入](docs/olume/iterations/legacy-import-ui.md)、[Agent 归档](docs/olume/iterations/legacy-agent-history.md) 和 [配置草稿](docs/olume/iterations/legacy-provider-drafts.md)。
- 旧调度保存暂停迁移草稿，必须显式选择时区。仅已验证的时间规则允许通过既有编辑器重建为正式暂停自动化；重新选择模型和任务复用方式、核对工作区/通知后提交，首次 INSERT 即 paused，不得先激活再暂停。旧 daily/reuse、DST、窗口、次数和一次性补跑差异不可静默降格；恢复只核对原行，撤销仅删除仍暂停、未变且未运行的任务，正在加载的人工运行也须保护。见 [暂停重建](docs/olume/iterations/legacy-paused-schedules.md)。
- 历史的本地服务开发范围已由2026-11-02的新阿里云部署授权扩展；仍不授权修改旧生产数据库、借用既有用户凭据或付费调用。
- 缺失社交账号、服务地址、发布签名等非阻塞事项记录到 `docs/olume/ACCEPTANCE.md`，不虚构地址或承诺服务可用。
- 修改完使用 code-simplifier 技能复核本次改动，保持边界清楚、组件可读，避免顺带重构。
- 本次项目初始化与后续功能实现已获同步维护 README / AGENTS 的授权。保留必要的 LICENSE、NOTICE、第三方声明与来源记录。
- 主线计划见 `docs/olume/PLAN.md`，行为和源码映射见 `docs/upstream-parity/BASELINE.md`。

---

# 继承的客户端工程规则

> 本文件是 Codex 与 Claude Code 共用的项目指令正本。`CLAUDE.md` 只保留
> `@AGENTS.md`，不要在两处重复维护规则。

## 仓库边界

- 本仓库只负责 desktop、mobile 及其共享 packages。
- 服务端位于独立仓库；除非用户明确要求，不要跨仓修改服务端。
- 开始工作前先检查工作区状态和相关源码，不覆盖、不回退用户已有改动。

## 规则组织

- 开发与工程规则统一放在 `docs/dev-rules/`。
- 产品行为与体验规则统一放在 `docs/product-rules/`。
- UI 视觉、交互与内容设计规则统一放在 `docs/design-rules/`，权威视觉规范正文为
  `docs/design-rules/DESIGN.md`（根目录 `DESIGN.md` 仅为跳转入口），目录索引为
  `docs/design-rules/cindy-design-system.md`。
- 根 `AGENTS.md` 只保留所有任务都适用的规则、风险入口和文档索引。
- 目录或模块专属规则优先放到对应目录的嵌套 `AGENTS.md`；需要跨目录复用的
  专题说明放在 `docs/`，并由本文件写明触发条件。

## 当前规则索引

- 首次接触本仓、需要定位功能代码位置或判断新代码归属模块时，先读仓库地图
  `docs/dev-rules/repo-map.md`。
- 首次安装、修复依赖或准备新 worktree 时，必须先读
  `docs/dev-rules/environment-setup.md`。
- 首次理解模型配置架构，新增模型／供应商，更新模型窗口／价格／推理档位／默认值／本地推荐，
  或排查目录下发与显示错误前，必须先读 `docs/dev-rules/model-catalog-maintenance.md`：
  先看结构、覆盖顺序与修改位置，再按其中导航读取专题规则和实际代码；Server 正本与客户端
  离线副本需协调更新，客户端已支持、Server 已实现和生产已部署必须分别核验。
- 启动、调试或验证 Desktop 时，必须先读 `docs/dev-rules/desktop-development.md`。
- 修改 Desktop Renderer、preload、BrowserWindow、WebView、IPC、CSP、导航或 Electron
  特权能力前，必须先读 `docs/dev-rules/electron-security-and-process-boundaries.md`。
- 新增或修改 Desktop 独立窗口、辅助窗口或弹出型 `BrowserWindow` 前，必须遵守
  `docs/dev-rules/electron-security-and-process-boundaries.md` 的「独立辅助窗口统一生命周期
  基线」：复用既有控制器／基础设施，不得另造平行的预热、就绪握手、隐藏复用与崩溃恢复
  状态机。
- 修改凭证或授权信息处理、文件落盘位置、用户持久数据、临时文件或测试目录前，必须
  先读 `docs/dev-rules/credentials-and-local-storage.md`。
- 新增或修改媒体生成、导入、缓存、附件、持久化、协议解析或回收逻辑前，必须先读
  `docs/dev-rules/media-storage-and-protocols.md`。
- 修改 Desktop 数据库 schema、migration、companion script 或运行期数据库访问前，必须
  先读 `docs/dev-rules/database-and-migrations.md`。
- 开发、调试或验证 Mobile 时，必须先读 `docs/dev-rules/mobile-development.md`。
- 修改 `apps/mobile` 的原生配置、原生依赖、config plugin 或原生模块（`app.json`、
  `app.config.js`、`eas.json`、`apps/mobile/package.json`、`plugins/`、`modules/` 等会
  进入 runtime fingerprint 的输入）前，必须先读 `docs/dev-rules/mobile-development.md`
  的「冷更边界」：**除非必要，不得提交会改变指纹的改动**；会触发冷更的 PR 与技术框架
  变动同级，必须由仓库指定的把关人针对冷更明确确认后才能合并——不看改动大小，也不看谁
  提的，提交者身份不构成例外。
- 新增或调整产品功能、判断能力应进入 Core / Skill / 插件、设计人机交互或多端体验
  前，必须先读 `docs/product-rules/core-product-principles.md`。
- 新增或修改 Agent 管理用户自己的任务、定时任务、项目、伙伴的工具（`cindy_helper` /
  `cindy_scheduler` 等），或调整工具索引、工具的作用范围说明前，必须先读
  `docs/product-rules/agent-user-parity.md`：用户本人能做的（含跨电脑）Agent 也要能做并能在
  索引第一步发现；改完把现状台账写回去。
- 修改共享任务、跨账号访客邀请、共享上下文或共享成员权限前，必须先读
  `docs/product-rules/shared-task-mode.md`；复用 device-link，同账号远控行为不变。
- 修改 IM 工具授权、来源消息、多端确认或暂停期间的确认回执，或新增 IM 渠道前，
  必须先读 `docs/product-rules/im-permission-confirmation.md`；Desktop、Mobile 与共享
  packages 共用同一最终决定，渠道收到回答不代表执行已恢复。
- 新增或修改代输入（`request_input_handoff`、宿主步骤读取与执行、代输入卡、终端 askpass、
  单窗口实时画面、设备码识别，或任何经手主人填写值的路径）前，必须先读
  `docs/product-rules/input-handoff.md`：主人填写的值只交给宿主执行，不进模型、记录、日志、IM 与推送。
- 修改账号用量上限的判定、重置时刻来源，或普通任务／目标模式撞上限额后的等待与自动继续前，
  必须先读 `docs/product-rules/usage-limit-auto-continue.md`。
- 新增或修改自动发送／远程发送消息的路径、消息来源标签，或发给模型的来源说明前，必须先读
  `docs/product-rules/message-source.md`：界面标签与模型说明同源，两侧一起改。
- 修改伙伴（Bot）的身份、Session 生命周期、模型 fallback、工作目录、Skill / MCP 装配、
  委派协作或伙伴设置前，必须先读 `docs/product-rules/cindy-bots-runtime.md`。
- 修改伙伴的跨电脑身份、主力电脑（登记、接管、交出、降级）、云端对话层与资料上传，或
  `apps/desktop/src/main/companion-cloud/`、Chat Server 的伙伴 actor／1:1 房间合同前，必须先读
  `docs/product-rules/cloud-companions.md`。
- 新增或修改伙伴群聊的数据、发言编排、群专线 Session、分工（负责人、安排、分工 Session、群工作目录）、
  群聊界面或手机端群聊（`bot-groups` 远程资源、群推送深链）前，必须先读 `docs/product-rules/bot-group-chat.md`。
- 新增或修改 `/review`、Reviewer 任务、成果快照、Finding 协议、复核入口、结果呈现或
  复核生命周期前，必须先读 `docs/product-rules/review-product-direction.md`。
- 新增或修改按区域（`cn` / `global`）分支的逻辑、构建身份与命名、端点选择、区域相关
  UI 标注，或涉及两个版本关系的对外文案前，必须先读
  `docs/product-rules/region-and-editions.md`：**无限定词身份归 Global，未显式指定
  区域一律落在 `global`，只标注中国大陆版**。
- 新增或修改供应商分享（把远程供应商分享给其他账号）、分享链接、分享申请与审批、
  分享管理页，或受邀者使用分享供应商的任何路径前，必须先读
  `docs/product-rules/provider-sharing.md`；它为远程 Agent 通道新增跨账号授权，并允许
  中国大陆版与 Global 互享，与共享任务是两套独立授权。
- 新增或修改供应商组（把多台电脑上的同一个供应商合成一组）、组策略、组内电脑的添加与状态、
  经供应商组的任务分配或转发，或「远程与分享」页的组与用量前，必须先读
  `docs/product-rules/provider-groups.md`：Agent 始终在被选中的组内电脑上运行，组所在电脑
  只选电脑与转发，并负责按使用方隔离。
- 新增或修改任何界面、组件、布局、样式、动效或 UI 文案前，必须先读权威设计规范
  `docs/design-rules/DESIGN.md`；设计文档索引见
  `docs/design-rules/cindy-design-system.md`。
- 改完 Desktop renderer 界面（组件、样式、布局、文案、深浅色、多语言）后自检，先运行
  `pnpm ui:check --changed --theme all` 并查看输出的 `overview.png`，无需为此启动完整
  Desktop；输出中 `UNCOVERED` 的文件未被验证。发 PR 时运行 `pnpm ui:check:publish`，把输出的
  带图内容写进「UI 变化」。按改动类型选择验证方式见
  `docs/dev-rules/desktop-development.md`「按改动选择验证方式」。
- 新增或修改 Mobile（`apps/mobile`）界面上的文字前，必须先查
  `apps/mobile/docs/mobile-design-guide.md` §3「文字规范速查」：先定角色，再整行照抄字号、
  行高、字重、字色；五档中性字色、浅色字不配粗字重、11 档字号、必须配行高四条由
  `typographyTokenDiscipline.test.ts` 守护，角色是否选对靠 review。
- 做 UI 圆角分类或点击目标尺寸审查时，必须同时读 `docs/design-rules/DESIGN.md §5` 与
  `docs/design-rules/design-governance.md §13`；普通 UI 改动同样适用，不限于设计系统迁移 PR。
- 新增或修改设计 Token、主题系统、标准 UI 组件（primitive / pattern）、视觉类门禁脚本，
  或参与设计系统迁移 PR 前，必须先读治理合同
  `docs/design-rules/design-governance.md`：真相源边界、兼容红线、两级证据合同与
  PR 风险分类均以它为准；视觉规则本身仍以 `DESIGN.md` 为准。
- 新增或修改任何 UI 文案里的**产品术语**前，必须先查术语表 `i18n/GLOSSARY.md`：已裁决
  的术语照用，不自造译法；表里没有或拿不准的，在 `i18n/glossary.json` 加
  `status: "proposed"` 条目再讨论。门禁为 `pnpm check:i18n-glossary`，规则见
  `docs/dev-rules/engineering-conventions.md` §5.1。
- 修改个人 IM 渠道（`apps/desktop/src/main/im/**`）或官方 hook（`hook-control/**`）的
  找/建任务、命令、排队与插话、输入拼装、事件观察、交互、收尾或停止逻辑前，必须先读
  `docs/dev-rules/im-turn-flow.md`（入口账本、状态清单、不变量与迁移批次）。
- 新增或修改**任一 Telegram bot 的用户可见行为**（命令、消息呈现、收口策略、群行为、
  权限口径、附件与表情）前，必须先读能力台账 `docs/product-rules/telegram-bot-parity.md`：
  两个 bot 是两套架构，差异可以有但必须登记在表里；表里标「有意不同」的行**不要去
  "统一"**，动它要先推翻对应裁决。改完记得把对应行写回去。
- 文案里出现**任务 / 对话 / 消息**这几个词时，必须先读
  `docs/product-rules/task-and-conversation-naming.md`：`session` 面向用户叫「任务」，
  「对话」只用于任务内的交流过程与内容，单条往来叫「消息」；**「任务」与 `task` 同句出现
  时必须消解歧义**。这三个词的边界拿不准会直接做出用户能看见的不一致。
- 所有新增或修改的 UI 必须同时**实现** Light 与 Dark 两种模式（颜色一律走语义 token，
  禁止只适配一种模式的硬编码或条件补丁）；只实现一种模式视为未完成。**两种模式的实机
  目检不是硬性门槛**——能目检更好，做不到时如实写明哪种模式未验证，不得把「复用了 themed
  样式」当成「双模式已验证」。具体要求以 `docs/design-rules/DESIGN.md` 的双模式交付门槛
  为准。
- 修改 Orca 多 Agent 协同时，必须先读
  `docs/dev-rules/orca-team-architecture.md`。
- 修改 `packages/maker-core` 的 Agent 编排、prompt 组装、tool／MCP 暴露、translator、
  model 映射、usage 计量，或任何进入模型 system 段的提示词前，必须先读
  `docs/dev-rules/maker-core-and-agent-behavior.md`。
- 修改 PI harness 集成（`packages/maker-core/src/agents/pi/**`、`pi-host.ts`、
  `piEnvironment.ts`）、PI 会话权限／配置／system prompt／桥接，或 PI 相关的上线判断前，
  必须先读 `docs/dev-rules/pi-harness.md`（含设计原则、维护不变量与上线清单）。其中
  **Pi 原生能力非退化是红线**：Pi 原生允许的安装、更新、扩展加载与 Agent 自助修复，Cindy
  不得以静态分析、TUI／RPC 兼容提示、内容指纹、宿主审批或新增的“安全增强”为由拒绝、停用
  或变成不可逆流程；显式用户命令即授权。Cindy 只能增加可跳过的提示和更顺畅的 GUI，不能让
  Cindy Pi 比同版本原生 Pi 更难用。完整裁决见 `docs/dev-rules/pi-harness.md`「Pi 上游 GUI
  非退化红线」。
- 修改插件（`.cindy`）运行时、沙箱、权限、能力 slot、面板供片、网络／凭证／文件交接，
  或身份卡、管子协议、打包与编写手册前，必须先读
  `docs/dev-rules/plugin-security-and-authoring.md`。其中**存量插件兼容是红线**：任何
  插件系统改动（含批准状态 schema、指纹格式、manifest 校验、安装布局、包格式）都必须
  向下兼容——用户升级后什么都不做，已装、已批准、已启用的插件必须照旧可用，**绝不允许
  要求用户重新安装、重新确认权限或重新配置**。做不到就必须自带从旧版数据的自动迁移；
  自动迁移也做不到时，必须有明确提示 + 一次性批量恢复入口，且不丢用户已存的凭证与偏好。
  漏迁移 = P0，规则正文见该文件第 5 节。**改到插件基座**（运行时／沙箱、批准状态记录、
  能力 slot、打包与内容判据、manifest 契约、装入与权限确认 UI、已装列表投影）的 PR 一律
  走白名单确认门，需放行人明确 Approve 才能合并，不看 diff 大小、不因「是 bugfix／纯技术
  改动」豁免。**OLUME 上游更新适用范围**：每轮开发合入 Cindy 正式更新时，按前述
  上游优先原则执行；直接引入且无实质冲突的上游改动不重复触发逐项批准。存量兼容、
  权限边界和测试义务仍须核验，实质冲突才提交影响与决策。OLUME 自研基座改动仍走原门。
- 修改插件发现链（花名册注入、`ghost_list` / `ghost_info` / `ghost_call`）、插件运行期
  可见性门禁或 FORGE_GUIDE 作者契约前，必须先读 `docs/ghost-progressive-discovery.md`。
- 新增或修改插件持久 Library（library 槽、binding / 目录选择、随时迁移、
  回收站删除、SQLite 语句门或 `/library/` 面板投影）前，必须先读
  `docs/dev-rules/plugin-library-storage.md`。
- 修改客户端自动更新链路（`cindy-updater` 或 Electron 侧更新服务）前，必须先读
  `docs/dev-rules/cindy-updater.md`。
- 新增或修改 Desktop 日志、IPC 错误处理、main 侧业务逻辑与测试、跨平台（macOS／
  Windows）行为，或任何 UI 文案的 i18n 落地前，必须先读
  `docs/dev-rules/engineering-conventions.md`。
- 新增或改写任一测试前，必须先读
  `docs/dev-rules/engineering-conventions.md` §3.2「新增测试的价值门槛」。测试必须通过
  真实生产入口验证可观察结果，并说明 Bug／规则依据、现有覆盖缺口、最小失败输入和 tier；
  没有新的结果、错误、权限、持久化、协议或时序差异时停止增加用例。纯跨文件安全、
  权限、协议或设计契约才进入 guard；不得为了覆盖率、测试数量或复制常量／JSX／CSS／
  源码字面量而新增测试。同时遵守该节「性能预算」：新文件单独运行本机 5 秒内并在 PR
  填实测耗时；被测模块只加载一次，不在 `beforeEach`／逐用例 helper 里 `vi.resetModules()`；
  不做 ≥100ms 真实等待；同一模块的用例并入已有文件。`pnpm check:test-hygiene` 在 CI
  阻断违规，基线只减不增，不得手改基线放行。
- 修改客户端日志采集／脱敏／上报链路（`apps/desktop/src/main/log-upload/**`）、`logger.ts`
  的 main 日志行格式、崩溃判定或待补传标记前，必须先读
  `docs/dev-rules/log-upload-and-redaction.md`。其中三条是**不变量**：**记录边界**（写侧
  续行转义与读侧切分是同一条不变量的两半，破坏任一侧即隐私逃逸）、**白名单方向**
  （deny-by-default，不得改成黑名单——调试级别的功能日志是用户内容的主要泄漏源）、
  **标记代次 + 原子清除**（并发实例下仅靠时间戳会误删另一实例刚写的新崩溃标记）。
  脱敏规则**只增不减**，放宽任一条视为隐私变更、需重新评审。
- 修改本地协议 package、插件分发来源边界或 device-link 协议／relay／隧道
  payload／IPC allowlist，或任何改动跨端 wire protocol 前，必须先读
  `docs/dev-rules/protocol-compatibility.md`。
- 修改 package 依赖方向、main 进程模块加载方式，或主界面布局树结构前，必须先读
  `docs/dev-rules/architecture-invariants.md`。
- 新增或修改 Settings UI、配置文件、本地偏好、运行时 profile，或 agent／MCP／provider
  开关前，必须先读 `docs/dev-rules/configuration-and-overrides.md`。
- 新增或修改涉及 workdir 文件、agent 进程、会话数据的功能，新增 IPC channel／推送事件，
  或修改 device-link 的重试／超时／断链恢复逻辑前，必须先读
  `docs/dev-rules/remote-and-mobile-adaptation.md`；其中恢复路径改动必须回答该文件的
  「故障半径三问」。
- 在 Cindy 内嵌 worktree 会话里工作、准备提交或直推、或做 code review 前，必须先读
  `docs/dev-rules/development-workflow.md`。

## 通用工作流程

1. 先确认用户目标、仓库边界、当前分支、worktree 和工作区状态。
2. 尊重开发者或宿主已经提供的 Git 工作流。已有任务分支或 worktree 时直接复用，
   不嵌套创建；没有隔离方案时，可以建议新功能使用独立分支或 worktree，但不要
   擅自搬动或混用现有工作区。
3. 根据任务类型读取 `docs/dev-rules/`、`docs/product-rules/` 与
   `docs/design-rules/` 中相关规则。
4. 先读实际代码和测试，再决定实现；不要只依赖文档猜测现状。
5. 修改时保持范围最小，保护用户已有改动，不使用破坏性 Git 命令。
6. 完成后运行与风险匹配的检查，并 review 整体 diff。
7. 如实报告已验证、未验证、风险和需要用户决定的事项。

## Git 与交付

- 本仓默认 PR-first。代码和文档通常从非默认分支通过 PR 进入 `main`；只有仓库
  维护者明确选择例外时才允许直推主干。
- commit、push 和创建 PR 的执行时机由开发者或 Codex、Claude Code、Cindy 等宿主
  工作流决定；仓库规则本身不额外授权外部写操作。
- 提交 PR 时遵循 `.github/PULL_REQUEST_TEMPLATE.md`，如实说明改动、验证和风险。
- 非 fork 的非 draft PR 会触发自动 code review（`.github/workflows/pr-code-review.yml`），
  审阅口径见根目录 `REVIEW.md`。它是**建议性**检查，不替代人工 review，也不替代
  `client-ci` 的机器门禁；改动上述两份文件前先读 `REVIEW.md` 开头的说明。
- **DCO 签名（硬性要求）**：本仓每个 commit 都必须带 `Signed-off-by` trailer，且其中的
  名字与邮箱都要与 commit 的 author（或 committer）一致，用 `git commit -s` 生成；
  agent 的自动提交同样适用。PR 上的 DCO check（DCO GitHub App，配置见
  `.github/dco.yml`）会拦下漏签的 commit。`git commit` 没有自动签名的配置项，一次配好
  可跑 `pnpm dco:install-hook` 装 `.githooks/prepare-commit-msg`；提交前自查用
  `pnpm check:dco`。DCO 全文见根目录 `DCO`，贡献者说明见 `CONTRIBUTING.md`。
  对自动 code review 环境的说明：review 沙箱 checkout 出的 HEAD 可能是平台合成的
  瞬时 commit（不存在于本仓库、GitHub 上查不到该 SHA）；对这类合成 SHA 跑
  `check:dco` 的失败结果不构成缺签证据，不要据此报告 DCO 问题。判定 DCO 是否通过，
  一律以 PR 上的 DCO App check 与真实提交范围（`origin/main..PR head`）的结果为准。
- **提交前验证**：提交前必须完成与改动风险匹配的测试和相关 package 的类型检查。
  默认使用根 `pnpm test:unit:related` 选测；已按影响面完成等效定向验证时，不要求为了
  commit 重跑整仓测试。相关 package 运行
  `pnpm --filter <包名> run --if-present typecheck`（包名以该 package 的 `package.json`
  为准）。已执行检查的失败必须修复或明确说明既有故障，未执行项和原因须如实记录。
  本机资源预算、并发与跨任务排队由使用者或宿主决定，仓库不强制多个 session 串行。
  GitHub CI 保留完整单测与合并门禁；细则见 `docs/dev-rules/development-workflow.md`。
- 按风险追加验证：跨模块、高风险或基础设施改动追加更广泛验证（如
  `pnpm test:all`），最终以 CI 门禁为准。不得通过跳过、删除或弱化测试制造通过。

## 绝对安全底线

- 用户凭证、令牌、授权文件和密钥不得写入仓库或任何可能被 Git 跟踪的路径。
- 未经用户明确授权，不执行删除数据、覆盖改动、推送、发布、合并等外部或难以
  恢复的操作。
- 发现任务会触及系统提示词、更新器、协议兼容、数据库历史 migration、权限边界
  或用户数据安全时，必须先停下来核对专项规则，并在动手前向用户说明风险或
  请求确认。
