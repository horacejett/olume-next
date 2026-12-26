# 本机插件的市场更新、卸载与设置

基于 OLUME `2fca21b328`，对照上游 v0.1.206（`ac1bb38cef`，Apache-2.0）。复用 `06d767752b`（#14384）和 `932a96f9af`（#16257）的本机分支、操作结构、权限判定和回归测试。独立工作树使用冻结依赖，MCP SDK 为 1.32.2。

## 从任务到执行

`createDesktopMcpProviders` 向 `getCindyGhostsMcpDeps` 提供本机设备标识、任务实例和本轮输入身份。沿用当前账户访问检查和宿主授权。Codex 通过 `list_tools` 的 market 分类发现能力，`call_tool` 转发原参数。其他客户端使用直接注册的工具名。审批按内层工具和参数判断。

| 工具 | 桌面行为 | 关键约束 |
| --- | --- | --- |
| `ghost_market_update` | 从目录选择已有安装的新版，调用现有 `PluginMarketService.install` | 核对插件、发布版本、已确认命名空间、旧安装授权和同源更新状态。沿用安装确认，落位前重新验权。 |
| `ghost_plugin_uninstall` | 解析安装实例，由宿主发起确认，调用 `uninstallGhostAndCleanup` | 同名返回候选，内置插件受保护。即使完全访问也需确认。锁内核对物理目录、实例、命名空间、版本和授权。 |
| `ghost_plugin_settings` | 列出、读取或修改 v3 清单 `agentSettings` 声明的设置 | 复用插件协议解析器。只使用允许模型访问的工具。读写经过原插件调用路径，启动后再验权。写入先比对 revision，成功需插件明确返回更新后的值和新 revision。 |

### 在途授权和卸载确认

- 写入前读到 revision 时授权失效，不再派发写入。写操作已发出时，插件返回及账户复核结束后都检查原调用授权。授权丢失时隐藏设置值与 revision，返回 `SETTING_UPDATE_UNCONFIRMED` 和 `may_have_committed: true`。设置可能已经生效，不应自动重试。
- 卸载确认标题使用本地化的“当前电脑”。任务授权参数保留选定设备的精确标识，避免混淆执行目标。已核对仓库内五种语言的标题占位符。
- 在 `f4d190b9d7` 上先复现五项失败，覆盖在途撤权、返回时撤权、账户复核失败、取消写入和标题中的设备标识。另测写前撤权，确认只执行一次读取。独立调用设置处理器，模拟写入后延迟成功、延迟抛错和正常返回，前两种在撤权后均不交付插件返回的内容。

## 范围与差异

- 本机任务可以省略设备，也可明确填写 `local` 或当前电脑的设备 ID。显式指定其他电脑返回 `REMOTE_UNSUPPORTED`，SSH 远程任务无法借用本机授权。
- 跨设备操作还依赖远程插件管理协议、目标电脑授权、操作去重和提交回执。上游的自动化主机选择、远端操作及运行时版本观察未随本批引入。市场更新结果保留已安装版本，`loaded_version: null` 表示未确认加载版本。
- 验收使用本地合成数据、真实 MCP SDK、模拟插件与市场。未连接生产市场、未改动用户插件，未进行 Electron 实机验收或发布。

## 复验

工具 104 项，桌面 1,055 项。测试覆盖两种 SDK 调用方式经桌面处理器完成更新、读设置和卸载，另覆盖关闭权限、任务变更、删除确认被拒绝、同名实例、版本替换、过期 revision、取消后清理调用登记和市场同源事务。市场安装和插件工具在测试边界使用替身。

```sh
export XDT_ISOLATED=1
pnpm --filter cindy-tools exec tsc --noEmit
pnpm --filter desktop typecheck
pnpm --filter cindy-tools exec vitest run --maxWorkers=2 src/__tests__/{ghostMcp,forgeAuthorManifest}.test.ts
pnpm --filter desktop exec vitest run --maxWorkers=2 \
  src/main/mcp-integrations/__tests__/{ghostWorkdirGate,mcpContextBudget,antigravityToolCatalog}.test.ts \
  src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts \
  src/main/plugin-market/__tests__/{agentTools,service,service-custom-sources}.test.ts \
  src/shared/__tests__/{ghost.forward-compat,ghostInstallConsent,ghost}.test.ts \
  src/main/cindy-brain/__tests__/{pipeDispatcher,ghostInstallConsent,ghostInstallConsentInteraction,ghostInstallLock,ghostInstallReceipt,ghostLocalInstallIdentity,marketGhostSessionBoundary}.test.ts
```
