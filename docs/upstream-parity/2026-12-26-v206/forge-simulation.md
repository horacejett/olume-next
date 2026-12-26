# Forge 安装后的订阅事件预演

基线为 OLUME `e776ae0362` 和上游 v0.1.206 `ac1bb38cef`。上游许可为 Apache-2.0。移入 `86f8d33b52`（#15122）与后续场景校验、回执核验及相关测试。初次移入支持 11 种事件，后续增加自动化前置检查预演。

## 入口与执行

1. 用户允许 `ghost_forge_install` 后，安装回执增加 `instanceId`。个人、组织命名空间同名实例有各自的实例标识。安装授权、文件校验和更新事务沿用原路径。
2. 本机任务调用 `ghost_forge_simulate`，`instance_id` 取自回执，`scenario` 只使用合成事件。示例见 [Forge 手册 4.6.5](../../../apps/desktop/resources/system-skills/olume-plugin-creator/references/plugin-forge-simulation.md)。直接工具与 Codex 的 `call_tool` 均进入同一处理器。
3. 校验任务输入、账户边界、工作区、物理安装目录、实例键、确认的命名空间、来源、授权版本和包摘要。手动导入、市场安装、内置实例和失效回执无法充当 Forge 自测安装。沿用上游 32,768 字符及结构校验。
4. 每次预演创建独立的 `GhostSubscriptionGateway`，使用现有 `publish` 和缓冲投递逻辑。唤醒只改变内存状态，发送只记录 `wouldDeliver`，不启动插件进程、不投递真实会话、不调用模型。请求结束后清理队列，等待期间取消、切号或授权变更会拒绝返回原结果。

## 仍有差异

- v206 的解析器接受 17 种事件。当前主机支持 11 种，覆盖轮次开始与结束、会话创建与归档及切换、思考与审批及用户输入的开始与结束。未接入子任务用量、会话改名、消息创建、任务状态、工具执行和原生恢复事件。上游分发表还列有输入区快照，但 v206 的场景解析器不接受该事件。
- 8 个控制点中已接通自动化运行前检查。任务启动、轮次启动、模型请求、上下文、记忆检索、工具调用和工具结果尚待对应的授权与实际执行通道。未支持的场景仍返回 `UNSUPPORTED_SIMULATION`。
- 后续需要成组核对 `c7b3c8511d` 的运行控制、`6acc18cbdd` 的安装批准、`7fd9033a4d` 的工具生命周期和 `c4d3b35c25` 的默认选用规则。先在宿主确认实际会触发的事件及控制点，再移入相应模拟分支与实测。
- 上游场景和格式测试保留原代码。适配了桌面订阅表及当前 OLUME 手册路径。未使用用户的插件、真实凭据、在用任务或生产服务，未进行 Electron 实机测试或发布。

## 验收

SDK 1.32.2 回环使用临时目录，真实打包示例，使用 GhostManager 写入测试安装和授权回执。用户确认及外层安装事务由测试替身代替。个人、组织、本地三类实例均验证投递、未支持场景、非法任务标识和撤权。初次接线重复添加了已存在的工具分类，类型检查发现后已删除重复项。桌面 15 份 887 项、工具 3 份 109 项通过。按手册章节号读取并校验示例场景通过。

```sh
export XDT_ISOLATED=1
pnpm --filter cindy-tools exec tsc --noEmit
pnpm --filter desktop typecheck
pnpm --filter cindy-tools exec vitest run --maxWorkers=2 src/__tests__/{forgeSimulationSchema,ghostMcp,forgeAuthorManifest}.test.ts
pnpm --filter desktop exec vitest run --maxWorkers=2 src/main/mcp-integrations/__tests__/{ghostWorkdirGate,mcpContextBudget}.test.ts src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts src/main/cindy-brain/__tests__/{GhostManager,forge,forgeSimulation,forgePackPublishConsume,forgePackStaging,forgeScaffoldCapability,ghostInstallReceipt,ghostInstallConsent,ghostInstallConsentInteraction,pluginInstanceRegistry,pluginInstanceRegistryService,subscriptionGateway}.test.ts
```


## 第三十一批补充

桌面 `9ea7489e87` 已有调度检查和安装授权后，在 `d07fda821e` 复用 v206 的 `forgeSimulation.ts` 调度载荷、回执、超时与失败回调及两组原测。个人、组织及本机的 `ghostWorkdirGate.test.ts` 通过 MCP、打包、安装、回执与示例验证。保留 OLUME 的取消信号，新增可选模拟超时参数，实际定时任务仍按原来的 30 秒。传入不适用的模型裁决或默认选择时直接报告无效场景。模拟不运行真实插件或业务任务。

复验 `pnpm --filter desktop exec vitest run --maxWorkers 2 forgeSimulation.test.ts ghostWorkdirGate.test.ts subscriptionGateway.test.ts scheduleControlPointGate.test.ts built-in-skills.test.ts mcpContextBudget.test.ts`。405 项通过。预演测试覆盖未授权、禁用、未选择、实例变化、账号切换、超时、主动取消及计时器清理。工具包 `ghostMcp.test.ts`、`forgeAuthorManifest.test.ts` 共 107 项通过。内置手册及工具说明已同步。现有示例是预演示例，上游交互页面示例与宿主尚待成组核对。
