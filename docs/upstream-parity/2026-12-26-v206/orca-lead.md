# 已挂载协同工具的本机 ACP 主会话接收自动回报

基于正式桌面代码 `9f9f05060ba47713f743a70e41a8e2a05cb92357`，比对上游 v0.1.206 的 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`（#24992）和前置 `4c076964f6`（#13596）。沿用上游 Apache-2.0 源代码和测试。早期后台协同改动 `591ce7f990` 没有接入本次主进程的回报路径。

## 为什么需要适配

上游已能对 ACP 执行协同会话恢复，缺陷发生在已经装好工具后仍触发重建。本地 `Maker.getSession` 和 `getSessionMeta` 只返回内置引擎，注册时的角色更新会跳过 ACP，随后自动回报在分发器就会因找不到主会话而失败。单独修改工具缓存无法让回报送达。保留通用入口对插件的既有隔离，专门为主持当前团队的已授权本机运行实例接线。

## 真实调用路径

1. `orcaLifecycleService.startTeam/enableTeam` 新建团队时传递 `newTeam`。复用上游角色提示、按账号和团队消费一次的简报及角色缓存。通过 `Session.hasAcceptedMcpServer` 读取 ACP 握手结果。仅在实例确实接收协同服务且设置角色成功后标记工具已加载。终止团队或关闭实例时清理简报。
2. `orcaTeamService` 收到 Worker 终态，宿主的 `sendAutoBridgeToLead` 标记自动回报，经过原有审查、分发和会话发送锁。`orcaMountedAcpLead` 使用 `getEngineSession` 和 `getEngineSessionMeta` 校验同账号、桌面来源、活跃状态、工作目录、已批准插件包、项目协同开关、任务授权、当前团队及 Worker 归属。发起引擎请求前再次核对。撤权、换号、换团队、隐藏任务和远端实例不会通过此路径。
3. 复用原有 `Session.send`、消息落库、变更集与回报受理机制。运行中和未授权状态不冒充已送达，不让内置引擎队列重开 ACP。已拒收的回报仍由原有 `retryAfterRejectedDelivery` 机制处理。

## 验证与范围

- 先在原分发路径复现自动回报未受理。适配上游回归用例，运行实际 `AcpAgent`、`Session` 和 `createOrcaInterAgentDispatcher`，使用内存协议对端和合成任务数据。会话建立一次，恢复零次，原对话、角色简报与 Worker 回报连续可见，下一轮不重复简报。还覆盖发送锁内撤销授权、错配 Worker、忙碌与非自动输入。
- 桌面 Vitest 单 worker 跑 `src/main/maker-ipc/__tests__/orca`、`makerSendTransaction`、`pluginStartTeamAdmission`、`localPluginEngineSession` 和 `makerEventHotPathOrdering`，29 文件 1,637 项通过。maker-core 的 `acp-session.test.ts` 254 项通过。含 Claude Code、Codex、Pi 和远程原回归。
- 12 个变更 TS 文件按桌面配置做语义与语法检查通过。品牌术语和测试卫生检查通过，对照 `origin/codex/olume-foundation`。未改版本、公共台账及安装包。
- 本批覆盖已运行且已装好工具的本机 ACP Lead 的自动回报。未放开冷启动、通用插件队列、远端插件或额外的外部输入授权。没有运行 Electron、真实插件或在线模型，整仓类型检查及应用级验证由桌面集成任务统一进行。

## 再验写库期间的授权变化

在 `e1483a5ffb2366b8f4c404dd56dab46a312bc50f` 上复验 #24992 移植后的本机路径。原来的第一次检查早于 `onAccepted`，等待 Git 变更集、消息发布与接受回调期间仍能撤销授权。合成 ACP 对端的 6 组测试先复现错误投递，再验证以下修正。

- 仅本机已挂载的 ACP 主会话先准备变更集，再用消息库现成的 `beforePublish` 在发布前后确认授权，发布期间撤权会回滚对应行。复用 `resolveAutoReviewUserIntent` 在异步准备全部完成后重新验证团队、Worker 归属及权限，返回空值保留原审查意图。最后用同步 `onDispatching` 再核对账号、引擎、工具与批准包。
- 同步授权拒绝与既有生命周期观察器共用“确认未发送”处理。原先同样的拒绝会误入 250 毫秒尾包等待，单测复现重试误报 `SESSION_RUNNING`。未改变真实引擎错误的等待时间。
- 只有主会话在受理前明确忙碌且复核通过，才返回 `mountedLeadBusy`。已发布后、发往引擎前发生变化的历史记录保留，使用上游 `reportClientId` 复用同一条记录，避免再次发布、重复登记。标识由空闲补投专项负责生成并传入，分发器自身不启动补投。未授权、已受理或状态不明的失败不会被标记为可自动补投。
- 合成测试覆盖变更集等待期间换账号、换团队和撤销插件批准，提交时换团队，受理回调结束时换团队，以及调用引擎前一刻撤销批准。6 个场景均未向 ACP 发送被拒绝的请求。恢复授权并显式重试后每份回报仅产生一次有效提示。另用内存 SQLite 验证同一回报重复调用只生成一条历史和一次消息创建回调。
- 桌面 29 个测试文件 1,628 项、maker-core 两个文件 406 项通过，6 个 TS 文件语义和语法检查通过。未启动 Electron 或使用真实账号与在线模型。
