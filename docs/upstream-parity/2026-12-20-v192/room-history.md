# BOT 房间历史查询与桌面权限

2026-12-20 复核。桌面专项分支 `codex/v192-room-history` 从 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b` 开出。代码提交 [4055d15944](https://github.com/horacejett/olume-next/commit/4055d159442a002ae213b2cd316d2315689f0212)。桌面历史工具、读写范围和双设备回环已验收。完整产品对标部分完成。独立 Host、同步开关界面、正式安装包与线上运行未覆盖。未改总版号、公共交接文档、打包树或服务端。

## 固定来源

[makecindy/cindy v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 对应 [1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036)。正式发布时间为 2026-12-18 03:24:30 UTC。核对 [#20305](https://github.com/makecindy/cindy/commit/7c38dde7ca16fbda657634994c711fe10bbafced) 涉及的 28 条路径，使用包含 [#21032](https://github.com/makecindy/cindy/commit/f7f6b26db73bbbb9bf486478d2a87ab2a19cf198) 主会话轮换修复的正式版本。下载源码按固定 Git blob 校验。XD Inc.，Apache-2.0。根 [LICENSE](../../../LICENSE) 和 [NOTICE](../../../NOTICE) 与上游一致，Git 对象分别为 `d645695673349e3947e8e5ae42332d0ac3164cd7` 和 `8a0a725caa23a95d89f25fdd6475d847c12501f3`。未增依赖或改锁文件。

实施前在隔离目录载入 v192 的历史工具及原测，复用本仓依赖，补入上游递归脱敏函数，33 项通过。仅把同样两份测试放到桌面基线时，指定的 7 项中 6 项失败、1 项通过。失败集中在作用域传递、云端查询与继续读取提示。接入后 7 项全通过。未运行完整上游应用。

## 源码与行为映射

下表路径相对 `apps/desktop/src/main`，工具包相对 `packages/lizi-mcps/src`。同名文件沿用上游位置，测试在相邻 `__tests__`。

| 行为 | v192 来源 | OLUME 接线及验证 | 状态 |
| --- | --- | --- | --- |
| 工具过滤和调用方范围 | `xdt-helper/_history_scope.ts`、`_history_roles.ts`、`_history_time.ts`、`historyImageHint.ts`，`getChatHistoryTool`、`searchChatHistoryTool` | 原文件与两份原测逐字移植，交由 `lizi_xdtHelperMcpServer.ts` 注册 | direct-port |
| 查询、读消息、失败和重试 | `xdt-helper/{get_chat_history,search_chat_history,_history_types,capabilities,index}.ts`，`maker-shared/src/errorRedaction.ts` | 复用本地品牌和三种 Agent，保留设备透传，单独导出 `@cindy/mcps/history-roles`。显式 error 内容递归脱敏。云端部分失败保留本机命中并输出 cloud_failed、cloud_incomplete。测 `historyDevices`、`botHistoryScope` 和两份工具原测 | adapted-port |
| 调用方、访客与群聊 | `mcp-integrations/{mcp-providers,historyToolCallbacks,companionCloudHistory}.ts`，`collabSendOutcome`、`sharedTaskDispatchWiring.guard` | 读取实时输入、共享任务和 IM 租约。群专线须有主人本轮授权，调用前与云响应后核验。无账号输入时仅限当前本机会话，缺少调用方或归属冲突返回空范围。SQLite 与工具注册表联测覆盖伪造参数、跨设备、归属错配、切换账号、撤权及旧云 | adapted-port |
| 单房间 HTTP 及扫描 | `companion-cloud/{room,runtime}.ts`，`room`、`localOnly` 原测 | `searchOwnRoom`、`searchOtherRooms`、`readOwnRoomHistory` 复用镜像的房间定位、主力电脑和账号校验。仅查询授权主体。并发读复用 30 秒快照。超时或主体变更舍弃迟到结果。测 `room`、`control`、`twoDevices.harness` | adapted-port |
| BOT 独立同步 | `companion-cloud/{hostCore,runtime,mirror}.ts`、`maker-ipc/chatServer.ts`、`shared/companionCloudSync.ts` | `host.ts` 按当前 profile 版本读取 cloudSync、cloudSyncSince。普通资料保存保留独立设置。关闭的 BOT 不参与跨房间查找、上传、镜像、抢占或主力登记，恢复后镜像跳过此前记录。测 `chatServerCompanion`、`botProfileVersioning`、`mirror`、`control` | adapted-port |
| 本机候选、去重及双向快照 | `localDb/{chatHistorySearch,chatHistoryReader,botHistoryScope,historyPageBudget}.ts`，`mcp-integrations/companionCloudHistory.ts`，`remoteHistoryPagination`、`companionCloudHistory` 原测 | FTS 与向量在排名前取交集。搜索首屏用全部候选 ID 去重。按云消息 ID、直达回执和时间角色匹配，移除和撤回记录不复现。轮换后有歧义的来源不跨会话认领。同毫秒使用稳定次序，游标绑定快照，暂时失败可同游标重试。测试覆盖升降序、旧游标、超大首条、重建缓存、超时和恢复 | adapted-port |
| 本地安全边界 | 上游以未显式拒绝作为无限制范围，部分守卫读取源码文本 | 跨 BOT 查询要求明确授权且没有会话限制。无群主授权限制到当前群任务。服务报错也提示不完整。守卫用实际工具调用验证。保留现有 OLUME Learn 名称与深链前缀，测试采用项目品牌常量 | intentional-divergence |
| 独立 Host 与管理界面 | `apps/host/src/{agent/companion-runtime,agent/group-execution-local,agent/host-tools,main}.ts` 和 `apps/host/scripts/companion-runtime.integration.mjs`，上游独立同步设置管理 | 此桌面基线没有独立 Host。本批只消费已保存的同步设置，未增加开关 UI、重启同步管理流程、云端删除或清空。无额外 IPC 或数据库迁移 | not-started |

## 自动验收

macOS arm64，Node 22.22.3，pnpm 10.33.2，Vitest 3.2.7。使用独立工作树与临时存储，`XDT_ISOLATED=1`，没有真实 IM、用户资料或生产访问。根目录运行下列命令。

```sh
pnpm --dir packages/lizi-mcps exec vitest run src/__tests__/{getChatHistoryTool,searchChatHistoryTool}.test.ts -t 'cloud companion rooms|forwards caller scope' --minWorkers=1 --maxWorkers=1
pnpm --dir packages/lizi-mcps exec vitest run --minWorkers=1 --maxWorkers=1 src/__tests__/{getChatHistoryTool,searchChatHistoryTool,historyDevices,historyCursor,botHistoryScope,getChatHistoryToolContract}.test.ts
pnpm --filter @cindy/mcps run build
pnpm --filter desktop run --if-present typecheck
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/companion-cloud/__tests__/ src/main/maker-ipc/__tests__/chatServer*.test.ts src/main/{mcp-integrations/__tests__/{collabSendOutcome,companionCloudHistory,remoteChatHistory,historyDevices},localDb/__tests__/{chatHistorySearch,chatHistorySearch.pure,remoteHistoryPagination,botHistoryScope},localDb/ipc/__tests__/{historyQuery,remoteHistory,botProfileVersioning}}.test.ts src/main/maker-host/__tests__/{session-search,sessionSearch}.test.ts)
GITHUB_BASE_REF=codex/desktop-upstream-065 pnpm check:test-hygiene
git diff --cached --check
```

指定 7 项通过（包含在工具包 48 项内）。桌面 38 个测试文件共 1,104 项通过，常规运行跳过的 7 项回环由下方单独执行。桌面 typecheck、MCP tsc、测试卫生与差异空白检查通过。原先两组 Learn 文案与两组 session_search 深链测试硬编码上游品牌，改按项目品牌常量核对原有完整文案、URL 编码和设备参数。没有改变这两处产品逻辑。

### 双设备回环

使用云仓 `git archive` 的固定快照，复用该仓已安装依赖。测试脚本仅在 127.0.0.1 随机端口启动服务，生成临时账号、设备和数据目录。服务端实现与权限测试见 [云端专项报告](https://github.com/horacejett/olume-next/blob/c908ff569e19eaca7abbb55e61ad80d18751d9f8/docs/upstream-parity/cloud-v192-rooms.md)。

| 版本 | JSON | SQLite | 结果 |
| --- | --- | --- | --- |
| `c908ff569e19eaca7abbb55e61ad80d18751d9f8` | 7/7 | 7/7 | 本机 BOT 自查、另一台电脑受限搜索、before 排除边界、读取历史通过 |
| `f763954bc42cb022f225b364e2009aa04a06b1dd` | 7/7 | 7/7 | 搜索明确返回 UNSUPPORTED_CAPABILITY，旧 messages 仍可读。未自动全房间扫描或扩大查询 |

```sh
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$NEW_CLOUD" --install-retirement --room-history
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$NEW_CLOUD" --install-retirement --room-history --sqlite
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$OLD_CLOUD" --install-retirement --legacy-room-history
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$OLD_CLOUD" --install-retirement --legacy-room-history --sqlite
```

`GET /conversations/:id/search` 只发 q、limit 和可选 before。按 v192 取关键词前 200 个 UTF-16 代码单元，每页 50 条，最多 10 页，单房间 8 秒。读取历史每页 100 条，至多 50 页。超限提示不完整。搜索只在首屏补充云端，使用更窄时间或关键词继续。指定 device=all 时，同一远程设备与云房间两组可能有重复，沿用上游语义。未引入新后台重试任务。当前接口无显式取消信号，超时和销毁阻止迟到内容返回，未验证底层传输立即终止。

## 整合与回退

将代码提交与本报告一并整合到桌面主线，云线独立管理部署。服务可先回退旧版，客户端仍提供本地结果。若需撤销本批，整批回退桌面代码提交，保留既有 profile 和消息数据，无需降库。授权缩小会使部分没有账号输入的会话只能读当前任务，回退前应重新复核访客授权。

Windows、Linux 仅静态核对共享 TS、原有平台分支、URL 编码、路径、进程清理及打包入口。未改图标、原生载荷或生产启动方式。未运行两平台、正式安装包、真机多端、完整 Electron 用户流程和实际代理断连。未测试独立 Host、真实 IM 和生产环境。
