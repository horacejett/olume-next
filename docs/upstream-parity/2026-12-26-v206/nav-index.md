# H5 未加载提问历史的桌面索引

2026-12-26（北京时间）。**桌面读路径和合成联验已完成，真实设备验收部分未完成。** 在普通任务尚未加载早期对话时，手机可请求单会话索引，再用已有消息定位接口取回所选提问的上下文。没有开放跨会话搜索或增加来宾权限。

- 上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，本地 `refs/tags/olume-audit/v0.1.206` 和 [stable-refs.tsv](stable-refs.tsv) 对应 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。Apache-2.0，Copyright 2026 XD Inc.，保留 LICENSE、NOTICE 和移植来源。
- OLUME 专项 `codex/v206-nav-index`，起点 `e776ae0362cb876f75903ae8f2eaa06807e36acb`，已含[跨机收件箱](task-inbox-remote.md)。移动端基线为 OLume-mobile 的 `docs/upstream-parity/2026-12-26-v206/mobile.md` 中 Questions 的未加载历史限制。旧桌面已支持取历史页和按 client ID 定位，但未注册提问索引。专项仅修改桌面与现有共享包，不修改移动工程。
- 复用现有 pnpm 工作区，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7、macOS arm64。没有引入依赖、数据库表、迁移或服务。沿用 `sessions.cleared_at`、`messages.rewind_at` 和 `idx_messages_session_created`，按 `created_at` 和 SQLite `rowid` 稳定翻页。

## 从手机请求到桌面数据

下表桌面源码相对于 `apps/desktop/src`，共享包省略 `packages/`，测试为各模块的 `__tests__/*.test.ts`。

| 行为 | v206 代码与测试 | OLUME 接线及验证 | 状态 |
| --- | --- | --- | --- |
| 手机首次读取、续页、按清空水位刷新 | `apps/mobile/src/session/{useMobileNavIndex,mobileNavIndex}.ts`、`device-link/mobileMakerTransport.ts:readNavIndex`，同名原测 | `maker-shared/src/deviceLinkContract.ts`、`device-link/src/{allowlist,invokePolicy}.ts` 及三组同名单测。沿用已建链要求，允许对端重置后的幂等读，未加入免握手列表、列表合并或已完成请求的自动重试清单 | adapted-port |
| 受控端先校验，再访问目标会话 | `main/device-link/{dispatch,remoteBotSessionBoundary,invoke-context,invoke-registry}.ts`，`dispatchSendSafety`、`sessionOriginBoundaries` | `main/index.ts:installInvokeCapture` 在启动时捕获注册。`localDb/ipc/{registerAll,bots}.ts` 注册消息与 BOT 可见性查询。分发器核验来源、有效入站连接、授权、账号、数据库和任务可见性后传递 `assertTopicAccess`。测 `dispatchSendSafety`、`remoteBotSessionBoundary` 和 `navIndexRemote` | adapted-port |
| 已登记顶层窗口可读，子框架与外部页面拒绝。可信手机仅读指定会话 | `main/localDb/ipc/messages.ts:registerMessageIpc`、`main/security/trustedAppRenderer.ts`、`messagesListCursor` | 同名 IPC 复核控制端上下文和当前数据归属，固定数据库快照，扫描让出执行后及返回前再次校验。测 `messagesListCursor`、`trustedAppRenderer` 和 `appSessionBoundary` | adapted-port |
| 限量、按预算分块、同毫秒续页、清空后丢弃旧游标 | `main/localDb/messageNavIndex.ts`、`localDb/ipc/__tests__/messagesListCursor.test.ts` 的 7 项索引原测 | 同路径复用逆序扫描、按时间正序返回、问答折叠和清空重启算法。分块取正文时保留原过滤条件，单批次也复验水位。未知会话返回空页。测上游 7 项及同文件边界用例，`localDb/client/__tests__/tx.test.ts` 在真实数据库线程和内联模式中关闭重开、续页、清空 | adapted-port |
| 提问、回复摘录、纯附件、已答问题、异步回复去重及来源显示 | `shared/messageNavIndex.ts`、`imMessageSource.ts`、`maker-shared/src/{interaction,messageSource,messageSearch,mailTextEdit}.ts`，原测 `interaction`、`messageSource` | 同路径复用投影与历史解析，只补需要的共享函数，旧交互写入的回答键保持不变。按字段提取调度来源，过滤 IM 原始上下文，隔离损坏的选项和时间戳。测 `messageNavIndex`、`questionHistory`、`messagesListCursor` | adapted-port |
| 预览截断、换行、引用、附件标题和自动化来源类型 | `maker-shared/src/questionPreview.ts`、`__tests__/questionPreview.test.ts`、`shared/messageAutomationOrigin.ts` | 同路径的三个文件分别与上游 Git blob 完全一致，`questionPreview` 22 项原测通过 | direct-port |
| 收到超大页时允许客户端回到普通分页，点提问仍走原定位 | `main/device-link/dispatch.ts` 及 `dispatchSendSafety` 超帧原测，`local-db:messages:around-client-id` | 保留 `[PRECONDITION_FAILED] REMOTE_NAV_INDEX_TOO_LARGE`，不把截断的索引伪装成完整页。按上游 client ID 复用既有定位通道，测半径 8 和 60，覆盖任务分页、会话历史、收件箱与侧边订阅的回归 | adapted-port |

