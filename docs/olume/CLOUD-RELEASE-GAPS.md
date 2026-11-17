# 自有云能力与正式包验收缺口

**最近逐项复核**见 [v137 正式端到端核验](iterations/cloud-brand-acceptance-v137.md)，含 BOT 现场反馈、云缺项及三个候选的交付边界。

范围为下一代 OLUME 国内正式分支。2026-11-15 核验 Cindy 正式版 `v0.1.136`、`7227e8311a2d782f399323b21483c072fb1353b8`、Apache-2.0（LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`）。GitHub API 核验仓库 `makecindy/cindy`。源码参照 [随包端点](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/config/endpoint.json) 和 [正式发行](https://github.com/makecindy/cindy/releases/tag/v0.1.136)。上游桌面与移动仓提供客户端合同，市场内容和私有服务需另核来源。

每项分别记录源码、现网启用、来自实际安装包的行为和剩余门槛。只有验收了真实入口、权限边界、合规出站、失败恢复和退出撤权的功能才能计入“装包可用”。

| 业务 | 当前真实证据与缺口 |
| --- | --- |
| 账户与用户开通 | `c.olume.cn` 的独立账户及国内通道身份已走实际签名 0.0.39 的浏览器授权及工作台。Desktop 0.0.41 原生表单与云37的独立账号、通道、PKCE、MFA 拒绝已在隔离联调验证，实际签名新包仍待验。公开注册、恢复、MFA、组织和账号生命周期仍有缺口。 [云37执行单](https://github.com/horacejett/olume-next/blob/b58ac48ac67d54b14ccc24e8965389029dd1fed6/docs/cloud37-native-account-rollout-2026-11-16.md) |
| 官方模型、云授权与目录 | 自有公共目录、账号模型网关和真实 DeepSeek 流式响应已证实。正式安装包内源地址通过；同包实际工作台的官方模型选择、推理、取消和计费还需验证。完整模型目录、组织共享、云 BYOK、支付和用量策略仍有差距。 |
| SkillHub | 云36受限审核和 200 MiB 专用上传规则已安装。十项经许可核验的独立技能已公开，两套同账号客户端配置均从正式域实际下载、安装并比对文件。已验私有条目撤下及旧票据失效。0.0.40 以上源码接入，0.0.39 DMG 无市场端点，实际新版安装包和组织分发待验。 [实际发布证据](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/skillhub-v136-initial-catalog-2026-11-15.md) |
| 插件社区与第三方授权 | 云35小包提审和撤回已有证据。固定 0.0.41 包将发行版本用作宿主级别，兼容包会被过滤。0.0.42 源码改用经验证的插件宿主级别，隔离云验列表、下载、实际插件落盘及撤回，正式市场与完整安装包仍需联验。SkillHub 使用独立合同并已验。OAuth broker 有服务代码和合成验证，实际供应商授权待验。 [市场源码映射](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/upstream-parity/plugin-community-v136-2026-11-16.md) |
| 设备、群、邀请、分享和公网远控 | 自有 WSS、设备目录、群和邀请服务已部署。H5 经实际中继读取合成桌面会话；真实双设备、双账号群协作、WebRTC 媒体、附件、同包退出撤权待逐项核验。新 share/webhook/Agent Net 端点须按 v0.1.136 源码另建行为映射，已有深链与共享任务不能覆盖这些新增合同。 |
| 手机 H5 和原生 | `m.olume.cn` 0.1.14 与云37公网登录、TLS、精确 PKCE 回跳、设备目录和退出已验，旧 Cookie 失效。现网为只读，文字发送及停止请求均拒绝。可写路径通过合成测试，真实手机与桌面联验待做。旧 `h5.olume.cn` 保持 0.1.11。原生整包、热更及推送另列。 [云37验收](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud37-native-account-rollout-2026-11-16.md) |
| 托管语音与在线集成 | 受限语音、OAuth 和已有 IM 本机配置需要与正式托管服务分开验。`voiceApiBaseUrl`、`oauthBrokerApiBaseUrl`、`githubApiBaseUrl` 及服务端 IM hook 目的地当前空。真实语音入驻、预算、停止、GitHub 事件触发、官方 IM 中继、主动推送尚无正式端到端证据。 |
| 分发、更新、诊断 | 0.0.41 国内 macOS arm64 DMG、App ZIP 已完成 Apple 公证、装订、Gatekeeper 及默认钥匙串烟测。0.0.39→0.0.40 已实测回环更新和撤回。自有公开下载、正式更新及其他平台仍待验。桌面候选关闭云日志上传，保留本地日志。TapDB 永久禁用。 [桌面制品](iterations/desktop-cn-package-2026-11-15.md#国内-0041-应用内登录候选) |
| 云38共享任务邀请候选 | 新桌面邀请提示已在源码兼容，固定使用 `olume-next://`。76 项定向通过，待云38启用和新包实际唤起。v136 新增群和插件短链、Webhook、AgentNet 仍各自验收。 [上游源码矩阵](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/upstream-parity/cloud-endpoints-v136-2026-11-16.md) |
| 官网、品牌入口与运行状态 | 随包官网指 `olume.cn`。帮助、条款、支持、公开分享页、站外回退和匿名访问按真实页面逐一复验。国内账户的桌面登录采用自有服务的 PKCE loopback，已随实际签名包走通。通用 heartbeat 和统计保持空；正常业务的设备在线状态通过独立 WSS 验证。 |

