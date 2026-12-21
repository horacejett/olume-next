# 对话收件箱移植与联验记录

本专题首轮在独立分支 `codex/peer-inbox-v192` 上推进，桌面基线 `a71ee1df0a`，核心提交 `e7dfb80ed7`，网络与账户偏好提交 `b38799b079`。本机云仓使用 `codex/olume-cloud`，首轮回环基线 `d16c0638ee`，访客授权回环基线 `f763954bc42cb022f225b364e2009aa04a06b1dd`。访客和队列提交为 `286d0703e3`，桌面入口联验使用云仓 `c908ff569e`。桌面入口提交为 `7e1b78c8f0`。个人发信工具在 `codex/v192-inbox-tools` 从整合基线 `4f5f12e52e` 继续接入。入口已接线，正式启动未注入授权宿主，默认隐藏。本批不改发行分支或线上服务。

## 已复用的实现

上游 [v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 遵循 Apache-2.0。以该树的 Git 文件摘要核验来源，保留仓内上游许可与归属声明。参见 [#21743](https://github.com/makecindy/cindy/commit/be47b3ec68b705c486e482bbff56caab499c9470) 和 [#21873](https://github.com/makecindy/cindy/commit/6127b1698f1255858ee2195a86b03bb2b4aa9ee1)。

| 环节 | 文件与适配 |
| --- | --- |
| 偏好与协议 | `apps/desktop/src/shared/peerInbox.ts`、`main/account-preferences/` 复用偏好、版本冲突重读和请求实现。按登录账号访问 `/v1/preferences` 和 `/v1/inbox/`，不附带 BOT 身份头。 |
| 网络 | 从 `accountPreferences.desktop.ts` 拆出 `accountPreferencesTransport.ts`，复用当前区域的 `chatApiBaseUrl`、登录令牌及刷新能力。正式适配只接收 HTTPS，回环测试单独注入动态本地地址。保留上游 Host 对错误码的区分，补充本服务的联系人错误码。401 仅对可刷新的认证失败重试一次，重试时仍须为同一账号、同一代次与同一端点。 |
| 身份边界 | 当前桌面沿用 `main/maker-host/outbound-fetch.ts`。引入上游发送前回调，直连与代理均在异步准备之后重新核对身份，带回调的请求不自动跟随重定向。没有回调的现有调用保持原行为。桌面 holder 仅在云会话与数据库所有者一致时生效，切换账号时释放旧实例。 |
| 任务与数据 | `main/peer-inbox/` 复用收件箱、领取、续租、回执、本地原子文件和 Host 交接核心。来源标记用 `olume-peer:<actorId>[:reply]`，只说明来源，不授予权限。返回关联任务的选中状态在 `renderer/features/peer-inbox/` 独立验证。 |
| 入站 | 移植 `peerInboxTurn.ts`、队列领取标记、访客策略、记忆与敏感工具强制确认。通过 `createPeerInboxQueue` 对接主进程本机任务队列。宿主在 `RegisterMakerIpcOptions.peerInbox` 注入授权服务，由 `connectDesktopPeerInbox` 统一绑定队列、任务创建、回执和 IPC。当前桌面创建分支会直发，因此沿用上游 Host 先建任务再入队的方式，只接受已有本机任务。入队标记由主进程提供，来自 renderer 或设备转发的同名字段会被删除。 |
| 派发 | `makerSendTransaction.ts` 在模型启动前重新调用云端领取接口确认同代授权。转交模型前再查本地会话、数据库和领取状态。静默续跑按新代次再次核验。收件箱的排队项不能与其他指令合并、作为转向输入或自动跨额度恢复。停止、中断、后台和换号后不转交中间结果。 |
| 出站 | 复用上游 `imOutboundMcpServer.ts`、调用方授权器、审批分支及原测。`mcp-providers.ts` 注册 `createDesktopPeerProvider`，读取本地会话、BOT 归属、当前输入和登录代次。移除早期直接调用收件箱的临时包装。回执任务 ID 来自主进程，下游工具不能指定。访客不能借用个人收件箱发信。 |
| 桌面入口 | 复用上游 `PeerInboxBell`、`PeerInboxFeatureLayout`、`PeerInboxPeople`、`PeerInboxSettings`、`usePeerInbox`、`search-input` 与任务返回测试。对接当前的侧栏、任务草稿、消息来源与账户切换通知。五种语言沿用上游文案并替换品牌，日语条目取自 #21743 补丁，未核对整份日语文件与标签的摘要。 |
| 本机通信 | 主进程使用 `assertTrustedAppRendererEvent` 核验本机来访窗口。preload 提供快照、线程、操作和变更订阅。会话失效时释放旧实例，换号后丢弃迟到的快照，撤权后不返回旧线程或操作结果。未开放远端 IPC。 |
| 测试边界 | [回环脚本](loopback.ts) 使用云仓真实 HTTP 处理器、账户授权测试桥、桌面出网库和本地文件。账号、登录令牌、任务队列及模型结果均为合成输入。桌面主进程组装另有单元测试。无真实 IM、模型、Electron、生产凭据或真实用户数据。 |

## 已验证

- 交换名片并确认后可发信。收件人手动领取，回复回到发起任务，再次回复不造成循环。第三人读线程被拒，解除联系后拒收新信。
- 双方错开在线时，发起人先退出，接收人重开仍可领取。另一台未指定的设备不能领取。模拟服务端已保存回复而客户端丢失回执，重开后从临时目录复用原操作编号重试，线程中只有一条回复。
- 同账号不同设备共享偏好，不同账号互相隔离。旧 revision 写入返回冲突。云端未开放时返回 404。
- 代理解析期间切换账号、同账号重新登录、刷新期间端点改变、迟到成功响应、数据库所有者不匹配均已覆盖。访客与队列批次桌面 21 个文件 1,303 项通过，本地 HTTP 回环 4 项通过，桌面专项 ESLint 通过。共享消息来源 34 项沿用上一批结果。
- 访客、BOT 和未授权的会话不能借个人身份查询或发信。回环覆盖查询期间切换账号、伪造任务 ID、领取编号不符、领取后解除联系人和结案后旧领取失效。桌面测试覆盖排队、模型启动与派发守卫、静默续跑、停止和切号。尚未把真实任务队列、模型和云服务串在同一次运行中。
- 回归中补齐旧测试夹具缺失的语音附件能力依赖，并将过期的渠道报错断言对齐现有 OLUME 文案。

## 桌面入口与操作

应用启动后，只有宿主确认当前账号获准、数据库归属与云登录一致、云端收件箱可用时，展开的侧栏顶部才显示铃铛。点击铃铛打开 `#/messages`，按提示在本机启用，在列表选中一封来信，打开详情中的关联任务。返回时保留原消息的选中状态，再次返回离开收件箱。消息来源标签也可跳转到收件箱。联系人和接收设置位于收件箱内。

当前桌面共用 `NEW_MAKER_DRAFT_KEY`，从联系人新建对话时仅为空草稿预填称呼，避免覆盖已有草稿。上游按设备分开的草稿和语音听写清理依赖尚未完整迁入，需继续核对跨设备和听写中的新建行为。

本批桌面 17 个文件 714 项、HTTP 回环 4 项、桌面专项 TypeScript 和 ESLint 均通过。测试与上批有重叠，数量不累加。上游原测试验证连续两次返回的选中状态和历史栈。新增 React 测试通过真实 IPC 处理器、模拟桥和合成宿主验证入口显隐、详情、返回、撤权、非法操作及换号晚到结果。主进程队列与云端回环分开测试，未做 Electron 实机或双账号线上验收。

## 个人发信工具

已授权宿主通过 `olume_im` 提供两项能力。在当前账号的个人任务中，先通过 `list_targets` 按姓名或部门查询接收人，再将原样返回的 `olume:<成员 ID>` 交给 `send_message` 发送文本。采用 v192 的审批策略，查找联系人由当前任务授权控制，发送按单次操作进入桌面审批流程。只有本机承担收件任务时，回复才返回原任务，其他设备可在收件箱查看。

该服务复用上游九项工具的协议和实现。没有提供外部 IM 适配器时，只注册上述两项，参数里也不展示其他平台或文件操作。调用前后复查当前账号、会话实例、活跃输入及收件箱授权。旧工具在换号、访客接手或宿主撤权后不能继续查询或发信。同一任务使用相同 `idempotency_key` 重试时，回环返回原消息编号且线程中只收到一条消息。

本批在云仓 `c908ff569e` 上通过 4 项 HTTP 回环，首项通过 MCP SDK 内存连接调用实际服务，覆盖第三人不可见、换号、解除联系人、领取、回复和防循环。桌面 14 个文件 768 项回归通过，含上游 MCP 服务和审批原测，另有真实桌面提供器接模拟数据库与合成任务的测试。完整九项工具测试使用模拟适配器，不代表外部 IM 已接通。桌面和回环专项类型检查、桌面 ESLint 均通过。复核时保留单一调用方授权器、上游原有服务和收据实现，未新增依赖。

```sh
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/mcp-integrations/__tests__/{imOutboundMcpServer,imOutboundCaller,custom-mcp-provider}.test.ts \
  src/main/peer-inbox/ src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts \
  src/main/maker-ipc/__tests__/agent-input-coordinator.test.ts \
  src/main/im/shared/__tests__/{channelToolPolicy,channelGuestToolPolicy}.test.ts
```

## 官方消息通道的桌面出站接线

分支 `codex/v192-im-outbound-contract` 基于 `1f83e4bcf3`。协议直接取自 v192 的 `slack-hook-protocol/src/types.ts`，复用官方 Hook 绑定、工具请求与回执、Telegram 群历史、Slack 工具发现和上传地址校验、官方通道适配器及相应用例。桌面沿用已登录的 OLUME 账号、当前数据库、任务与输入归属验证，没有新增常驻服务、生产地址或凭据。当前管理器每个通道只有一个有效绑定，只有服务端完成本次连接的绑定确认和能力协商后才启用。

在已授权个人任务中，从 `olume_im.list_targets` 获取可用目标，按原样传递 `target_id`。Telegram、飞书、Discord 的 `im-outbound-v1` 提供目录、消息和文件。编辑、撤回、回应、置顶、读消息及投票按服务端 v2 与收件目标能力决定。Telegram 群历史限本机已记录的当前绑定。Slack 使用已有 `slack-tools`，按工作区发现实际支持的工具。发送中断、未获回执时应先核对聊天记录，禁止盲目重发。当前账号无这些通道时，仅在收件箱单独获准后保留原有两项个人工具。另一个入口无法激活已撤销的个人收件箱。

桌面本地回归使用真实 MCP 内存连接、合成授权、模拟 Hook 传输和 SQLite 内存库。覆盖未协商、旧版本降级、附件分片和内联、上传时失去连接、重绑及访客拒绝、工具列表到消息回执、Slack 上传地址和 Telegram 账号、群与话题隔离。独立工作树首次运行缺少 Node 22 的 better-sqlite3 原生模块，核对包版本、源码和 ABI 后补齐并重跑。桌面 45 个文件 1,740 项、协议包 15 个文件 184 项通过，桌面定向和协议包 TypeScript、桌面 ESLint 均通过。与前述回归有重叠，数量不累加。云仓中只核对到官方出站协议声明，未发现可证明线上处理上述操作的业务路径。本批没有启用生产通道，没有真实 IM 投递或 Electron 验收。

```sh
pnpm --filter @cindy/slack-hook-protocol run build
pnpm --filter @cindy/slack-hook-protocol run test
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/hook-control/__tests__/ src/main/peer-inbox/ \
  src/main/mcp-integrations/__tests__/{imOutboundMcpServer,imOutboundCaller,custom-mcp-provider}.test.ts \
  src/main/maker-host/__tests__/mcpToolApprovalPolicy.test.ts \
  src/main/maker-ipc/__tests__/agent-input-coordinator.test.ts \
  src/main/im/shared/__tests__/{channelToolPolicy,channelGuestToolPolicy}.test.ts
```

## 个人 IM 出站验证

本批基于 `f20fc35ef2`，沿用上游 `v0.1.192`（`1387bd356f`）的个人通道适配器、Telegram 发送和分段实现、微信发送前校验与相应原测。复用桌面既有的授权、话题、附件和回执处理。个人通道与官方托管通道分别判断，不改变跨用户收件箱的启用条件。

| 通道 | 个人出站与范围 |
|---|---|
| 企业微信 | 绑定用户、已知群、文件和群消息缓存 |
| 钉钉 | 绑定用户、已知群和群消息缓存，未开放个人文件发送 |
| 飞书 | 绑定用户、群和话题、文件、群历史及消息归属校验 |
| Telegram | 绑定用户、已知群和话题、文件、消息回执与编辑、群消息缓存 |
| 微信 | 仅最近联系人私聊，支持文本和文件，连接切换后停止旧请求 |
| Discord | 已接入[个人出站](../../upstream-parity/2026-12-20-v192/discord-outbound.md)，覆盖绑定用户、已授权话题文本与 PDF、换号换绑和授权撤销。频道授权设置、群入站编排和真实收件待验 |

验证通过桌面定向类型检查、IM SDK 编译与改动文件 ESLint。Telegram 和飞书 SDK 共 449 项，桌面 MCP、微信、Telegram、审批与收件箱等共 837 项。前五个平台通过内存 MCP 传输和模拟平台核验目标发现、幂等、换绑或断开拒发，另测飞书跨群回复拦截。第五批加入 Discord SDK 272 项、桌面 50 项合成验证。没有向真实 IM 发消息，平台端收件、文件权限与真实账号联调仍待验收。

## 复验步骤

使用 Node 22 和 pnpm 10，在桌面分支根目录执行。两仓都要已按锁文件安装依赖，云仓只作为只读测试源。变量必须指向上述云提交或确认兼容的工作树。命令不会读取服务部署配置。

```sh
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/peer-inbox/ src/main/account-preferences/ src/renderer/features/peer-inbox/ \
  src/main/maker-host/__tests__/outboundFetch.test.ts \
  src/main/im/shared/__tests__/{channelToolPolicy,channelGuestToolPolicy}.test.ts \
  src/main/mcp-integrations/__tests__/imOutboundCaller.test.ts \
  src/main/maker-ipc/__tests__/{agent-input-coordinator,makerSendTransaction,silentStopContinuationBinding}.test.ts \
  src/main/__tests__/{mobileClientPromptNote,mobileClientPromptNote.contract}.test.ts \
  src/main/hook-control/__tests__/session-runner.test.ts
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/peer-inbox/ src/renderer/features/peer-inbox/ \
  src/renderer/components/sidebar/__tests__/Sidebar.lazy-feature-content.test.tsx \
  src/main/maker-ipc/__tests__/agent-input-coordinator.test.ts src/main/account-preferences/ \
  src/renderer/components/chat/__tests__/MessageSourceLabels.test.tsx \
  src/main/security/__tests__/trustedAppRenderer.test.ts
pnpm --filter @cindy/maker-shared exec vitest run --minWorkers=1 --maxWorkers=1 src/__tests__/messageSource.test.ts
OLUME_CLOUD_SOURCE="$HOME/Documents/OLume-cloud" pnpm exec vitest run \
  --config docs/olume/peer-inbox-v192/vitest.config.mjs
```

桌面专项与联验脚本分开做类型检查，均已通过。两仓的 `@cindy/auth-client` 同名同版但本地类型有差异。把两仓源码混进同一个 TypeScript 项目时，编译器会在桌面登录模块报出 `nativeAccountPassword`、`nativeGatewayPassword` 等缺失。保留各自的包解析范围，不能改登录合同或关掉类型校验来压住错误。

## 仍需成组接通

1. 业务入口还未开放。云仓 `services/bot-worker.ts` 仅当 `port === 0 && peerInbox === true` 才能开启。正式 Worker、账户授权桥、备份恢复和发布回退需由云端维护者验收。个人联系人已联验，组织同事检索会返回 `ORGANIZATION_REQUIRED`。国际配置中的 `chatApiBaseUrl` 为空，不能把这个区域计入通过范围。
2. 桌面基线没有 `apps/host`。正式启动尚未提供 `RegisterMakerIpcOptions.peerInbox`。宿主需提供 `defaultRoute`、`createId`、`taskTitle`、`createTask`、`discardTask`，并在云能力、访客审批和个人发信工具均就绪时由 `authorizedAccountScope()` 返回本次登录的所有者范围，否则返回 null。`subscribe()` 需接入授权变化、重连及收件箱变更事件。任一端口缺失都不启用。已有适配器只创建一个 holder，禁止重复创建。
3. 目前仅接入桌面现有 `turnPermissionPolicy`。上游 `telegramQuestionReply` 的临时权限切换、共享渠道任务索引隔离、跨渠道访客上下文和完整 IM 出站服务尚未并入。本轮没有更改全局审批设置。桌面个人发信已注册，正式授权前仍需逐引擎确认审批和调用上下文，尤其要核对共享桥的工具列表在授权切换后的刷新。官方出站桥和协议已接入桌面。个人出站已有六个平台的适配代码。Discord 频道授权设置与群入站链仍待完成，具体范围见上文。官方企微未提供可用的主动发送绑定。
4. 补齐真实 WebSocket 事件与离线补扫后，以两台隔离桌面验证手动领取、访客审批、取消、重启、撤权、发信回复、联系人新建与任务返回。核对跨进程恢复不会重复执行旧领取，验证前保持正式入口关闭。
