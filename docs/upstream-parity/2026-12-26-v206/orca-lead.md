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
