# 正式分支整合与交付核验

2026-12-21 北京时间 14 时复核 GitHub 最新正式发布及标签仍为 [v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192)，指向 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`。沿用 Apache-2.0、LICENSE 与 NOTICE。v0.1.198-beta 属于预发布。完整差异范围见[分组表](README.md)。

## 主线第一批

之前分支 `9870950f44` 仅更新交付记录，未包含已联验的 20 个提交。合并 `4f5f12e52e` 得到 `d22ed52709`，与专项联验树仅四份文档不同。再合并 [插件宿主](../v192-plugin-host-contract.md) `c189156899`，保留普通确认、安装确认和 Forge 各自的回执边界。三款业务插件独立发版。

- Node 22.22.3，pnpm 10.33.2。离线冻结依赖安装。desktop 类型检查，以及 plugin-protocol、cindy-tools、maker-scheduler 编译通过。三个包分别通过 198、96、294 项测试。
- [整合用例](integration-tests.txt)加插件宿主、窗口、例程和 SDK 入口，526 个文件 12,690 项通过。例行跳过 8 项，其中 7 项双设备用例指定云源码 `29033b6fd9` 后在 JSON 与 SQLite 各通过 7 项。Windows taskkill 在 macOS 未测。收件箱本地 HTTP 回环 4 项通过，直连运行文件与品牌术语检查通过。
- 回环使用合成身份。没有改动线上开关、生产账户、旧客户端或在用 IM。签名包 0.0.65 仍是 `756e9dc19a`，不含这批源码。