### 协议与保留差异

- `local-db:messages:nav-index` 接收 `[sessionId]` 或 `[sessionId, { limit?, before?, clearedAtMs? }]`。每页默认 200 项，最多 500 项，沿用上游约 512 KiB 的估算预算。游标为 `{ createdAt, rowid }`。返回 `{ entries, hasMore, nextCursor, clearedAtMs }`。每项的 `id` 是消息 client ID。水位变化时首页允许重读一次，旧续页返回空页和新水位。移动侧负责中止排队的旧请求、丢弃切换会话后的结果和按新水位重载。
- **intentional-divergence**。上游 `sharedTaskDispatch.ts` 和 `sessionOriginBoundaries` 允许来宾读取脱敏索引。本批保持原有账号边界，拒绝共享任务来宾和供应商共享来宾、未建链设备、自机、无有效设备授权的请求。远端跳过已删除、隐藏及 ACP 会话。旧端不支持时由移动端沿用普通历史降级。未引入本分支没有的上游 host IPC 生成表，也未给桌面渲染器新增预加载 API。
- **intentional-divergence**。已完成请求命中缓存、等待中的相同请求或应用层重发队列出队时，沿用首次请求的账号、设备、连接和库快照重新执行同一只读查询。已删除、撤回、清空的预览不从旧缓存发出。复用 `inboxInvoke.ts` 的可靠发送守卫，写帧前同步复核授权，失效后不可重新启用旧回执。已进入传输层的帧不逐帧异步读库，已发出的内容无法撤回。撤权和中断不触发写入。
- 回退可还原本专项提交。既有任务翻页、收件箱、消息定位、共享任务和数据格式均保留，早期提问恢复为先加载历史再跳转。

## 复验

在隔离目录核对上游 36 个关键源码、配置及测试的 Git blob，使用已装依赖运行原测，外围依赖沿用既有审计树。另校验了预览和交互等三个原测文件。按下列命令在具备相同依赖的固定上游根目录执行，合计 342 项通过，430 项因标题过滤未运行。首轮移植前桌面 7 项和三个协议断言均失败，与基线缺少通道一致。缓存和背压的 9 项新增用例先失败，再经重放修复全部通过。

```bash
export XDT_ISOLATED=1
VT=("$PWD/node_modules/.bin/vitest" run --no-cache --maxWorkers=1 --minWorkers=1 --reporter=verbose)
(cd apps/desktop && "${VT[@]}" src/main/localDb/ipc/__tests__/messagesListCursor.test.ts -t 'local-db:messages:nav-index')
(cd apps/desktop && "${VT[@]}" src/main/device-link/__tests__/{dispatchSendSafety,sessionOriginBoundaries}.test.ts)
(cd packages/device-link && "${VT[@]}" src/__tests__/{allowlist,invokePolicy}.test.ts)
(cd packages/maker-shared && "${VT[@]}" src/__tests__/deviceLinkContract.test.ts)
cfg=$(mktemp -d)
printf 'export default {};\n' > "$cfg/vitest.config.mjs"
(cd packages/maker-shared && "${VT[@]}" --config "$cfg/vitest.config.mjs" \
  src/__tests__/{messageSource,interaction,questionPreview}.test.ts \
  -t 'distinguishes a JSON label|one answered history item|parses colon-bearing|classifies answered, partial|splits the plugin text from both|preserves valid optional messageId|promptPreviewLine|parseOrcaCommunicationContent')
```

**桌面与共享包共 4,869 项通过**，桌面 35 文件 1,067 项，device-link 64 文件 1,599 项，maker-shared 110 文件 2,203 项。H5 重放用到的桌面测试已经计入，不重复加总。工作树根目录运行以下 Bash 命令。

