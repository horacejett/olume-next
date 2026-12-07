# OLUME

**跨 Agent / 模型接续先读统一交接。** 客户端当前源码为 0.0.51 / desktop 0.0.34，包含桌面深链注册修复与恢复码入口。线上云服务仍运行 0.1.26，恢复码等待独立 V6 云候选部署。每次开发进展更新 [统一工作原则与开发交接](docs/olume/HANDOVER.md)。

早期 **0.0.48 / desktop0.0.32 / maker-core0.0.7** 引入固定上游的一层作者／namespace 技能发现完整链路，重命名与卸载保持技能边界。同次技能列表复用已验证内置描述，预期兼容错误只降低日志等级。 [技能目录整合](docs/olume/iterations/skill-namespace-parity.md)

上一源码 **0.0.47 / desktop0.0.31 / mcps0.0.2**：技能发布结果不明时可明确恢复原操作，不重复上传或覆盖后来编辑的本地文件；用户与Agent复用同一发布链。独立审阅发现的文件回滚、早期取消、刷新换号三项竞态已修复，主线验收见[发布恢复记录](docs/olume/iterations/skillhub-publish-recovery.md)。正式技能端点仍关闭；云源码31已通过同SHA双平台完整发布/冷恢复，实际部署仍26，管理安装和真实供应商依赖尚未完成。

上一源码 **0.0.46 / desktop0.0.30 / maker-shared0.0.10**：补齐群规划停止/替换的独立能力协商，避免“停止成功后超时再次执行旧请求”。保留分工、默认关闭的本机自动接续和单发言无法安排时立即回复。实际生效需云端同时声明取消能力；新云28尚未部署，当前26仍有旧兼容行为。类型和行为由主线验收，证据见[群分工与取消](docs/olume/iterations/group-division.md)；没有运行 Electron/手机或发布安装包。

每轮先核验最新正式上游并直接复用可用源码和测试。2026-11-10 核验正式版为 v0.1.128 @9d62b213c960c63daa46996de8a606965f2f2299，Apache-2.0。本轮引入 v128 桌面协议注册子链。全应用基线为 v0.1.115，后续能力按完整子链逐项引入。 [发行专项](docs/olume/iterations/desktop-release-v128-2026-11-10.md)

