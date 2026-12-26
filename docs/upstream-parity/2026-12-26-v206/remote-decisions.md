# 同账号电脑之间的远程决策

基于 OLUME `8ffded8fc4`，对照上游 v0.1.206（`ac1bb38cef`，Apache-2.0）。复用 `b6503a4106` 和 `bec67429dc` 中的协议、控制端、执行端、任务队列与适用回归，接入现有同账号 Device Link。保留 `maker:remote-agent:v1` 通道与协议版本 1。

## 实际使用路径

1. 在提供模型的电脑登录同一账号、开启远程控制，并允许目标供应商及模型接受远程调用。该电脑需要在线。
2. 在控制端让任务调用 `model_decisions`，先传 `action=list_models` 和 `include_remote=true`。只有显式请求才查询远程目录。选择 `source=remote` 的模型后，调用 `action=request`，使用返回的 `agent_device_id`、`provider_id` 和模型 `id`（填入 `model_id`）。
3. 桌面 `cindy-evaluate/service.ts` 的默认 `callEvaluate` 进入 `remoteDecisions.ts`。控制端核对设备、账号、能力和模型后，按 `caps → list → start → read → release` 发送。结果没有远程密钥，远端请求失败不会自动转给本机或其他模型。
4. 执行端由 `maker-host/index.ts` 调用 `installRemoteAgentHost`，经 `remote-agent/host/service.ts` 接通 `runHost.ts` 的决策处理和本机模型。模拟决策走指定的文本模型，原生决策走 OpenAI 接口。控制端按现有会话权限读取图片，执行端只接受内联图片，不读控制端指定的执行端路径。切换账号时卸载宿主并清除任务。

## 兼容与权限

- 旧端缺少布尔能力 `decisions=true` 时不会列出或收到任务。控制端排除本机、移动设备、离线设备和未开启控制的电脑。提交前再次核对会话、账号、授权、连接和目录。未获准的模型不能通过手填标识调用。
- 执行端按控制端和请求 ID 隔离任务，重发同一请求不重复执行。撤销设备或模型权限时停止在途任务并丢弃结果。已发送后中断且无法确认结果时返回 `SUBMISSION_OUTCOME_UNKNOWN`，避免自动重试。沿用上游的任务保留期和并发上限。
- 本批仅接入同账号电脑。原共享与组中转依赖成员级授权、预算和用量回执。本地执行入口拒绝来宾与中转，不能用同账号权限代替。保留上游共享协议的隔离测试，不计作共享联验通过。
- 本机 System One、远程重排、跨设备插件模型选择器、跨账户共享及原生多账号池未在本批开放。模拟模型沿用当前文本接口，缺少逐次 token 回执时只统计成功调用次数。原生调用按返回的实际用量记账。

## 验收证据

上游三项协议测试在原基线失败，接回后通过。使用合成账号、设备目录、临时工作区和假提供方。实际执行了默认服务路由、控制端与执行端内存联验、41 道题的原生图片决策、断线后的结果状态、旧端兼容、越权拒绝、撤权取消和重复提交。没有连接线上账号、真实模型或在用设备，也未进行两台真实电脑的网络联验。

| 范围 | 结果 |
| --- | --- |
| Device Link | 64 个文件，1,600 项通过 |
| 模型供应商 | 63 个文件，1,671 项通过 |
| 桌面定向回归 | 12 个文件，476 项通过 |

桌面全量类型检查、13 个变更桌面文件的补充类型检查、两个依赖包的构建类型检查和测试规范检查均通过。

复测命令如下。

```sh
export XDT_ISOLATED=1
pnpm --filter @cindy/device-link build
pnpm --filter @cindy/model-providers build
pnpm --filter desktop typecheck
pnpm --filter @cindy/device-link exec vitest run --maxWorkers=2
pnpm --filter @cindy/model-providers exec vitest run --maxWorkers=2
pnpm --filter desktop exec vitest run --maxWorkers=2 \
  src/main/cindy-evaluate \
  src/main/mcp-integrations/__tests__/ghostWorkdirGate.test.ts \
  src/main/remote-agent/__tests__/{hostLifecycle,guestHost,hostedProviderRouting,providerAccess,linkActivity}.test.ts \
  src/main/provider-group/__tests__/fastPolicyRuntime.test.ts
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
```
