# GPT-6.3 Astra 在 Codex 订阅与 OLUME 官方通道的可见性

[2026-12-27 独立公共目录、回退与联测](public-catalog.md) 补充了新客户端的目录协商。下文保留 12 月 26 日的授权和旧版兼容记录。

2026-12-26，macOS arm64。**云端候选缺失的目录增量已补齐。客户端与模型服务的隔离合同通过，实际账号与真实推理尚未验证。** 本批未修改或发布客户端，未接触生产管理端、个人凭据、账单或真实模型。

## 刷新为什么仍可能看不到

| 用户所选来源 | 决定成员资格的数据 | 在客户端走的路径 |
| --- | --- | --- |
| OpenAI / Codex 订阅 | 该连接的原生 `models_cache.json` 或完整 `model/list`。缓存需 `visibility=list` 且 `supported_in_api=true`。实时清单过滤 `hidden` | `openai` 的 Codex 原生路由，保留 `gpt-6.3-astra` 和账号 OAuth。公共 Registry 补充资料，不添加订阅成员 |
| OLUME 官方通道 | 绑定网关按账号返回的 `/v1/models`，还需匹配元数据及兼容协议 | 由 `GET /api/model-access/models?schemaVersion=5` 下发，内部来源 `xd`。合成的 `openai` 线路发布到 Pi。两版均按原生协议走 Responses，不扩大 Codex 资格 |

两版桌面清单都写 `0.0.65`，仅靠应用版本号区分不了运行时。国内版的 `config/endpoint.json` 将公共目录及账户模型服务指向 `https://c.olume.cn`。手动刷新 OpenAI 时，`provider-model-auto-refresh.ts` 协调公共目录与供应商刷新，`createDesktopProviderService.ts` 解析区域和目录源。公共资料刷新成功不能证明个人订阅返回了该型号。

