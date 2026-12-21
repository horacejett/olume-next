# 下一代 OLUME 插件宿主与 SDK 合同核验

2026-12-20，macOS arm64。专项分支 `codex/v192-plugin-host-contract` 从冻结桌面 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b` 建立。仅涉及宿主、SDK、事件订阅适配和测试。三款插件业务源码留在 `codex/official-plugins-v192` 的 `e994733c0f2c28e575244aa42c94350f705fefff`。本次没有改桌面版本、打包树、市场、云、旧版或用户配置。

## 源码范围

上游为 [makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)，Apache-2.0，Copyright 2026 XD Inc.，沿用原 LICENSE 与 NOTICE。复核 GitHub 正式发布与 Git tag，正式包发布时间为 2026-12-18 03:24 UTC，tag 指向上面的提交。核验时最近的预发布为 v0.1.197-beta，远程 main 在 git ls-remote 观测为 `9c4be6ab4a`，REST 观测为 `cb432f635e`。二者均未用作移植输入。

下表的 desktop 路径相对 `apps/desktop/src`，brain 表示 `main/cindy-brain`。仅列本批实际入口与核验范围。

| 场景 | 上游文件和采用状态 | OLUME 入口和证据 |
| --- | --- | --- |
| 普通确认、窗口销毁与撤回 | adapted-port，brain 的 `ghostConfirmDialogBridge.ts`、`index.ts`，`main/webContentsEventHubCore.ts`、`main/windowConfirmationBridge.ts` | `confirmSlot` 经受信窗口投递到 `preload/preload.ts` 和 `renderer/cindy-brain/GhostConfirmDialogHost.tsx`，关闭、导航、超时或主动撤销会清理确认。兼容 Electron 两种导航入参。测试 `ghostConfirmDialogBridge`、`webContentsEventHubCore`、`GhostConfirmDialogHost`、`ghostInstallConsentWindowBridge`。安装确认继续使用原请求窗口和旧布尔结果 |
| 普通与 Forge 回执 | adapted-port，brain 的 `pluginWindowRepliesCore.ts`、`pluginInteractionCommandsCore.ts`、`index.ts`。移植交互守卫和原测试，普通确认增加同等文档检查 | 两个 resolve IPC 先验受信顶层，再按主文档、通道、请求号、时效、账号代次和安装目标校验。普通确认额外核验窗口 ID 和启用状态，Forge 只投给登记的主窗口。测试 `pluginInteractionCommandsCore`、`pluginWindowRepliesCore`、`forgeOidcInstallEntry`、`forgeOidcInstallConfirmBridge`。过期回执无效，未收有效回执的 Forge 请求沿用原超时 |
| 订阅读取与变化通知 | adapted-port，`packages/maker-scheduler/src/plugin-events.ts` 的订阅去重及原测试，desktop 的 `main/scheduler-host/webhook/pluginEvents.ts`、brain 的 `routineSlot.ts`、`index.ts` 和 `shared/ghost.ts` | 复用现有 `ghostPreload.ts` 的 `cindy.routines.request({action:'subscriptions'})` 和 `onHostMessage`。由 `main/routines/service.ts` 和 `pluginEvents.ts` 从已保存的启用规则生成订阅，按引擎与插件物理实例隔离。变化才发 `routine-subscriptions`。仅包含事件类型和过滤条件，保留上游每插件 200 份去重订阅的边界。测试 `routineSlot`、`routines/__tests__/service`、`plugin-events` 覆盖停启、重启、落盘失败、同名插件隔离和重试 |
| 现有自动化存储和执行 | intentional-divergence，上游用独立 webhook 调度与事件投递链，冻结桌面使用 RoutineEngine | 保留旧任务与收据，状态与订阅读取共用引擎已有来源额度，发布保留独立额度。未迁移调度数据库、引入第二个队列或更换执行器。撤回本批会恢复旧的未知操作响应，已有发布与状态接口继续可用 |
| 插件清单和 IM 名称 | adapted-port，`packages/plugin-protocol/src/manifest.ts` 与 desktop 的 `shared/ghost.ts` | 两层共用 `parsePluginImEntrance`。新包宣告入口须同时具备 tasks 和 targets，名称去空白，拒绝多余字段、控制字符、超长值。已安装快照不会因旧非法扩展拒载，也不会据此新增授权。保留市场清单上界核验和权限投影。测试 `ghost.imEntrance`、`ghost.routineEvents`、`GhostManager` |
| 插件简介、召回场景与打包 | adapted-port，`packages/cindy-tools/src/{types.ts,ghost/mcpServer.ts}`、brain 的 `forge.ts` 和相应原测试 | MCP 的 `ghost_forge_scaffold` 经 `main/mcp-integrations/ghost.ts` 把 description 和 whenToUse 分开传到四种模板。新建目录前验证 300 字边界。只在作者打包时采用上游固定时间戳，保留 OLUME 文件扩展名、安装和导出合同。测试 `ghostMcp` 与 `forge` |
| 任务视图类型、IM 绑定事件常量、用量读取器 | direct-port，`packages/plugin-protocol/src/{taskSession.ts,pluginHarnessUsageReader.ts}` 和读取器 5 个原测试。SDK 由同包 index 导出 | 用量读取按所有者与设备作用域合并请求、保留上一次成功值并在失效后忽略迟到结果。仅 SDK。桌面已有本地账户、失败回退和按活动刷新逻辑，未再串联两层缓存 |

## 可复核结果

使用 Node 22.22.3、仓库锁文件和 Vitest 3.2.7。用户目录、缓存和临时目录指向工作树下的隔离目录。原始测试曾在安装测试中引用未注入的 confirmedHarnesses，品牌断言仍要求 Cindy。冻结提交的 6 个测试文件复跑，7 个原有失败可复现。另一个失败来自本批改动导致测试匹配旧注释失效。现在使用真实授权函数、检查 OLUME 翻译结果并按函数边界核验 Forge 的主窗口投递。

- 上游源码单独提取到临时目录，未混入 OLUME 实现。按模块导出映射上游原 scheduler 的 routines、routine-event-admission，在原入口运行 manifest、pluginHarnessUsageReader、plugin-events、routineSlot、webContentsEventHubCore、pluginWindowRepliesCore 和 ghostConfirmDialogBridge，共 258 项通过。另在 ghostMcp 与 forge 用 `-t 'ghost_forge_scaffold|keeps the bytes|未填文案|打包保留分别'` 运行 4 项原测。未执行上游全仓。
- 以下测试从指定目录运行。桌面 237 个文件 4607 项通过。plugin-protocol 198 项、cindy-tools 96 项、maker-scheduler 290 项通过。桌面和三个包的 TypeScript 检查全部通过，git diff --cached --check 通过。

```sh
# 分别在 packages/plugin-protocol、packages/cindy-tools 和 packages/maker-scheduler 执行
node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node ../../node_modules/vitest/vitest.mjs run --minWorkers=1 --maxWorkers=3

