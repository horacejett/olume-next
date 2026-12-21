# OLUME 插件宿主与消息进度核验

2026-12-21，部分完成。基于 OLUME `a2e9cea67fb842f426e0cee961cfa47b9310548b`，对照 [makecindy/cindy v0.1.198](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623) 与 [v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 的源码增量。上游 Apache-2.0，Copyright 2026 XD Inc.，沿用仓库 LICENSE 和 NOTICE。下文的 main、shared、renderer、preload 均相对 `apps/desktop/src`。

## 已接入的入口和行为

| 使用场景 | 上游实现与原测试 | OLUME 实现与核验 |
| --- | --- | --- |
| 作者给同一凭证配置多个请求头 | `packages/plugin-protocol/src/manifest.ts`、`__tests__/manifest.test.ts`、`scripts/authorManifest.mjs` 和 `author/v3.13.0` | adapted-port。同路径复用解析器、数组上限和测试，保留 OLUME 的 IM 扩展、URN 与 v3.1.0 本地声明输入。生成 JSON Schema 和 TS 声明，插件作者指南 `olume-plugin-creator/references/plugin-network.md` 同步。旧对象继续有效，数组只允许 1–4 项，拒绝同名头、越域和协议保留头。OIDC 与 gh-cli 只允许单个对象。 |
| 插件安装、更新及运行时注入 | `shared/ghost.ts` 与 `main/cindy-brain/{networkSlot,runtime/ghostSecretCheck,connectionAudienceResolver,index}.ts` 及 ghost、networkSlot、ghostSecretCheck 测试 | adapted-port。同路径共用协议解析。市场的 `main/plugin-market/install.ts` 和本地安装均调用 `ghostNetworkAuthorizationWithinCap`，每项的头、模板和允许域名取同一批准项核对。请求先移除所有插件自填的同名头，每跳按目标域名重新匹配。同一跳只解析一次凭证，设置页检查同样按域名注入。实测模拟 302、伪造变体、撤权、超时及旧授权不扩大。 |
| Agent 按用途查找插件 | `packages/plugin-protocol/src/delivery.ts`、`main/plugin-market/{api,service,agentCatalogItem,agentTools}.ts`、delivery、api、service、agentTools 测试 | adapted-port。经 `main/mcp-integrations/ghost.ts` 的 `searchMarket` 读取发现快照，复用本地 `agentTools.ts` 的 catalogItem。列表可选 `whenToUse`，详情缺字段时读 manifest，自定义源也按同一规则清理控制字符、去空格，忽略空值和超过 300 字符的提示。搜索和安装结果投影 `when_to_use`，不改原始 manifest、安装确认、账号切换检查和市场协议版本。 |
| 钉钉来源分类 | `packages/plugin-protocol/src/hostCapabilities.ts` | direct-port。同路径识别 `dingtalk-hook` 为 IM，补 `hostCapabilities.test.ts`。仅协议分类，不代表已接通外部机器人。 |
| 桌面消息页切换联系人和返回 | `renderer/features/peer-inbox/{PeerInboxFeatureLayout,PeerInboxPeople}.tsx` 及布局测试 | adapted-port。沿用 `usePeerInbox` 快照、`usePeerInboxSelection` 路由恢复与现有主题。共用页头可见时去掉重复拖拽区，隐藏时先放拖拽条，再放人员、设置、返回、添加和到达方式控件的 no-drag 区域。用本地 z-10、z-20 代替不存在的上游层级类。原测试及新增键盘 Enter、空格往返通过。 |

**保留差异**（intentional-divergence）。桌面网络继续按既有主机名白名单工作，未放宽为任意端口或 URL。保留仅官方 `cindy-github` 可声明 gh-cli 的校验，不借本次升级开放跨插件已存凭证复用。仅在宿主全部能力验证后才可提升 `hostCompatibility.ts` 的市场兼容版本。v3.12.0 规范和与 `packages/cindy-tools` 原测试成对的旧示例继续可用。作者需兼容老版本时用单对象，回退前先将数组清单改成兼容版本，避免老版本拒绝读取。不增加数据库迁移、后台进程或遥测，不改共享版本文件和锁文件。

## 进度、跟进与调度结果

- **已有任务及回信，adapted-port，回归通过。** [上轮入口与限制](../2026-12-20-v192/im-plugin-entrances.md)继续适用。`preload/ghostPreload.ts` → `main/cindy-brain/taskSlot.ts` → `main/maker-ipc/pluginTaskService.ts` 和 `pluginTaskStore.ts`。已授权插件显式传 `followUps`，通过 `localPluginTaskReturn.ts` 登记父子关系。接收端 `sessionHandoffIpc.ts` 验证设备、账号和回执，`remotePluginTaskReturn.ts` 只投递已有目标。重放或入队结果不明返回 `DELIVERY_UNKNOWN`，不自动重发。查询 `listRuns/getRun/readMessages` 可见关联进度及最终结果，不能借跟进运行取消原任务。实测覆盖重启恢复、提前回信、重绑或撤权、切号及拒绝重放。
- **跨机新建后跟进，blocked。** 上游 `mcp-integrations/sessionHandoffRemote.ts`、`maker-ipc/sessionHandoffCore.ts` 协商创建能力并校验租约，`remoteSessionCreation.ts` 准备和回滚工作树，`register.ts` 的 `captureRemotePluginTaskOpener` 在原账号有效时将远端限定 ID 交给 `noteOpenedTask`。本地缺少成组的远端创建、`taskActionLease` 和远程控制授权注册。v198 的静默交接标记只给普通非插件、非 BOT、非群组来源。任务服务增量是附件解析模块拆分，存储增量是页面会话与回执事务的提取。维持本地既有事务，不另开绕过权限的入口，待注册端和设备端共同接入。
- **飞书调度卡片，blocked。** 上游 `main/scheduler-host/feishuDelivery.ts` 绑定 runId 和目标会话，`im/feishu/personalCards.ts` 的 `runFeishuCard` 经 `scheduledCardTurn.ts` 复核实例与当前轮次。个人和官方通道还需 `im/feishu/taskCards.ts`、`hook-control/taskCards.ts`。执行前保存 pending，按 operationId 区分重放、结果未知及失败，结束后释放并汇总。当前桌面注册和持久投递链不齐，单独移植卡片视图或校验器不能交付该能力。未运行需要完整通道的 `feishuDelivery.test.ts` 和 `taskCards.test.ts`。
- **远端调度运行状态，blocked。** 上游将调度快照和事件合入 `renderer/features/device-link/remoteProjectsStore.ts`，再由 `sidebarPriorityContext.ts`、`TaskInbox.tsx`、`useInboxWorkingTask.ts` 和 `useInboxUnread.ts` 消费。当前分支缺少对应任务收件箱和调度事件合同，未用联系人收件箱代替任务列表。断线、延迟与终态清理仍需设备与调度专项联验。
- **其他宿主接口，blocked。** 上游卡片快捷操作横跨 `maker-shared/ghostCardAction`、`cardSanitizer`、`cardRemoteResource`、`useRemoteTaskShortcuts` 和移动端。预览 `slot/reload` 需要 `previewSlot.ts`、`shared/rightSidebarWindow.ts`、`makerChatStore.ts` 和右侧浏览器标签复用。独立宿主写入交接与服务发现还依赖 Host 和 MCP 包。本批保留原入口，不向插件宣告这些能力，相关回归只验证原有功能。

## 复核与范围

macOS arm64，Node 22.22.3，pnpm 10.33.2。按相同锁文件复用已安装依赖，隔离临时文件，使用合成账号、响应和临时 SQLite。首次运行遇到链接目录下 pptxgenjs 的解析问题及 SQLite 缺少原生模块，改为本工作树内复用相同版本文件并重跑。首轮旧测试发现 gh-cli 身份限制遗漏，恢复后复测通过。code-simplifier 复核后统一市场用途提示的清理逻辑，去除无调用方的比较器。

先在隔离目录运行上游 manifest、delivery、hostCapabilities 原测 250/250。另在隔离目录复现上游 taskActionLease 8 项、remoteSessionCreation 2 项，外部模型选择与设备依赖使用替身。用真实上游 scheduledCardTurn 加 6 项合成测试核对目标、切换轮次、结束、替换、实例变化和普通对话，16/16。沿用本地 v3.12 作者测试，另用上游 v3.13 测试与临时 OLUME 示例核对 0、1、4、5 项注入，Schema 与解析器双读 2/2。这些额外检查单列。

本地 72 个测试文件共 2,608 项通过，依次为协议 530、宿主 530、市场 428、消息与统计开关 159、任务回执 418、安装与存量能力 543。协议构建含 tsc 和生成物比对，桌面类型检查与测试规范检查通过。命令从仓库根目录执行。

```sh
pnpm --filter @cindy/plugin-protocol run build:author-manifest && pnpm --filter @cindy/plugin-protocol run build && pnpm --filter @cindy/plugin-protocol exec vitest run --minWorkers=1 --maxWorkers=2
pnpm --filter desktop run typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/shared/__tests__/ghost{,.forward-compat,.imEntrance,.oauth,.oidc-token}.test.ts src/main/cindy-brain/__tests__/{networkSlot,connectionAudienceResolver,forge}.test.ts src/main/cindy-brain/runtime/__tests__/ghostSecretCheck.test.ts)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/main/plugin-market/__tests__/{agentTools,api,service,service-custom-sources}.test.ts)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/renderer/features/peer-inbox/ src/main/peer-inbox/ src/renderer/__tests__/{olumeTapdbDisabled,tapdbConsentGate}.test.ts src/main/__tests__/analyticsSettingsStore.test.ts)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/main/maker-ipc/__tests__/{pluginTask*,sessionHandoffIpc}.test.ts src/main/cindy-brain/__tests__/pluginImTaskSlot.test.ts src/main/mcp-integrations/__tests__/{sessionHandoffRemote,pluginTaskHelperScope}.test.ts)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 src/main/plugin-market/__tests__/install-manifest-read.test.ts src/main/cindy-brain/__tests__/{GhostManager,ghostInstallConsent,ghostInstallReceipt,ghostOauthAccounts,pluginTaskPrefsStore,cardRemoteResource,cardStoreDb,previewSlot,remotePluginManagement}.test.ts)
```

`pnpm ui:check --changed=a2e9cea67f --theme all --engine chromium` 通过 530/542。已查看 overview。用下列同尺寸对照复现全部 12 项失败，基线和本批的群聊气泡均缺 data（4 项），微信伙伴页均缺 Router（8 项）。未改这些页面或测试。通用检查未覆盖 peer-inbox，另用临时入口挂载真实布局、AppFrame 和合成宿主快照，消息与联系人两页在 1240×780 中文深浅色下分别核图，共 4 个画面。键盘和拖拽区顺序由布局测试覆盖。临时截图及对照日志留在本地 `.codex-audit/`。

```sh
pnpm ui:check --page group-chat --case bubbles,bubbles-wrapped --theme all --engine chromium --compare a2e9cea67f --output .codex-audit/compare-group
pnpm ui:check --page wechat-companion --case all --theme all --engine chromium --compare a2e9cea67f --output .codex-audit/compare-wechat
```

未启动原生 Electron 做系统拖窗或多窗口联验，未在 Windows、Linux、移动端或真实双机验证。未连接真实 IM、生产账号或付费模型，未打包、签名、部署或发布。本次未改平台分支、Shell、图标、安装器、打包路径或生产配置。共享版本、交接正本和发布记录由集成主线统一处理。
