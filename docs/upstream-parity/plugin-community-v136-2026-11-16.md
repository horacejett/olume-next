# 社区插件审核、装入与撤回

2026-11-16 固定 makecindy/cindy v0.1.136 `7227e8311a2d782f399323b21483c072fb1353b8`，Apache-2.0。正式 release 的版本注入为 0.1.136，上游桌面 Git tree 内版本占位为 0.0.0。对照 OLUME 桌面 0.0.41 `acb690b3bf6f835323e967a6ef9f2169be978e43` 与云 0.1.37 源基线 `c994127787d9c945cf2d4c1893ccacba82d3b1bc`。本轮读取公开消费者及其协议，没有使用私有市场实现。[上游发布](https://github.com/makecindy/cindy/releases/tag/v0.1.136)

| 行为 | 上游代码 | OLUME 与验收 | 状态 |
|---|---|---|---|
| 提审、审核与上架分开 | `apps/desktop/src/main/plugin-contributions/{host,api}.ts`、`packages/plugin-protocol/src/delivery.ts` | 既有 v121 确定版 Host 走 HTTP PUT 和提交。云 `services/plugin-market/{index,model,review-control,reviewActions}.ts` 的同 UID Unix socket 审核后，仍须独立上架。受测普通 HTTP bearer 无审核动作。 | `adapted-port` |
| v136 目录、详情、下载 | `apps/desktop/src/main/plugin-market/api.ts` 的 `catalog`／旧目录回退及 `download` | v136 原 API 先请求新分页端点，返回 404 后走原 v2 列表。公开查看和下载安装包已通过。OLume 市场服务没有新增 v136 的按需分页、默认安装和推荐端点。 | 旧合同 `adapted-port`，原生 v136 分页服务 `not-started` |
| 原下载、原包验证及落盘 | `apps/desktop/src/main/plugin-market/download.ts`、`apps/desktop/src/main/cindy-brain/{GhostManager,ghostSnapshotWorkerProcess,pluginInstanceRegistryService}.ts` | 固定 v136 与固定 OLUME 源实际消费者都经 HTTP 获取原字节，核对摘要、大小与清单身份，然后用真实 GhostManager 按市场来源落盘，默认禁用并可列出。测试走上游已有快照 I/O 接缝，实际运行快照校验函数。 | `adapted-port`，Electron consent／IPC 与官方下载包 UI 仍待实际验收 |
| 撤回与重启 | 上游原 `PluginMarketApi.download`、原下载器 | 私有审核 socket 撤回后，原票据立即返回 404。保留最新目录重启后，目录无该插件、新票据请求 404、旧进程票据 403。原已安装文件由本地用户控制，撤回不追索已交付字节。 | `adapted-port` |
| OLUME 发行版与插件兼容级别 | 上游 `PluginMarketService` 使用 `app.getVersion()` 设置协议版本头 | 0.0.41 同样送出发行版本号。云 `services/plugin-market/index.ts` 的 `marketRelease` 及下载分支与包 `minCindyVersion` 比较。精确消费者证实最小 0.1.121 的已上架合成包会被过滤，下载返回 404。同一客户端源码显式给出已验兼容级别 0.1.121，目录、下载与装入全链恢复。 | `blocked`，0.0.41 的正式入口仍未改动 |

下一客户端版本应使用独立、可溯源的插件 Host 兼容级别，保持发行版本、现有市场 token 和权限校验各自语义。用市场 API 测试断言实际请求头，用本报告的精确来源、最低 0.1.121 包和版本过高拒绝行为回归，随后用新隔离 profile 复验桌面打开市场、确认并安装与撤回。不得把当前通过的 0.1.121 包合同推广为所有 0.1.136 插件功能。SkillHub 客户端和服务的发布／下载按独立合同运行，没有这里的 `x-cindy-version`／`minCindyVersion` 过滤器。

## 重放

安装本仓锁定依赖后，在本仓根目录执行。客户端 checkout 必须同时持有三个固定 Git 对象与既有锁定依赖。部分克隆须先填齐固定树中测试需要的 blob。

```sh
OLUME_CLIENT_SOURCE=/绝对路径/OLume-next pnpm exec vitest run services/plugin-market/consumer-interop.test.ts --maxWorkers=1
pnpm typecheck
```

回归只使用回环 HTTP、合成身份、临时文件及本机私有 Unix socket。没有真实账户、供应商调用、公开发帖、插件进程执行或生产市场修改。桌面包的 Electron 框架、原生 consent、回执 ledger、线上 128MiB 上限和正式审核委派仍以独立验收为准。

本次 Node v24.18.0、pnpm 10.33.2 下，固定消费者 4 项、服务 31 项、审核 socket 3 项共 38 项通过，完整云 typecheck 通过。首轮固定上游消费者构建因部分克隆缺少 blob 超时。固定 Git 对象补齐后以 Git blob 禁止懒取的模式复测成功。