- [旧交付记录](https://github.com/horacejett/olume-next/blob/890da81ba0b7bc684aae5bc0d57ff6d6880e6aef/docs/upstream-parity/2026-12-20-v192/README.md)固定 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b`，国内版 `olume-next-0.0.65-arm64.dmg` 装订后 SHA-256 为 `7890d4358973283753a5ede54dc2e7d0c831536b8fa3a072bbf691748f7d2c91`，当次交付未切换自动更新。`scripts/ensure-agent-binaries.mjs` 读取 `tools/codex-package/latest.json`。旧版来源为 [Codex 0.159.2 目录包](https://github.com/openai/codex/releases/tag/rust-v0.159.2)，Apple 芯片归档摘要 `38aaf6dce63099fd10988948d03bbc6c0474253aef6961fcbe60f8d154b39101`。
- [桌面刷新候选](https://github.com/horacejett/olume-next/blob/38137551369cc49fe04d36310b57d34444844b10/docs/upstream-parity/2026-12-26-v206/model-refresh.md)固定 `38137551369cc49fe04d36310b57d34444844b10`，父提交 `890da81ba0b7bc684aae5bc0d57ff6d6880e6aef`。采用 [Codex 0.180.0 目录包](https://github.com/openai/codex/releases/tag/rust-v0.180.0)，归档摘要 `5f97f7d00c22de7823bfd2da5561a0f76c444749b7b0917fd6ffaa33831934b1`。随包路径以 `codex-package` 为准。独立桌面专项已实测离线 CLI 旧版 8 项、新版 12 项，另测独立订阅自动刷新、面板选择及模拟 `turn/start`。本轮不重复启动 CLI 或桌面应用。
- [脱敏样本](rosters.json)只提取 OpenAI Codex 两版公开 `codex-rs/models-manager/models.json` 中可列出的 GPT-6 系列 ID。[旧版](https://github.com/openai/codex/blob/rust-v0.159.2/codex-rs/models-manager/models.json)与[新版](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/models-manager/models.json)的 Git blob 随样本保存。两版均为 Apache-2.0，参见 [OpenAI 上游许可](https://github.com/openai/codex/blob/rust-v0.180.0/LICENSE)。[原生目录变更](https://github.com/openai/codex/commit/219674a394f68f29af6b2a10225c5bd176c9b74c)加入 6.3。离线样本只用于控制输入，在线账号可能按版本、地区和资格返回不同清单。若强制提供相同的有效 `model/list`，两版均可选中 Astra。新客户端也会隐藏清单缺失或隐藏的型号。

## 云端去重与修改范围

[正式 Cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 固定 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，含 [#18147](https://github.com/makecindy/cindy/commit/9a05aa732633b9958be6fc54823c47e9c8f85a0a)。保留 2026 XD Inc. 的 Apache-2.0 许可、NOTICE 和原始数据摘要。未混入其他提供商、价格更新或新协议。

云基线 `codex/olume-cloud` 的 `d900407761a9c9db81c808b12d5005503c9f44e4` 尚无 12 月 22 日的独立目录补丁。[当次交付与维护者决定](https://github.com/horacejett/olume-next/blob/197bf7192aa76c68e8b3a23c49861fe124410d6f/docs/public-catalog-codex-2026-12-22.md)确认公开目录由账户进程提供，独立模型进程另行交付。没有重复移植部署工具或重做当次上线验证。

| 映射 | 复用及验收 | 状态 |
| --- | --- | --- |
| `packages/model-providers/catalog/model-registry.json` → `services/model-catalog/{catalog,index}.ts` | 从 `codex/cloud-catalog-2026-12-22` 取回 `ac5ab85a72` 和 `75d9fe634da11c5ba50120cfc4d7b6aa4af73e07` 的最终数据、`modelRegistryConsistency.test.ts`、`consumer.test.ts`、`service.test.ts`、`integration/server-smoke.mjs` 和 [provenance.json](../../../services/model-catalog/provenance.json)，六个文件与该版本逐字节相同 | direct-port |
| 原版 `361bc776851d5161ad4375acc25f95ec9ebd32a3` 的四对模型及基础元数据 | GPT-6.3 Astra、6.2 Astra、6.2 Sol、6.1 Terra。沿用 OLUME 的 medium 默认推理档位，冻结 V4，保留 V5 投影、67 个接口 profile 与原缓存规则。候选正本时间 `2026-12-22T07:39:22.000Z` | intentional-divergence |
| `services/model-gateway.ts` → `apps/account-service/src/new-api.ts` → `gateway-model-catalog.ts` | 沿用真实授权交集和限制。旧模型服务遇到有权但缺少本地名称和参数的 Astra 时丢弃该行。复用已验证目录使 `resolveTextMetadata` 找到条目，网关显式限额仍优先。`services/model-gateway.test.ts` 覆盖四个型号、未授权、错误协议、窄窗口及撤回 | adapted-port |
| 桌面 `packages/model-providers/src/source.ts`、`maker-host/{active-catalog,codex-model-discovery,provider-route,catalog-to-descriptors}.ts`、`model-access/modelsSyncRefresh.ts`、`packages/maker-core/src/agents/codex/app-server/list-models.ts` | [消费端适配](desktop.mjs)从对应桌面 Git 提交临时导出。复用 V5 严格解析、分页、账号能力、来源资格、描述符和真实选路。只用替身隔离 Electron、登录状态和上游网络 | adapted-port |
| 真实账号 `model/list`、用户获权及付费推理 | 本轮禁止访问。没有以匿名目录、历史现场记录或合成响应代替用户授权 | blocked |

修复只改变可用的模型元数据和对应测试。`@cindy/model-providers` 从 0.0.1 递增到 0.0.2。按独立云分支约定，根版本由总控整合，当前仍为 0.1.55 候选。未变更账户服务代码、模型网关逻辑、依赖、网关配置、凭据、计费或账户存储。后续若仍沿用旧模型进程，独立目录更新不会自动修复其授权投影。

## 八组本机联验

[验证脚本](verify.mjs)复用 `services/model-catalog/consumer.test.ts` 与 `services/model-gateway.test.ts` 的本机装配方式。每版桌面都用同一个合成身份，模拟 New API 同时授权 `gpt-5.6-sol` 和 `gpt-6.3-astra`，协议声明为 `openai`，没有手工覆盖。表中旧、新订阅列分别使用对应版本的公开清单样本。官方列表示两版客户端使用同一 V5 授权时的共同结果。

| 公共目录与独立模型服务 | 旧订阅样本 | 新订阅样本 | 官方 Pi 选择和回环结果 |
| --- | --- | --- | --- |
| 0.1.46，`c15965f7779850361578b75bda9d4f40fca56092` | 无 Astra | 有 Astra | 缺 Astra，Sol 可调，窗口 32,768，输出 4,096 |
| 0.1.55，`d900407761` 原候选 | 无 Astra | 有 Astra | 缺 Astra，Sol 可调，窗口 1,050,000，输出 128,000 |
| 12 月 22 日已公开目录 + [0.1.54 独立模型](../../model-limits-2026-12-21.md) `305d39f8192a5a8dcd15d2af0d01c1bbe6d3313c` | 无 Astra | 有 Astra | 缺 Astra，Sol 可调。按交付源码复现，未读取线上账户接口 |
| 0.1.55 基线加本次修复，两个入口均读取同一新正本 | 无 Astra | 有 Astra | Astra 可选，窗口 1,050,000，输出 128,000，合成 Responses 成功 |

- 每组另测相同订阅输入。隐藏返回不可选，第二页可见后能选，再遇重复游标保留上次完整结果，收到空清单后移除。新旧云切换后 LKG 保留较新 revision。关闭官方能力时不展示官方模型。两路同名时撤回官方授权保留订阅，再清空订阅会单独移除该来源。
- V5 返回 `agents=["pi"]` 和执行提示 `openai-completions`。桌面 `nativeApiForRoute` 优先取原生 API，实测 `providerRoutingForModel` 为 `openai-responses`。经 `buildRouteDecision` 核对官方网关凭据策略后，向本机 `/gateway/v1/responses` 提交，合成上游核对 `/v1/responses` 及原始型号。撤权后迟到请求收到 `403 GATEWAY_ACCESS_DENIED`，没有静默重选。模型授权以 New API 为准。未证明任意真实线路可执行 Responses，未把普通 `openai` 声明扩成其他授权。
- [匿名公共目录](https://c.olume.cn/api/model-catalog/catalog?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1)于 2026-12-26 获取，仅改变 `registrySchemaVersion` 核对 V4、V5、V6。三份响应体 SHA-256 固定在脚本 `publicHashes`。本地 V4 为 88 项，V5 和 V6 均为 143 项，V6 含 160 个基础条目，三份均与公开回包逐字节相同。脚本复跑不访问公网。

## 复跑与未测项

云仓根目录使用 Node 22.22.3、pnpm 10.33.2 和已有依赖。`OLUME_CLIENT_SOURCE` 指向包含上述两个桌面提交和已安装 semver 的本地仓库。需保留上述云仓历史对象。仅在本仓 `.codex-audit` 下导出源码，禁止 Git 自动补取，结束后移除。以下命令在 zsh 或 bash 中执行。

```sh
node --import ./apps/account-service/node_modules/tsx/dist/loader.mjs docs/upstream-parity/cloud-v206-model/verify.mjs "$OLUME_CLIENT_SOURCE"
pnpm exec vitest run --maxWorkers=2 services/model-gateway.test.ts services/model-auth-bridge.test.ts apps/account-service/src/__tests__/new-api.test.ts services/model-catalog/{service,consumer}.test.ts
pnpm exec vitest run --config services/model-catalog/upstream-tests.config.ts packages/model-providers/src/__tests__/{modelRegistryConsistency,modelRegistry,source-registry,modelNativeApi,modelAccessValidator,catalog}.test.ts
pnpm typecheck
```

8/8 组、5 文件 70/70、6 文件 253/253，云仓类型检查通过。按 `apps/account-service/scripts/build-release.mjs` 的 Node 22 ESM 参数只编译临时 `services/server.ts`，再执行 `node services/model-catalog/integration/server-smoke.mjs <临时入口绝对路径>`。独立进程冷重启、ETag 304、V5/V6、媒体和本地运行时协商、匿名账户访问拒绝均通过。未制作发布包。

未实测 Windows/Linux、真实安装更新、真实多账号切换、实际付费请求及线上账户授权。无本地存储迁移。若需撤回候选，恢复本分支之前的代码和包版本即可，旧模型进程会继续遗漏新型号。保持线上已发布的公共快照不变，不可用同一 revision 替换不同正文。
