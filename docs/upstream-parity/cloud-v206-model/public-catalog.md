# 2026-12-27 公共模型目录按客户端能力发布

本次为独立云源码候选，尚未部署。桌面和云端通过本机 HTTP 验证。线上实际账号、付费推理和第三方预设连接未测试。

## 来源与边界

沿用 [v0.1.206 正式源码](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87/packages/model-providers)，保留根目录 LICENSE、NOTICE 和 XD Inc. 版权声明。原始输入与该提交的 Git 文件按字节比对。生成器固定两份 SHA-256，并使用同一版桌面的 `parseCatalog` 展开预设、投影媒体、校验引用及重复解析结果。

| 来源文件 | SHA-256 |
| --- | --- |
| `catalog/providers.json` | `671a7718d677c277a290129feb8d3614e0f335b619ddae9d9696fd61991f96a4` |
| `catalog/model-registry.json` | `a3a87b6c46703ffaecc0ce194310af04e39f9c1ef475638c8bfd9c5f2948c2a5` |

云侧旧包和冻结目录不升级。新增数据仅由 `services/model-catalog` 使用。原版修订早于 OLUME 已发布目录，现为独立且可重现的修订。对外身份使用 `olume`、`olume/auto-review`、`olume/web-search` 和 OLUME 中文名称，更新 DeepSeek 路由说明。内部 `xd` 路由标识保持兼容。未接入上游托管服务，未导入上游账户模型或改动 OLUME 网关。

- 保留旧目录全部模型 ID、供应商预设 ID 及官方线路 modelId 集合。新目录共 515 条模型描述、226 条基础模型、92 个接口配置、44 个用户可选预设和 74 条 Agent 推荐规则。
- 采用上游标准预设与默认值，包括 Sub2API 模型列表地址更新、Agnes 在 Pi 的接口变更和 51 项基础模型默认推理强度从 medium 调至 high。上述变更只适用于新契约。没有改写已有本地配置。
- 静态元数据不授予任何模型权限。`/api/model-access/models?schemaVersion=5` 及账户凭据仍需通过原有身份和网关授权，实际成员取决于本人所用来源。无需配置任何新凭据。

## 协商与回退

`GET` 和 `HEAD /api/model-catalog/catalog` 沿用原 ETag 和条件请求处理。下列六个参数都必须恰好出现一次并等于指定值。

```text
?registrySchemaVersion=6&registryMedia=1&registryLocalRuntimes=1&registryRecommendedAgents=1&registryModelIdentity=1&registryClaude56=1
```

V4、V5、旧 V6 及不完整能力声明仍命中旧规则，五种旧响应均以原始正文 SHA-256 校验。重复或不支持的 schema 仍返回 400。新快照缺失或摘要不符时，完整新请求返回 503 且禁止缓存。账户入口和旧目录可继续使用。构建时缺件或校验失败应停止发布。

宿主在初始化时读取 `OLUME_PUBLIC_CATALOG_V206`。切换时按该服务既有受控发布流程重启宿主，保留原有数据和账户配置。

| 设置 | 完整新请求得到的响应 | 缓存影响 |
| --- | --- | --- |
| 缺省或 `1` | 515 项，`2026-12-27T12:28:00.000Z`，548718 字节 | 取代旧目录 |
| `0` | 原 V6 正文和修订号 | 停止新下发。已缓存新版的桌面可能继续使用新版 |
| `rollback` | 原 V6 正文仅提升修订号至 `2026-12-27T12:28:01.000Z` | 新客户端下次在线刷新可替换已缓存的 515 项 |

**使用过 rollback 后，再次发布必须先生成晚于回退时间的新修订和对应的新 ETag。** 直接恢复 `1` 会被已回退桌面的时间检查拒绝。同步更新下一次回退修订并冻结两份摘要，重新执行下列验证。旧客户端在这三种状态下读取的内容完全相同。

## 本地复验

Node 22.22.3，pnpm 10.33.2。以下命令在云仓根目录执行。`UPSTREAM_ROOT` 为可信的 v0.1.206 源码根目录并已具备同版依赖，`OLUME_CLIENT_SOURCE` 为本次桌面候选。生成器去掉 `--check` 会重建云仓 `services/model-catalog/v206` 中的两个静态 JSON。

```sh
loader=./apps/account-service/node_modules/tsx/dist/loader.mjs
node --import "$loader" scripts/prepare-public-catalog-v206.mjs "$UPSTREAM_ROOT" --check
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 services/model-catalog/{service,consumer}.test.ts services/model-gateway.test.ts services/model-auth-bridge.test.ts apps/account-service/src/__tests__/new-api.test.ts
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --config services/model-catalog/upstream-tests.config.ts packages/model-providers/src/__tests__
env -u NODE_USE_ENV_PROXY pnpm test
node --import "$loader" docs/upstream-parity/cloud-v206-model/verify.mjs "$OLUME_CLIENT_SOURCE"
node --import "$loader" "$OLUME_CLIENT_SOURCE/scripts/model-catalog-loopback-smoke.mts" "$PWD"
OLUME_PUBLIC_CATALOG_V206=0 node --import "$loader" "$OLUME_CLIENT_SOURCE/scripts/model-catalog-loopback-smoke.mts" "$PWD" --legacy
out="$(mktemp -d)/bundle"
pnpm build:release "$out"
node services/model-catalog/integration/server-smoke.mjs "$out/apps/account-service/src/cloud-server.mjs"
```

- 新响应 SHA-256 为 `dec3dd02596777556764a1c0f5cb245aee9e225be05562d9be7666703f4e3ba0`。回退响应 SHA-256 为 `c6ea54050494357bc13922bbf35017645a888e74c6c12f5b617b81d8e095c35f`。
- 云仓类型检查、五文件 76 项、原包 59 文件 1616 项（含前次六文件 253 项）以及新旧桌面与模型服务八组回环通过。新桌面首次读取 200、重复 304、回退 200，断网从缓存恢复。两项 OLUME 名称、Claude 5.6 识别、74 条推荐逐项验证。旧端回退时仍返回 304。
- 云仓全量 1763 项通过、113 项跳过。首次执行时 Node 22 的实验性环境代理警告使一个备份 CLI 的空 stderr 断言失败，仅在测试进程取消 `NODE_USE_ENV_PROXY` 后重跑通过。未改动备份命令及其测试。
- 临时构建 218 文件，两份数据均内联至独立云服务。实际进程测试初次读取、冷重启、停发、回退及未授权账户请求拒绝。另在相同目录下的临时副本中分别模拟新资产加载异常和时间戳篡改，两次均能启动，健康与旧 V6 请求均为 200，账户模型接口为 401，仅新契约为 503。回退模式恢复成功。临时测试无需访问公网。
