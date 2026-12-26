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

## 第二批 · 选择主机与实际调度

- 新增 `ghost_automation_host` 的读取与选择。本机选择只接受明确的命名空间和已批准的已装实例。由原始会话的宿主审批，审批返回后重新核验审批令牌、授权和当前工作区。跨机选择复用第一批目标电脑确认及回执，超时后按操作号核实结果。读取不弹窗，选择不会自动创建或启动定时任务。
- 插件内的 `deviceSync({ op: 'automationHost' | 'selectAutomationHost' })` 走已存在的桌面桥。仅开放给声明设备同步且具备对应能力的插件，按设备代次和逻辑安装身份区分请求。设备名称来自本机设备列表，使用当前桌面的确认弹窗。变更前比较 revision，设备变更或失去权限后拒绝返回任务。
- 授权站通过正式设备接口 GET/PUT `/api/device-link/plugin-automation-host` 和 POST `/api/device-link/plugin-automation-host/run`，与用户自托管的中转分开。重试前复核归属。仅在收到主机确认后读取当前账号下同键的任务，读取后再次校验。
- 已有数据表、映射器和调度引擎保存和校验 `primaryHostKey`。本批在桌面调度入口将原版租约保护应用到任务和脚本，早于本地锁及预执行检查。拒绝未经授权的远端执行和跨设备会话绑定。按原协议验证租期、续租、释放，超时或续租失败时中止，并在账号切换时立即取消运行信号。没有绑定的任务仍走原流程。主动中止不能撤销已经完成的外部效果。
- 端口适配沿用本地账户与弹窗桥。未更改云端或任何生产账户。本地验证包含合成 HTTP 服务、实际请求封装、内存 SQLite、远端设备处理器、真实 SDK 直调及渐进模式。单机测试没有覆盖生产双机竞争、真实 Electron 宿主或实际插件的定时触发。云端必须独立验证租约互斥和修订号冲突。未就绪时绑定任务跳过，不能据此认定已上线。插件发起新建草稿到保存的路径另列。

### 本地验证

桌面 10 套 535 项、工具 3 套 109 项。覆盖强制 401 重试换账号、租约超时、续租失败、回执丢失、审批中断、切换账号、按插件来源及工作区隔离。第一次类型检查检出本地命名空间常量漏迁，已按上游补齐并加测试。

```sh
pnpm --filter desktop typecheck
pnpm --filter cindy-tools exec tsc --noEmit
pnpm --filter desktop exec vitest run --maxWorkers 2 src/main/cindy-brain/__tests__/{deviceSyncSlot,remoteAgentOperations,remotePluginManagement,pluginAutomationAccount}.test.ts src/main/mcp-integrations/__tests__/ghostWorkdirGate.test.ts src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts src/main/__tests__/serverApiClient.test.ts src/main/scheduler-host/__tests__/{pluginAutomationHostGuard,runnerModelSelection,scriptRunner}.test.ts
pnpm --filter cindy-tools exec vitest run --maxWorkers 2 src/__tests__/{forgeSimulationSchema,ghostMcp,forgeAuthorManifest}.test.ts
```