独立服务 [codex/olume-cloud](https://github.com/horacejett/olume-next/tree/codex/olume-cloud) 实际部署 **0.1.26 @aadb8983c**。账户、设备/WSS、媒体、名片、群聊/共享任务、公开模型目录、个人插件待审回执已通过对应合成或公网验证；插件审核管理委派与128MiB代理规则尚待管理员安装。TURN 公网 UDP/TCP/TLS 矩阵通过、ICE开启，但完整跨账户桌面与手机远控仍未实测。模型网关/APNs无配置、组织Connection无真实authority，保持关闭；SkillHub云28已完成源码集成和本地冷恢复，OAuth broker缺真实provider配置仍关闭；正式端点尚未开放。见 [持续云对齐](docs/olume/CONTINUOUS-CLOUD-PARITY.md)。

下一代 OLUME AI 工作台。以成熟的本地 Agent、伙伴（Bot）、技能、工具和自动化能力为基础，统一接入 OLUME 品牌与账户服务。

桌面 0.0.17 已引入上游自建中转设置、IPC、主人配对/证书、安全存储、REST/WS路由和随包CLI；保留OLUME身份、空端点能力边界与TapDB禁用。合入后桌面类型及103项定向回归通过。源码/Chromium证据与未验证项见 [v121客户端映射](docs/upstream-parity/2026-11-02-client.md)；正式安装包与手机远控仍待实机验收。

每轮开发都追平 Cindy 的最新正式发布。无冲突的上游源码和测试原样引入。上游同类实现完整覆盖所需行为时，默认替换 OLUME 自研实现。有缺口时以它为底座，用现有 OLUME 代码补齐。只有实质冲突需要维护者决策。 [开发规则](AGENTS.md) · [上游升级流程](docs/olume/iterations/release-readiness.md#7-u01-可重复上游升级流程)

**当前处于初始化与开发阶段，尚未发布可验收安装包。** 桌面主要品牌资产与独立系统身份已接入并通过定向检查，源码构建已通过。移动端仍在待验收范围内。现有代码不代表所有云服务已部署或接入完成；最新状态、优先级建议与待决策见 [项目状态与接续](docs/olume/PROJECT-STATE.md)，验证边界见 [验收清单](docs/olume/ACCEPTANCE.md)。

- [官网](https://olume.ai) · [中国大陆站](https://olume.cn)
- [项目状态与接续：原则、进展、决策与下一步](docs/olume/PROJECT-STATE.md)
- [实施计划](docs/olume/PLAN.md) · [版本记录](CHANGELOG.md)
- [下一阶段：服务、功能与数据迁移](docs/olume/NEXT-PHASE.md)
- [开发环境](docs/dev-rules/environment-setup.md) · [仓库地图](docs/dev-rules/repo-map.md)

服务迁移、大功能对齐和旧数据迁移的三份源码调研已归档，入口与分工见 [专项交接](docs/olume/NEXT-PHASE.md)。已实现账户服务离线 HTTP 验收、客户端云能力边界，以及设置中的旧数据预检和 Chat 历史/附件导入；导入结果为只读历史，旧源保持不变。钉钉已接通任务文件回传，真实平台验收仍待完成。每批持续同步状态、验证记录和 CHANGELOG，技术批次交付不作为重新索要方向确认的停点。

旧 Agent 历史可从本机旧版默认目录或手动选择的目录导入为只读归档：支持文本、配对工具记录、思考和已验证附件，不续跑旧 SDK。旧路径和工具输出保持静态内容，置顶不会自动把历史发给模型；子任务、重放、截断及未验证媒体保留具体拒绝原因。范围与撤销限制见 [Agent 归档记录](docs/olume/iterations/legacy-agent-history.md)。

会议音频归档首版作为本地可导入插件提供：[源码与复现步骤](docs/olume/iterations/meeting-library.md)。支持音频导入、持久历史、播放和删除；单文件上限 50 MiB，尚无录音、转写与总结，也未随安装包自动内置。沿用现有插件沙箱和 Library，未改插件基座。

旧版模型和绘画配置可在新版首页的无模型引导或「设置 → 任务导入」中预检。Desktop 0.0.50 起，在旧版数据页点击「读取旧版数据」直接扫描 `~/.olume`，也可选择其他文件夹。支持渠道 v1–v3、明确的图片输入覆盖及符合条件的 OpenAI Images 草稿；已加密的独立绘画配置会提示在本机查看和重填。字段、默认值和作品迁移边界见 [旧版模型与绘画迁移](docs/olume/LEGACY-MODEL-AND-DRAWING-MIGRATION.md)。

旧定时任务可按名称预览并保存为暂停迁移草稿，需显式选择原任务时区。已验证的时间规则支持显式重建为正式暂停自动化：重新选择模型和任务复用方式、核对工作区与通知后提交，首次写入即暂停，不自动执行或停止旧任务。支持恢复确认及未变任务撤销；旧 daily/reuse、DST、窗口和次数等差异继续保留，详见 [暂停调度重建](docs/olume/iterations/legacy-paused-schedules.md)。

桌面头像库沿用旧版 OLume 的 30 款头像，内置伙伴模板同步使用；新增商务、政务、科技三款本地背景。配置支持当前合同的新版账户服务后，可在个人资料中保存显示名和预设头像；任意图片上传与清除暂未开放，未知旧头像保持。预设保存、失败和换号边界见 [客户端记录](docs/olume/iterations/avatar-presets-ui.md)，素材来源见 [视觉资产](docs/olume/VISUAL-ASSETS.md)。预设头像服务已部署，真实桌面保存交互尚未实测。

**TapDB 统计长期禁用。** 桌面启动不加载统计入口，桌面/移动端保留的入口也会直接返回；用户开关、环境变量或项目配置不能恢复采集。SDK 与原实现保留，便于后续合并；长期规则见 [AGENTS.md](AGENTS.md)。这条约束不影响必要的登录、模型或业务服务请求。

## 开发

使用 `.nvmrc` 锁定的 Node.js 22.22.3 和 `packageManager` 锁定的 pnpm 10.33.2。依赖保留锁文件版本；开发前阅读 [AGENTS.md](AGENTS.md)。

```sh
pnpm install --frozen-lockfile
pnpm --filter desktop typecheck
pnpm build:bundles # 仅源码构建，不启动应用或执行打包发布钩子
```

不要使用旧 OLume 的 Bun 安装流程覆盖本仓依赖。真实桌面启动、打包安装验收按维护者批准的验证范围进行。

每个完整代码批次至少完成受影响包的类型检查；并行桌面改动合入后集中检查，单测通过不代替 typecheck。

构建与分层验证、原生模块 ABI 注意事项见 [构建验证](docs/olume/BUILD-VALIDATION.md)。

旧版仍在服务真实用户，新版按独立应用与服务并行推进。生产切流、账号迁移、共用网关和 IM 配置变更遵循 [新旧并行约定](docs/olume/COEXISTENCE.md)，开发完成不等于允许停用旧版。

## 服务边界

客户端 → OLUME 账户与通道服务 → 网关适配器 → New API / One API。中国大陆与 Global 账户池维持隔离；尚未配置的社交入口和云能力不会以虚构地址代替。

客户端本仓 `apps/account-service` 仅保留来源快照；实际服务在独立cloud分支，支持已有通道账户授权、固定登录身份、显式模型绑定、会话与推理代理、离线备份恢复。已有身份可重新验证原登录来源后设置独立 OLUME 密码，此后网关不可用时仍能登录原账户；模型不可用会单独提示。本人改密与全部资源会话退出已随云22部署，桌面42已接安全入口；开放注册、密码找回及 MFA 尚未实现，模型网关仍未配置。当前账户V5与部署边界见 [统一交接](docs/olume/HANDOVER.md)；早期来源与迁移证据见 [账户服务说明](docs/olume/ACCOUNT-SERVICE.md)，不以旧快照替代当前状态。

桌面设置中的「模型连接」接入重新授权和显式更换通道账户；保持 OLUME 身份，密码不持久化。断网或取消后的未知提交结果不会自动重发；读取当前状态与恢复连接是独立操作。入口及并发验证见 [绑定实施记录](docs/olume/iterations/gateway-binding-ui.md)，真实服务与桌面联调仍待完成。

云能力按对应服务配置分别开放；只有登录地址不能启用跨设备、市场、OAuth 或心跳。未配置的关键请求入口会在主进程短路；显示名和固定预设头像客户端已接入，任意图片云存储、账单与支付仍在待办范围。27 类出站服务已有源码审计；此边界不限制本地 Bot 或用户自配模型，不代表已完成真机抓包或生产联调。

## 开源说明

基于 [Cindy](https://github.com/makecindy/cindy)（Apache-2.0）。保留 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与第三方声明；锁定来源及改动记录见 [源码基线](docs/upstream-parity/BASELINE.md)。
