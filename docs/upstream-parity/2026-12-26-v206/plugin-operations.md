# v206 桌面插件跨机操作

专项分支 `codex/v206-plugin-operations`，起点 `4fcf229bba`，沿用上游 v0.1.206 (`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`) 原协议及测试，沿用仓内许可和第三方声明。正式主线及发包验收由集成记录确认。

## 第一批 · 设备操作与回执

- 原入口 `mcp-providers.ts` 校验本机当前任务、发起输入和主人身份，复用 `captureRemoteControlTargetAccess`、`remoteInvoke`。远端缺连接或对应能力时不回退到本机。设置更新、卸载和市场更新使用同一目标电脑。新增 `ghost_plugin_operation` 仅查询远端，必须使用原设备及原操作号。
- 设备请求经 `remotePluginAgent.ts`、`maker:remote-resources:invoke`、`RemoteResourceRegistry`、`MobilePluginPages.provider()`、`RemotePluginManagement`，由目标桌面的 `cindy-brain/index.ts` 解析已安装实例、读取审批、调用现有插件管道或安装器。市场更新通过真实安装返回值记录已安装版本。沙箱按目录、版本、批准、命名空间判定加载，Node 按同一实例、目录、版本、批准及进程状态判定。无法确认运行版本时保留空值。
- 远端卸载先返回目标桌面解析出的具体实例与版本，由发起任务的宿主向用户确认，再在目标机复核、提交。不是自动批准，也不要求在两台电脑上重复确认。市场确认卡包含设备名，确认中断运行任务需要显式标志。读设置仅开放插件公开声明的工具，写入需原 revision。实际落地沿用 OLUME 现有插件目录、市场来源与授权边界。
- 操作按设备、用户代次和操作号隔离。同号重放匹配原请求指纹，换参数、换控制端、共享访客或撤权拒绝。掉线后能查原回执，不会重发修改。设置回执还核验目标实例是否继续启用且批准未变。保留本机已加的写后鉴权检查。回执在目标进程内暂存，普通操作 15 分钟，Agent 写额外覆盖管道最长等待期。目标退出或回执过期后需重新核对安装或设置状态。
- 本批不宣称支持自动化单主机切换、远端市场目录检索、真实设备互联或线上发行。跨机预验收采用 SDK 1.32.2 直调与渐进发现、实际设备协议解析、资源提供者和目标机处理器、合成的宿主权限应答、安装实例与网络故障。没有接入在用账号、真实插件、生产中转或 Electron。

### 本地验证

桌面 8 个套件 527 项与工具 3 个套件 109 项。覆盖丢失卸载回复、禁用插件、修改权限后拒收、断线恢复、并发提交、超时、跨命名空间、更新后另一次安装及运行版本。初次检查发现工具分组重复键和 Node 测试夹具缺模拟批准，均已改正并复验。

```sh
pnpm --filter desktop typecheck
pnpm --filter cindy-tools exec tsc --noEmit
pnpm --filter desktop exec vitest run --maxWorkers 2 src/main/cindy-brain/__tests__/{nodeRuntimeBroker,remoteAgentOperations,remotePluginManagement,ghostInstallConsentInteraction}.test.ts src/main/cindy-brain/runtime/__tests__/GhostRuntime.test.ts src/main/mcp-integrations/__tests__/ghostWorkdirGate.test.ts src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts src/main/device-link/__tests__/remoteInvokeSendGuard.test.ts
pnpm --filter cindy-tools exec vitest run --maxWorkers 2 src/__tests__/{forgeSimulationSchema,ghostMcp,forgeAuthorManifest}.test.ts
```