# apps/desktop
node --max-old-space-size=12288 ../../node_modules/typescript/bin/tsc --noEmit --allowImportingTsExtensions -p tsconfig.json
node ../../node_modules/vitest/vitest.mjs run --maxWorkers=3 --minWorkers=1 \
  src/main/cindy-brain/ src/main/routines/ src/main/__tests__/webContentsEventHubCore \
  src/main/mcp-integrations/__tests__/ghost src/shared/__tests__/ghost \
  src/renderer/cindy-brain/__tests__/GhostConfirmDialogHost \
  src/renderer/cindy-brain/__tests__/GhostInstallConsentHost \
  src/renderer/cindy-brain/__tests__/ForgeOidcInstallConfirmHost
```

- macOS arm64 曾启动独立 Electron 42.11.12 测试进程，临时 profile、两个隐藏 BrowserWindow、本地合成页面。用 `ghostProductionCallbacksFixture` 提取 index 的实际窗口选择、投递和回复函数，使用真正的可信窗口分类、主文档、IPC 和确认桥。用测试桩提供账号、安装代次与本地窗口，未启动真实 OLUME 桌面。错窗、错通道、重复回复被拒，指定副窗口确认及主窗口 Forge 回执成功。安装替换、账号与代次切换、同页锚点、跨文档导航、旧回执和窗口关闭通过。最终补的同步关闭分支由单测覆盖。
- 基于冻结提交源码副本的 `GhostManager.install`、快照 worker 和本批 `GhostManager.list`，在独立临时目录逐包安装后重读。下表 9 个本地包的实例、启用状态、版本、授权收据标识、权限投影及权限条目一致。没有访问用户安装目录。
- 用独立业务提交的 `plugins/.checks/official-upgrade.ts` 复跑两条来源路径。命令为 `node --import tsx <业务树>/plugins/.checks/official-upgrade.ts <本批宿主根目录> <原包> <候选包> patch`，早期版使用 `legacy`。检查失败回滚、重试、重启、全新安装、中文标题和新增权限。6 条输出与此前基线逐行一致。数字是随插件内容变化需要新确认的条目数。

| 插件 | 早期版 | 上一发行版 | 独立候选 | 早期升级新增 | 补丁升级新增 |
| --- | --- | --- | --- | --- | --- |
| 会议 | 0.1.1 | 0.2.0 | 0.2.1 | 7 | 0 |
| 知识库 | 0.1.0 | 0.2.18 | 0.2.19 | 6 | 0 |
| 连接器 | 0.1.2 | 0.3.1 | 0.3.2 | 4 | 0 |

## 集成边界

建议整批合入宿主。事件接口依赖同批 maker-scheduler 的插件订阅导出和来源额度，勿单拣桌面文件。无需携带三款插件业务包或新增运行时依赖。既有插件无需重装。回退宿主代码无需还原数据格式。若同时升级业务包，仍应遵守各包的数据回退要求。

- blocked。独立 Host、Wave4 远程 IPC 注册、远程事件流与长时审批依赖冻结版没有的运行时。未把远程超时套在普通本机确认上。
- not-started。本批没有启用插件表单、模型选择器、MCP Apps 页面和完整 IM 平台绑定流程。表单及选择器回执内核可测，桌面入口尚需权限、提供方、视图及生命周期配套。IM 名称校验与事件常量本身不会启动机器人或授予任务权限。
- 未实测 Windows、Linux、移动端、正式桌面应用、商业供应商、签名分发或线上发布。改动未新增平台二进制、启动命令、原生图标或系统路径。Windows 和 Linux 仅静态检查共享 TypeScript 与既有资源路径。本记录不更新产品全局追平基线。