```bash
export XDT_ISOLATED=1
unset CINDY_CHAT_HARNESS_URL
pnpm --filter @cindy/maker-shared run build
pnpm --filter @cindy/device-link run build
pnpm --filter desktop run typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
(cd packages/device-link && HOME=$(mktemp -d) pnpm exec vitest run --minWorkers=1 --maxWorkers=2)
(cd packages/maker-shared && HOME=$(mktemp -d) pnpm exec vitest run --minWorkers=1 --maxWorkers=2)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/localDb/client/__tests__/tx.test.ts \
  src/main/localDb/ipc/__tests__/{messagesListCursor,navIndexRemote,messagesClearRace,messagesListImportSideEffects,messagesProjectionOwner,messagesSupersedeRetriedUserTurn,messagesWriteReadback,historyDetailHydration,historyQuery,historyViewOutline,historyViewReader,remoteHistory,botRemoteSessionAccess,botRemoteSessionAccess.db,sessionsRestoreIfArchived,sessionsUpdate}.test.ts \
  src/main/localDb/__tests__/{taskInboxViewCore,inboxReadProjection.db,remoteHistoryPagination,sessionListProjection,messagesRewindIndexMigration}.test.ts \
  src/main/device-link/__tests__/{dispatchSendSafety,dispatchWeakNetwork,remoteInvokeSendGuard,remoteBotSessionBoundary,sessionMessageReuse,sharedTaskDispatch,providerShareDispatch,historyViewPush}.test.ts \
  src/main/mcp-integrations/__tests__/{sessionInboxControl,sessionStatusRemote}.test.ts \
  src/main/__tests__/appSessionBoundary.test.ts \
  src/main/security/__tests__/trustedAppRenderer.test.ts \
  src/shared/__tests__/messageNavIndex.test.ts)
```

- 桌面和两个包类型检查通过。test-hygiene 通过，362 个文件在基线内。桌面 ESLint 配置对比 27 个 TS 文件（库文件按 shared 规则），新增 0 条，保留 `dispatch.ts` 6 条和 `ipc/messages.ts` 1 条既有提示。按仓库 Forge ViteConfigGenerator 生产配置独立构建 `src/main/index.ts` 通过，检查生成的 bootstrap-electron 脚本中有该通道。既有动态与静态导入混用、`core.wasm` 运行时解析和 `runtimeVersion.ts` 常量判断等警告仍在。
- **blocked**。仅在 macOS arm64 上用合成数据跑通独立进程测试与本地联验。未启动实际 Electron 或使用真实账号、双机、公网中继、IM、计费服务或旧设备。没有新增系统路径、Shell、进程终止、图标或原生资源分支，沿用跨平台主进程入口及数据库 worker。Windows、Linux 实机、签名、安装升级和正式包未验证。未发包或部署。

## H5 合成联验

使用 OLume-mobile 的 `codex/h5-v206-mobile` 在研工作树，实测时 `scripts/pilot/nav-index.test.mjs` 的 Git blob 为 `367865360a91045a555d97703e9729f8ea477db5`。由移动端 `createMobileMakerTransport` 记录六条合成请求，桌面逐字段匹配后通过两个 DeviceLinkClient、内存中继、真实分发器、注册表、消息 IPC 和独立 SQLite 查询。账号、Electron 窗口、设备设置和外部副作用使用替身。桌面输出八条回执，H5 经带合成身份的本机 HTTP 回环读取。首轮 6 项通过，加入退出登录测试后复跑 **7 项通过**。结果文件均只含合成数据，未提交。两侧通过请求与回执文件衔接，没有连接实际手机。

| 调用或动作 | 桌面可观察结果 |
| --- | --- |
| 首次读取 `session` | 按时间正序返回 `client-1` 至 `client-5`，每项预览为“合成提问 N” |
| 限制 2 项 | 返回 4、5，游标为 `{createdAt:1700000000004,rowid:4}` |
| 指定 3 之前的两项 | 返回 1、2，无更早页 |
| 清空水位设为 1700000000001 后重读 | 仅剩 2 至 5 |
| 以 `client-2` 为中心分别取半径 8、60 | 两次均定位成功，返回 2 至 5 |
| 沿用旧水位续页，然后撤权重读 | 旧页为空并带新水位，撤权后返回 `ACCESS_REVOKED` |

常规桌面联验直接运行 `navIndexRemote.test.ts`，不读写外部文件。如需跨工作树联验，先将移动侧上述六条请求的录制数组放到空目录。文件名为 `mobile-calls.json`，每项由 `{deviceId: "desktop", channel, args}` 组成，完整参数和顺序固定在该测试的 `calls`。以下命令中 `MOBILE` 指移动联验工作树，`RECORDING` 指录制文件。结果排他创建，避免覆盖旧证据。

```bash
export OLUME_TEST_NAV_DIR=$(mktemp -d)
cp "$RECORDING" "$OLUME_TEST_NAV_DIR/mobile-calls.json"
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=1 src/main/localDb/ipc/__tests__/navIndexRemote.test.ts)
OLUME_NAV_REPLIES="$OLUME_TEST_NAV_DIR/desktop-replies.json" node --test "$MOBILE/scripts/pilot/nav-index.test.mjs"
```

本批移动录制与桌面回执的 SHA-256 分别为 `da1f64fc3bbffd3b5ba1a0cdcd3776ee366dc5596ef69065b50c35f5c6d4988e` 和 `0875162432275eb78fbf5b2a73ca97486d12d5010f1c41e405dd4ed7b0d32d46`，桌面复跑确认输出逐字节相同。
