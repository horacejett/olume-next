# 桌面插件任务状态订阅与逐项授权

2026-12-26 · 基线 `7cfef539be` · 专项分支 `codex/v206-topic-proof`

## 支持范围

桌面在现有 13 个事件之外接入 `task-state` 的 `did-task-state-changed`。本机已启用的插件需要同时有任务状态声明与当前安装实例的明确许可。旧清单保留的声明、任务控制许可、后台自动更新或默认安装均不产生这项许可。已安装的旧插件可在本机详情页点「授权接收任务状态」。取消后可重试。未变更的轮次、会话和活动订阅保持原有行为。

本批不启用 `message`、`tool-execution`、`native-recovery` 或 `composer-state`。不增加云端转发、远程授权、回放历史或话题持久日志。通知不含正文、附件、命令参数、工作流标签和活动摘要。仅隐藏或改名不触发任务状态事件。

## 源码依据及适配

- 上游正式版 `v0.1.206`，提交 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。沿用桌面 `main/agent-island/service.ts` 的阶段变化、`main/localDb/ipc/sessions.ts` 的状态补丁、`taskEvents.ts`、`taskEventIndex.ts` 和 `subscriptionGateway.ts` 的状态投影与冷启动队列。复用原有 Forge 预演网关和技能说明。只移入已覆核的状态分支。
- 上游在 `2d7d546908` 删去逐项凭据。旧版 OLUME 已保留未开放主题的声明，若直接把整份清单视为已授权，旧插件将无提示接收状态。因此复用该提交父版 `2f4efcf0ad198645bbcba7404034d4bac40fa626` 的 `confirmedEventTopics`、`approvedEventTopics`、安装、升级和网关测试。沿用项目 Apache-2.0 许可及来源声明。
- `shared/ghost.ts` 计算升级权限差异时排除缺少许可的状态声明。三个实际安装或更新入口先复核确认事实和包摘要，仅保存确认表中出现的主题。收据读取、写入和运行投影均取已支持且仍声明的交集。同来源升级可保留批准，移除声明、换源归档和卸载不会自动带回旧授权。旧安装通过仅限可信桌面渲染器的 `ghosts:request-task-approval` 复用宿主确认，校验账号代次、精确实例、版本和窗口。
- 冷启动即使没有插件变动也会从当前已装清单重建索引。更换账号时清理监听，投递时检查账号、代次及未发送任务标记。入队和唤醒后复核实例与收据。首次测试发现命名空间原地变化时，仅比较目录和版本会误投，改用现有 `installedGhostMutationTargetToken` 再核对物理键、路径、命名空间和批准版本，投递前检查实际运行版本。失效条目丢弃，后续重新批准不补发。

## 验证记录

在独立工作树使用 `XDT_ISOLATED=1` 及临时插件包、测试账户标记和内存发送器。

```sh
pnpm --filter desktop exec vitest run --maxWorkers=2 src/shared/__tests__/{ghost,ghost.forward-compat,ghostInstallConsent}.test.ts src/main/{cindy-brain/__tests__/{ghostInstallConsent,ghostInstallConsentWindowBridge,ghostInstallConsentInteraction,subscriptionGateway,forgeSimulation},plugin-market/__tests__/install-manifest-read}.test.ts src/renderer/cindy-brain/__tests__/GhostInstallConsentHost.test.tsx src/main/mcp-integrations/__tests__/ghostWorkdirGate.test.ts src/renderer/features/plugin/__tests__/GhostPluginDetailSections.test.tsx src/main/cindy-brain/__tests__/{legacyGhostRecoveryOrchestration,legacyGhostRecoveryOrchestration.contract,GhostManager,ghostInstallReceipt,taskCapability,ghostIpcSenderTrust}.test.ts src/main/{agent-island/__tests__/service,localDb/ipc/__tests__/sessionsUpdate}.test.ts src/main/{cindy-brain/__tests__/forge,maker-host/__tests__/built-in-skills}.test.ts
```

- 22 个文件、1,607 项通过。真实安装管理器读取临时包，校验 SHA-256，覆盖新装与历史包更新、同权限静默更新、旧索引失效、停用、卸载和重新安装。处理器测试运行生产授权回调，检查拒绝、重试、过期窗口与同名异实例。网关测试覆盖 14 个已开放事件、错配和未授权事件、100 条缓冲溢出标记、唤醒期间停用、撤权、切号、改版、收据不可读和换实例。状态发送端在独立测试内运行，不启动真实插件或外部通道。
- TypeScript 5.9.3 使用桌面 tsconfig 的严格模式与环境声明，对 25 个变更源码和测试文件定向检查，0 错误。未重复运行全仓类型检查。
- 离线 Chromium 在 420 像素视口使用真实 `GhostInstallConsentContent` 和权限计算，五种语言共 15 组。首次安装显示四行，含可执行代码、轮次和会话、活动及任务状态。旧声明升级新增活动与任务状态两行。仅未开放主题只显示可执行代码。未发现翻译键外露、行内溢出或外部请求。详情页的拒绝、禁重复点击和再次确认使用 jsdom 验证。
- 未启动 Electron、连接真实账户、操作生产插件或验证发行包。其余四类订阅仍需独立数据入口、许可与投递验证。