定位上游新增端点时，以固定 Tag 的 JSON 和对应源码为准。`agentNetApiBaseUrl`、`webhookApiBaseUrl`、`feishuHookWsUrl`、`shareBaseUrl` 在 v0.1.136 已出现在随包清单；国内候选没有这些配置。它们各自进入接续清单，须验证具体入口、授权及失败行为，不能用已有群聊或飞书 Bot 代替验收。

## BOT 消息平台主动推送

2026-11-17 复核客户端 `69c38bc9eb`。BOT「消息平台」的常规对话由平台入站触发，按机器人、发送人和会话话题关联本轮，回复回原对话。连接配置未提供通用的主动投递目的地。一次入站产生的会话授权不能延用到其他轮次或当成默认收件人。 [收发入口](../../apps/desktop/src/main/im/shared/messageHandler.ts) · [连接类型](../../apps/desktop/src/shared/botImConnection.ts)

- 飞书 / Lark 已有 BOT 主任务显式发消息、发文件给该应用已绑定的主人。定时任务另有个人飞书通知和已配置的企业微信群 Webhook，后者独立于 BOT「消息平台」的智能机器人连接。 [飞书 BOT 路由](../../apps/desktop/src/main/mcp-integrations/feishuTransportRouting.ts) · [定时通知](../../apps/desktop/src/main/scheduler-host/notifier.ts)
- 企业微信和钉钉的适配层可向已知目标主动发送。首次私聊用来确定主人，旧连接接管可以沿用已绑定身份。底层能力尚无通用的 BOT 选人、选群及定时投递入口。 [企业微信发送](../../packages/lizi-im/src/wecom/index.ts) · [钉钉发送](../../packages/lizi-im/src/dingtalk/api.ts)
- Telegram 私聊初次启动受平台约束，现有即时发送工具仅使用当前 Telegram 轮次目标。Discord 已能向配置的主人尝试发送连接通知，通用任务投递仍待补齐。 [Telegram 平台规则](https://core.telegram.org/bots#how-are-bots-different-from-users) · [Telegram 工具](../../apps/desktop/src/main/mcp-integrations/telegramBotMcpServer.ts) · [Discord 连接通知](../../packages/lizi-im/src/discord/index.ts)

待验场景为主人明确授权一个私聊或群，把它绑定到例行任务。需验证重复送达、权限撤销、账号切换和桌面离线后的行为。本次证据为源码与平台文档，尚无新增实发结果。

### 指定收件人的实施评估

基线 `556747a548`。BOT「消息平台」可绑定钉钉、企业微信、飞书 / Lark、Telegram 和 Discord，并另有个人微信绑定入口。桌面还保留托管 Telegram、Slack、X 的 Hook 客户端，国内随包配置的三个中继地址均为空。 [BOT 页面](../../apps/desktop/src/renderer/features/bots/BotChannelsPage.tsx) · [国内端点](../../config/endpoint.json)

| 渠道 | 可复用的定向发送与限制 |
| --- | --- |
| 钉钉 | 复用主动单聊接口和员工 `userId`，由同一个连接的 `robotCode` 发出。主动发送直接走平台 API，核对 `processQueryKey`、无效员工和限流名单。 [发送适配](../../packages/lizi-im/src/dingtalk/api.ts) · [单聊接口](https://open.dingtalk.com/document/orgapp/chatbots-send-one-on-one-chat-messages-in-batches) |
| 企业微信 | 复用智能机器人长连接的主动发送。用该连接可用的 `userid`，跳过入站回复帧，验从未互动和已有互动的成员。 [发送适配](../../packages/lizi-im/src/wecom/index.ts) · [官方 SDK](https://github.com/WecomTeam/aibot-node-sdk#sendmessage-详细说明) |
| 飞书 / Lark | 复用 BOT 主会话的连接归属校验与发消息能力，把只发给绑定主人的选择扩为发送应用可见范围内的已确认联系人，收件人 `open_id` 与应用绑定。 [出站路由](../../apps/desktop/src/main/mcp-integrations/feishuTransportRouting.ts) · [可见范围](https://open.feishu.cn/solutions/detail/ticket?lang=zh-CN) |
| 自建 Telegram、Discord | Telegram 的 `chat_id` 要求用户先启动同一个机器人的私聊。Discord 复用按用户 ID 建立或取得私聊的适配器，处理平台拒绝。 [Telegram 平台规则](https://core.telegram.org/bots#how-are-bots-different-from-users) · [Discord 发送适配](../../packages/lizi-im/src/discord/outbound.ts) |
| 个人微信 | 可指定已有会话上下文的联系人。主动发信需要当前绑定代次的 `contextToken`，显式指定收件人时禁止回退到最近联系人。 [个人微信发送](../../apps/desktop/src/main/im/wechat/WechatIM.ts) · [现有工具选人](../../packages/lizi-mcps/src/providers.ts) |

建议第一批钉钉和企业微信做桌面指定单人和纯文本。联系人按账号、BOT 连接与组织隔离，允许手动绑定平台 ID 和常用显示名，歧义时让用户选人。发信工具与界面共用主进程投递接口，沿用已有授权流程，发送前再校验连接归属、代次和收件人。同一个发送请求在 OLUME 端去重，区分平台已受理、拒绝和结果未知，未知时不盲目重发。后续复用同一入口补其他自建连接、指定群和例行任务。托管渠道另查服务契约与部署。当前结论来自源码与公开平台文档，未做生产发信。

### OLUME 群聊与钉钉群聊的边界

客户端 `80f45530b6` 的 OLUME 群创建和消息写入走自身 Chat Server，兼容本机历史群。钉钉回调按机器人 AppKey 和 `conversationId` 进入该 BOT 的独立渠道会话，终稿回原钉钉群。群消息在绑好主人之后才接收，常规唤起要求 `@` 机器人。代码未提供 OLUME 群 ID 与钉钉群 ID 的映射、群成员同步或双向消息转发。同一个 BOT 可以各自在两边工作，聊天上下文由各自的会话维护。 [OLUME 群发送](../../apps/desktop/src/main/maker-ipc/chatServer.ts) · [钉钉回调](../../packages/lizi-im/src/dingtalk/index.ts) · [渠道专线路由](../../apps/desktop/src/main/im/shared/imBotBindingRoute.ts)

### 连接模式提案

维护者提出开放与专属两种模式，待实施。模式按每条 BOT 消息平台连接配置。开放模式把平台允许送达的消息按用户、群或话题分流，回复回来源会话，外部用户会话不借用主人的历史与授权。钉钉与企微当前均有首个私聊绑定主人的处理，默认不能直接当成开放模式。 [钉钉入站](../../packages/lizi-im/src/dingtalk/index.ts) · [企微入站](../../packages/lizi-im/src/wecom/index.ts) · [BOT 会话路由](../../apps/desktop/src/main/im/shared/turnRunner.ts)

专属模式由连接管理员预先指定该平台用户 ID，私聊输入和通过此连接发出的主动通知都只面向该用户。群消息默认不触发，不把其他用户的消息转给主人。只有明确发送指令或已配置的例行任务触发主动投递。Telegram、Discord 已支持预填主人 ID；钉钉、企微的接管流程已有预设能力，可在新建连接时复用，启用后不再由首个发件人认领。平台可达条件仍逐项验收。既有连接保持原入站规则，只有显式切换才启用新模式。 [配置类型](../../apps/desktop/src/shared/botImConnection.ts) · [预设主人入口](../../apps/desktop/src/main/im/shared/botImConnectionRuntime.ts)

## 技能内容

固定上游清单有 34 个 `SKILL.md`，其中 30 个随十套内置伙伴 0.5.2 提供。OLUME 原 0.5.1 已有这些同名技能，升级时一并核对随包资源、执行权限和依赖。其余 4 个属于系统目录，现有技能作者、插件作者和学习三个系统技能，应逐项比对新依赖；新增主题制作依赖完整的主题 V2。技能包带来源、固定 commit、许可证、运行时依赖、测试证据和审核结果进入首批目录。资料页显示、可下载和开放授权分别核验；付费或未授权市场内容留在原来源。

首批合入 `b56d148853b`。十套既有伙伴的 30 份上游 Skill 中有 19 份兼容更新，其他 11 份原内容相同。保留已有 OLUME 头像、工具、脚本和自动化。主题 V2、插件制作器的新 API 依赖留在源码映射表，不能独立作为可用技能发布。 [逐项来源和测试](../upstream-parity/bundled-companion-skills-v136.md)

云端审核与安装执行证据见 [SkillHub 就绪记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/skillhub-cloud35-readiness-2026-11-15.md)。正式包进入公开分发之前，以首批确有源码授权的样例走发布、审核、列表、实际安装和撤下，并验证旧 0.0.39 与新候选的边界。
