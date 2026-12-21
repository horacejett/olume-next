# 独立模型服务 0.1.54 的 V5 目录

2026-12-21 核对国内和国际两区。登录后通过 `GET /api/model-access/models?schemaVersion=5` 获得本次有权使用的模型。每次刷新从对应 New API 的 `/v1/models` 读取授权。原投影对所有聊天模型截取 32,768 上下文和 4,096 输出。长对话经过工具调用后，Pi 为下一次回复留出的空间可能只剩 16 个 token。

## 规格与验证范围

表内均为 token。上下文和单次生成各有约束，不能将两列相加推算输入上限。带推理的模型还会消耗推理预算。共核对 20 个不同的 ID，另有 `gpt-image-2`、`gemini-3.1-flash-image` 继续走图片协议，`text-embedding-v4` 仅用于向量。表内的模型仍须由网关授权。

| 模型 | 上下文 | 最大输出 | 依据和限制 |
| --- | ---: | ---: | --- |
| deepseek-v4-flash、deepseek-v4-flash-vision-exp、deepseek-v4-pro | 1,048,576 | 393,216 | [DeepSeek 规格](https://api-docs.deepseek.com/quick_start/pricing/)及[生成参数](https://api-docs.deepseek.com/api/create-chat-completion/)，视觉实验别名按 Flash 配置 |
| qwen3.7-plus、qwen3.8-max | 1,000,000 | 131,072 | [百炼 Plus](https://help.aliyun.com/zh/model-studio/qwen3-7-plus)、[Max](https://help.aliyun.com/zh/model-studio/qwen3-8-max) |
| qwen3-vl-plus | 262,144 | 32,768 | [百炼 VL Plus](https://help.aliyun.com/zh/model-studio/qwen3-vl-plus)，补齐缺失的聊天条目 |
| glm-5.2 | 1,048,576 | 131,072 | [百炼 GLM](https://help.aliyun.com/zh/model-studio/glm-5-2) |
| kimi-k2.6 | 262,144 | 16,384 | 多线路共用 [百炼 Kimi](https://help.aliyun.com/zh/model-studio/kimi-k2-6) 的较低输出上限 |
| gpt-5.6-sol、gpt-5.6-terra、gpt-5.6-luna | 1,050,000 | 128,000 | [Sol](https://developers.openai.com/api/docs/models/gpt-5.6-sol)、[Terra](https://developers.openai.com/api/docs/models/gpt-5.6-terra)、[Luna](https://developers.openai.com/api/docs/models/gpt-5.6-luna) |
| gpt-5.5 | 1,050,000 | 128,000 | [原厂规格](https://developers.openai.com/api/docs/models/gpt-5.5)，上游部署缺失，未能实测 |
| claude-opus-4-8、claude-sonnet-5、claude-fable-5 | 1,000,000 | 128,000 | [Anthropic 模型表](https://platform.claude.com/docs/en/models/overview)，长输出需遵循流式请求规则 |
| gemini-3.6-flash、gemini-3.7-flash | 1,048,576 | 65,536 | [Google 3.6](https://ai.google.dev/gemini-api/docs/models/gemini-3.6-flash)、[3.7](https://ai.google.dev/gemini-api/docs/models/gemini-3.7-flash) |

上游实测用短提示和表中最大输出参数，16 个 ID 至少一条路径返回 200。仅证明该路径接受参数，未逐个跑满上下文和输出。另对 `gpt-5.6-sol` 做长请求，单次输入 34,068、输出 4,391，正常结束。`gpt-5.5` 经 Azure 线路在 4,096 和 128,000 两种配置下均返回 404，提示部署不存在。`nexcor-auto` 备用线路对本次测试的六个 ID 均返回 503，提示找不到模型。保留路由与成员权限，目录调整无法恢复缺失的部署。

## 数据流与回归

- `apps/account-service/src/new-api.ts` 校验上游可选整数。`gateway-model-catalog.ts` 保留已有人工覆盖优先顺序，实时目录逐字段采用 `context_window` 或 `context_length` 和 `max_output_tokens`。同 ID 重复出现时分别取已声明的最小限额。缺失时使用已核对的线路差异和内置元数据。输出不超过窗口。合法 ID 和可用协议的检查保持。匿名公共 ModelRegistry 的 revision 和内容未改。
- `services/model-gateway.test.ts` 从 HTTP 入口逐项校验 17 个 ID。`apps/account-service/src/__tests__/new-api.test.ts` 覆盖字段缺失、非法值、重复顺序、撤权、人工覆盖和图片分类。旧代码复现限额错误。Node 22.22.3、pnpm 10.33.2 下 `pnpm run typecheck` 通过，以下 25 文件 330 项通过。

```sh
pnpm exec vitest run --maxWorkers=2 apps/account-service/src/__tests__ services/model-gateway.test.ts services/model-catalog/service.test.ts services/model-auth-bridge.test.ts packages/model-providers/src/__tests__/modelDiscoveryChannels.test.ts
```

- 核对 [Cindy v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 的 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`、Apache-2.0 和 NOTICE。复用现有 model-providers V5 解析、内置注册表和 HTTP 测试。各线路的授权投影属于 OLUME 服务。无第三方源码变更。
- 桌面 0.0.63 对照 `d38953e5835ce4f8b96d9786122093bed210be28` 的 `modelsSyncRefresh.ts`、`active-catalog.ts`、`catalog-to-descriptors.ts`。GPT 默认窗口仍有 272,000 的客户端策略。macOS 隔离运行 Pi 1.0.2，合成四轮工具调用后用新预算继续请求时带 128,000 输出上限，正常完成。未修改客户端，未操作真实会话。

## 生产发布和复核

北京时间 15:09:21 至 15:09:24 按[独立模型更新流程](cloud-component-versions-2026-12-07.md)切换。使用干净提交 `305d39f8192a5a8dcd15d2af0d01c1bbe6d3313c` 的 205 文件发布物，经 `prepare-model-worker-install.py` 校验并仅提取独立模型入口、服务包、许可证和源清单共 30 个文件。服务包 SHA-256 为 `34be044cf14c5b6540a7917dc9a9686e5d8b72f9085238c2246f56f8f84e2e8c`。

- **线上**　连续十次采样无已建立模型连接。仅切换 `/opt/olume-model/current` 并重启 `olume-model.service`，约 0.76 秒后健康检查通过。核对运行目录、文件摘要及后续四轮健康与匿名鉴权。未观察到自动重启，账户和 BOT 进程 ID 保持不变，未改 Nginx、渠道或额度。站外健康返回 200，匿名访问 V5 返回 401。完整协商的 V5 和 V6 公共目录分别与部署前的 SHA-256 一致。
- **隔离验证**　生产机上用相同的合成授权和模型列表，在独立回环进程对照旧发布物和当前发布物。国内和国际均由 16 个聊天模型变为 17 个，另有 2 个图片模型。Sol 从 32,768 / 4,096 变为 1,050,000 / 128,000。用返回的限额请求模拟的 Responses 上游，确认 128,000 被完整转发并收到流式完成事件。桌面 0.0.63 源码读取发布包的 V5 响应后，17 个条目的最大窗口和输出均匹配。未使用真实登录账户做生产端到端调用，未实测 Windows、Linux 桌面和原用户会话。既有请求超时和各线路可用性仍会影响超长生成。
- **回退**　保留 `/opt/olume-model/releases/0.1.46-c15965f7`。如需回退，按相同流程获取运维锁、核对当前版本、等待模型连接清零，再原子恢复旧指针并仅重启模型服务，复查健康、授权边界和目录。回退会恢复旧限额。
