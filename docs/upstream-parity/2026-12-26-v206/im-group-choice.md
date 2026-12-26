# 飞书与企微个人机器人群提问权限

本批从桌面 `bb531325e924b293e7ebe4b2fde4fec5e63c26dd` 接续，固定对照上游 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，沿用根目录许可证、版权与来源说明。**已连接的个人飞书、Lark 和企微机器人可在桌面设置中切换回复方式。群设置支持查看已知群和撤销已有成员授权。飞书独立任务可按群设置话题视频。个人通道仍只接收绑定用户的提问。**

## 第一批，目标选择与准入

- 直接引入 #12576、#22354、#22387、#23524 对应的 `personalChannelCore`、`personalChannelStore`、`chatLanes`、`chatSources`、`chatSettingsStore`、`guestGate` 及配套类型和原测。个人通道选择按当前账号落盘，读改写使用上游 SQLite 事务锁和原子替换。选择 BOT 时在档案锁内复核可用状态和账号，写入前再次核对。飞书目标改变会更新卡片代次。
- 群提问默认只允许绑定用户。飞书、企微存储按账号和平台分开，默认回复与每个 BOT 分开，再按群区分。采用上游连续提问规则，默认第十次回答后暂停，可按群调整或不限，绑定用户再次发言可恢复。独立 BOT 的接入逻辑未改。
- 桌面原有的全局 IM 默认模型类型只含三个内置引擎。此处仅在按群配置中保留上游插件引擎标识、供应商和推理档校验，未修改已有通道的选模逻辑。
- 原始准入层在同一进程里切换账号会继承相同通道和群的计数，且当回复目标文件损坏时会沿用默认回复的许可。飞书和企微分别复现，两类共四项先失败。现按账号代次隔离连续计数，在切号期间拒绝成员准入，读取异常不再借用默认授权，旧账号未完成的名单初始化不能写入新账号。

### 本地验收

在独立临时目录运行桌面 Vitest。原测 10 项通过。补充双账号、相同连接及 BOT 标识、切换回复人、未授权私聊、撤权、选项文件损坏、跨连接争锁、迟到清理和写入前切号。合并相邻的 BOT 选路和权限回归，5 文件 60 项通过。测试命令在 `apps/desktop` 运行。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/im/shared/__tests__/{personalChannelCore,guestGate,turnRunnerCompanionRouting,permissionModeControl,channelGuestToolPolicy}.test.ts
```

最初 TypeScript 载入整个桌面项目时达到 Node 默认堆上限。改用桌面 tsconfig、声明及本批 10 个文件为检查入口，按实际依赖解析，语法和语义诊断均通过。未运行整仓、Electron、线上服务或真实 IM。

## 第二批，群设置服务与本地调用

从第一批 `8b90a8804c76f8301d70200cc95ac40d0bdc2504` 接续。复用同一基线的 `chatSettingsService`、`chatOverrides`、`imProjectPorts`、`projectToken`、侧栏目录读取逻辑与两组 IPC 处理器。沿用桌面现有账号、窗口登记、BOT 档案锁、SQLite、审批与工作目录规范。未接入真实传输或主程序启动。

- `registerPersonalChannelIpc` 要求调用者提供切换回复目标的方法。测试使用合成连接，只有档案处于可用状态的 BOT 才能接手，切换前和实际写入时重新验证调用方。只有可信顶层应用窗口收到变更通知。飞书和企微以外的个人平台、独立 Host 模式均未开放该入口。
- `registerImChatSettingsIpc` 处理上游列出群、保存设置、恢复成员提问三个请求。按主进程实际返回的群列表校验当前窗口、账号、平台、连接、回复目标和成员许可。回复目标改变后要重新读取列表。其他窗口已撤权时，旧页面不能直接把授权写回。保存时在档案锁内重新查 BOT 状态，已归档或暂停的 BOT 不接受新授权。群由 BOT 接管时不能借此修改默认目标的项目与模型，审批只能跟随或收紧。
- 项目来源复用侧栏账号库里的最近项目、别名与隐藏状态。群设置只按已列出且当前可见的项目令牌保存，不回退到普通工作目录。新增的 `projectsOnly` 与 `all` 仅在显式传入时生效。旧 `/ctr` 入口沿用原有排序与 19 项上限。
- 飞书名单缓存增加账号代次和连接对象校验，已切号的旧分页请求不能覆盖新名单。原测使用内存 SQLite，保留上游 20 个案例并适配本地主进程依赖。合成复现并修复四个在途异常，涉及飞书旧名单返回、企微换账号、同标识连接替换和并发撤权。另在两种平台分别复现旧窗口重开已撤销授权、BOT 已归档仍保存授权，修正后全部通过。

### 验收与边界

用模拟的 Electron 事件和连接调用真实处理器，运行窗口来源判定、本地数据库查询、临时目录读写、目标选择、成员准入、暂停与恢复。项目测试使用 24 个目录，隐藏 1 个后可以访问剩余 23 个，隐藏之前列出的项目后再保存会拒绝。桌面 9 个文件共 100 项通过，14 个修改文件按桌面 tsconfig 定向类型检查通过。未运行整仓、Electron、真实账号、真实 IM 或生产服务。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/im/shared/__tests__/{chatSettingsService,imSettingsIpc,guestGate,personalChannelCore,turnRunnerCompanionRouting,permissionModeControl,channelGuestToolPolicy}.test.ts \
  src/main/__tests__/controlProjects.test.ts src/main/mcp-integrations/__tests__/imOutboundPersonal.test.ts
```

## 第三批 · 个人连接与授权撤回

基于 `6fdbb70138`，复用上游 v0.1.206 的 `switchPersonalBotReplyTarget`、飞书群目录、企微群窗口、解除连接处理和两项切换原测。上游按所有平台和独立 Host 拆分的接管运行时与当前桌面不同。本批沿用现有个人连接凭据、接管互斥与账号生命周期，只在个人飞书和企微接入。

- 组合入口为 `im/chatSourcesWiring.ts` 的 `registerPersonalImSettingsIpc()` 和 `registerPersonalImChatSources({ feishuIm, wecomIm })`。前者注册已有可信处理器，后者在当前账号代次挂载两个实例，并返回卸载函数。旧实例晚到的卸载与查询不会影响新实例。
- 飞书通过当前应用的 `GET /open-apis/im/v1/chats` 读取群目录。企微只看本账号、当前个人机器人对应的 `wecom-personal:<botId>` 本地群窗口，另保留原有本地会话回退，不声称能列出企微所有群。
- 切换期间复核原账号代次、当前传输层、配置标识、已移交状态和活跃任务。飞书暂停时会清空内存 appId，切换中仅原来源可沿用刚核对的标识。未提供活跃任务检测时拒绝切换。
- 沿 `im/host.ts` 的个人连接设置、断开和扫码成功事件接入清理，成功接管后也使用同一清理逻辑。明确移除或换身份后，撤销旧连接默认目标、当前目标和现有 BOT 档案对应的成员提问许可。保留模型、项目与审批设置，普通同身份重连保持授权。原存储使用不可反查的目标键，早已物理删除且不再被选中的档案无法从现有键还原，后续要在删除档案前撤销相应配置。
- 先复现了同一窗口慢查询覆盖较新名单、A → B → A 后旧窗口仍可写入、注册完成前新连接提前读到名单，再验证修复。测试还覆盖切号、同号重新登录、传输暂停后出现任务、同名连接替换、在途断开、撤销后重绑、同身份重连及其他连接许可不变。

### 本批验收

在 `apps/desktop` 内使用隔离临时目录、内存 SQLite、合成 IM 和模拟的 Electron 事件调用真实设置处理器。12 个测试文件合计 156 项通过。对变更的 13 个桌面文件运行 TypeScript 定向检查和 ESLint 均通过。未启动 Electron，未连接真实账号、IM 或生产服务。主线总注册、preload、界面、接收侧和任务执行仍未在本批启用。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/im/shared/__tests__/{botImConnectionRuntime,chatSettingsService,imSettingsIpc,guestGate,personalChannelCore,turnRunnerCompanionRouting,permissionModeControl,channelGuestToolPolicy}.test.ts \
  src/main/im/__tests__/{accountBoundary,connectionLifecycle}.test.ts \
  src/main/__tests__/controlProjects.test.ts src/main/mcp-integrations/__tests__/imOutboundPersonal.test.ts
```

## 第四批 · 主进程启动、回复路由和退出

合并 `4229cf6964` 与 `54ead410ba`。对照上游 v0.1.206 的 `im/index.ts`、飞书与企微编排入口、适配器和原回归测试，保留桌面现有串行连接生命周期、账号代次、群消息确认策略和企微 PDF 文件权限。

- `bootstrap-electron.ts` 调用的 `registerBotImConnectionIpc()` 注册个人设置处理器。账号数据库就绪后，`startImConnection()` 挂载当次账号的群来源。退出和启动失败会撤掉来源，退出后才完成的预加载不能恢复连接。复现并修复了初始化期间账号先改变、停机信号迟到时旧来源仍被保留的问题。
- `startImOrchestrators()` 给个人飞书和企微传入动态回复目标。每次读取先核对来源和连接标识，防止旧请求落到新账号没有配置 BOT 时的默认会话。已验证从默认会话切到 BOT 主任务、群专线、另一 BOT 及解除选择。独立 BOT 沿用固定目标，飞书个人群保留原有确认策略，企微旧 PDF 授权在目标不同或账号失效时不可用。
- 启动未完成、实例不符和缺少忙闲检查时拒绝切换。调用实际 `turnRunner.runAgentTurn()` 等待合成任务查询时，`hasActiveWork()` 阻止切换。查询失败后释放忙状态。暂停期间登出会拒绝旧请求，不再拉起已停的传输。

### 本批验收

在 `apps/desktop` 下运行以下 17 个测试文件，234 项通过。新增 10 项启动编排测试和两项适配器测试，对 11 个变更的 TypeScript 文件定向检查与 ESLint 通过。使用临时账号目录、内存 SQLite、模拟的 Electron 事件、IM 传输和任务数据，走真实桌面编排、设置处理器及路由。未运行整仓、Electron、真实账号、IM 或付费模型，未实测 SDK 热切后实际收发。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/im/shared/__tests__/{personalImBootstrap,botImConnectionRuntime,chatSettingsService,imSettingsIpc,guestGate,personalChannelCore,turnRunnerCompanionRouting,permissionModeControl,channelGuestToolPolicy}.test.ts \
  src/main/im/__tests__/{startupDefaultRouteBackfill,accountBoundary,connectionLifecycle}.test.ts \
  src/main/im/feishu/__tests__/feishuAdapter.test.ts src/main/im/wecom/__tests__/{adapter,pdfDelivery}.test.ts \
  src/main/__tests__/controlProjects.test.ts src/main/mcp-integrations/__tests__/imOutboundPersonal.test.ts
```

## 第五批 · 已连接的个人机器人切换回复方式

基于 `0770d895ff`，从上游 v0.1.206 移入 `ImReplyTargetField`、个人回复目标 IPC 的三项桥接、搜索词和配套类型。上游的多应用设置页面还依赖其他平台、项目与群配置。本批保留桌面已有设置卡片，把选择器嵌入已接通的个人飞书、Lark 和企微入口。

- 打开「设置 → IM 机器人 → 个人」并展开已连接的「飞书 / Lark 机器人」或「企业微信智能机器人」，在「回复方式」选择独立任务或现有 BOT。菜单可新建 BOT，超过 8 个可用 BOT 时可按名称和描述搜索。选中 BOT 后，原对话默认设置让位给该 BOT 的记忆与设置入口。切回独立任务后恢复原配置入口。
- 桥接只投影平台和目标标识。旧 preload、独立 Host 和未连接的机器人不显示选择器。读取失败可重试，目标已移除或停用时可另选。排队或执行中保留原目标，并提示稍后切换。
- 复现了企微暂停传输触发 `idle` 后，重启失败的提示被旧请求清理逻辑丢弃。现切换中的请求跨过同一连接的暂时离线，切号或卸载仍会丢弃旧结果。较迟的首次读取或写回不能覆盖较新的跨窗口通知。除忙碌拒绝外，写入失败后仍在线时会重读主进程记录，避免已经保存但重启失败时显示错误目标。
- 未添加群成员提问、项目选择或其他平台的设置入口。真实飞书 SDK 重新连接由独立专项验证。

### 本批验收

- 10 个文件 104 项通过。复用上游 `WecomBotSection.test.tsx` 收起展开保留通知草稿用例，对本地真实卡片补充切换、搜索、中文输入法、忙碌、目标丢失、切号、订阅释放和重启失败测试。单独提取并执行 preload 的三个方法，核对 IPC 参数、订阅过滤与解绑。主进程沿用第四批的编排测试，三层均使用合成数据。
- 对 9 个 TypeScript 文件按桌面 tsconfig 定向检查通过。`pnpm check:i18n` 与 `pnpm check:i18n-glossary` 均通过，保留脚本警告。ESLint 仅报告 `shared/botImConnection.ts` 原有的 `isPluginImExternalId` 控制字符正则。以父提交原文件重新运行相同检查，命中同一规则 `no-control-regex`，未改外部插件 ID 校验。
- 运行 `pnpm ui:check --changed=0770d895ff --case settings-search --theme all --engine chromium`，已有页面未覆盖个人机器人卡片。补用独立临时入口，挂载真实卡片、下拉菜单、翻译和主题。中文明暗两套界面分别在 460×920 和 720×880 覆盖飞书、企微、目标不可用、读取失败及长列表搜索，另在 520×880 覆盖繁中、英文、日文、韩文两类错误与双主题，合计 36 个 Chromium 场景通过通用检查。检查截图后去掉重复分隔线，并加深选择器说明文字的对比度。
- 未启动 Electron，未接入真实 IM、账号、网络或模型，未在真实客户端创建 BOT 或发消息。整仓类型和打包由主线统一验证。

在 `apps/desktop` 内复跑定向测试。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/preload/__tests__/personalReplyTarget.test.ts \
  src/renderer/components/settings/__tests__/{ImReplyTargetField,ImBotSection,WechatBotSection,settingsSearchNavigation}.test.tsx \
  src/renderer/components/settings/__tests__/settingsSearchCatalog.test.ts \
  src/renderer/features/bots/__tests__/botChannelsPage.test.tsx \
  src/main/im/shared/__tests__/{personalImBootstrap,imSettingsIpc,personalChannelCore}.test.ts
```

## 第六批 · 个人群列表、话题视频和撤销成员授权

基于 `200b606e16064cfa8615710fdeb5985233bea2af`。沿用上游 `ac1bb38cef` 的 `maker-ipc/channels.ts` 三个频道名、`imChatSettingsList` 和 `imChatSettingsSet`、`ImChatSettingsCard` 的群列表与搜索、折叠行、话题视频控件及原测试。保留原有桌面设置布局。当前支持的控件只依赖群摘要，列表调用使用上游 `summary: true`，不触发无关的项目模型解析。

- 桌面「设置 → IM 机器人 → 个人」展开已连接的飞书 / Lark 或企业微信。回复目标读取成功后显示「群聊」。飞书优先读取平台列表，权限不足时提示并保留已知群。企微列出已知群。单独设置过的群靠前，初次最多展示 20 个，搜索覆盖完整列表。设置搜索「飞书话题视频」可定位群设置，原有 Lark 搜索优先级保留。
- 飞书独立任务需由主进程对这个群返回视频开关。开启后，回复群话题中的视频并 @ 机器人时优先附上视频。单独发视频不触发任务。接收依赖集成线 `d40295d48d` 的 SDK 和 `feishu/adapter.ts`。本次仅改设置链，未改接收规则。企微、BOT 回复、私聊和不支持该项的旧端不显示开关。
- 只允许撤销已经保存的成员授权，未保存的群显示仅限绑定人。预加载桥只转交这项撤销或飞书话题视频单项变更，不透传权限、项目或成员授权等额外字段。主进程沿用同窗口、当前账号、绑定连接、回复目标与群列表核验。未暴露恢复接口或成员提问开启入口。
- 复现两个设置窗口先后修改同群视频选择时，第二个窗口可用旧列表覆盖第一个窗口的变更。增加写前版本值比对，过期请求需要刷新。视频状态检查只约束视频写入，不阻塞已有成员授权的撤销。切换回复目标时卸载旧列表，忙碌拒绝后重读原目标。切号后旧列表和保存结果不再覆盖新状态。

### 本批验收

- 临时 SQLite、主进程真实 IPC 处理器、提取执行的 preload 方法与渲染器合成入口，共 13 文件 143 项通过。包含旧列表覆盖问题的先失败后通过用例，并覆盖响应较慢、重读前不可写、切换账号和 BOT、目标忙碌时拒绝与重读、撤销、旧端和专窗。对本次 13 个 TS/TSX 文件按桌面 tsconfig 运行语法、语义检查和 ESLint，均通过。五语 14,848 个键一致，术语检查无新增违规，保留仓内既有告警。
- `pnpm ui:check --changed=200b606e16 --case settings-search --theme all --engine chromium` 已运行。该用例未覆盖个人卡片，补用独立入口挂载真实飞书、企微设置与群卡。简中浅色和深色、460×920 与 720×880，分别预览两平台、群列表权限不足、视频开关及长列表，共 20 个画面。未启动 Electron，未连接真实 IM、账号或线上服务，其他四种语言未逐屏实测。整仓和正式包由集成线验收。

在 `apps/desktop` 内复跑以下合成测试。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/preload/__tests__/{imChatSettings,personalReplyTarget}.test.ts \
  src/renderer/components/settings/__tests__/{ImChatSettingsSection,ImReplyTargetField,ImBotSection,WechatBotSection,settingsSearchNavigation}.test.tsx \
  src/renderer/components/settings/__tests__/settingsSearchCatalog.test.ts \
  src/renderer/features/bots/__tests__/botChannelsPage.test.tsx \
  src/main/im/shared/__tests__/{chatSettingsService,personalImBootstrap,imSettingsIpc,personalChannelCore}.test.ts
```

## 第七批 · 群消息的发言人核验、排队和撤权

基于 `519cd80570`，对照 `ac1bb38cef`。重新核对 #12576（`b3d301ab8e`）的群准入与命令顺序、#22354（`c23a7cfff9`）的回复目标与群权限、#22387（`03e0800969`）的切换互斥和 #23524（`d899f4d722`）的连续提问规则。复用 `guestGate`、原有群设置和访客记忆确认逻辑，并移入 `messageHandler`、`turnRunner` 的成员准入、排队上限与策略保留。

- 个人飞书与企微的 `wire*Orchestrator` 把账号对应的消息来源交给 `createMessageHandler`。进入队列前核对连接、发言人、群标识及绑定人。绑定人指令照常执行。个人连接没有注入成员准入回调，已有配置也不能自动打开成员收信。独立 BOT 连接不使用此入口。
- 仅合成测试注入成员回调。没有传输授权、跨群、跨账号、错误回复目标、命令、无访客策略都会被拒绝。成员跳过桌面的 `/ctr` 接管，不提前写入用户消息。队列按上游为每个会话保留最多 5 个待处理成员请求，绑定人与其他群单独处理。撤权发生在读取上下文、等待队列或启动模型期间时，原请求失效。原授权撤销再恢复也不会令旧请求复活，授权代次只在内存中记录。
- 企业微信沿用 SDK 按原始事件对象维护的 PDF 发送凭据。回复方式切走后再切回，旧凭据仍然失效。飞书把当次授权校验交给上下文读取。按 `c7764cab08` 的 `groupHistoryAccessFor` 源码核对了按消息 ID 回读前、中、后的 `event.assertCurrent` 调用。该提交不在此候选基点，两项合并后仍需一起运行图片回归。
- 目前桌面没有 #23523 的 `executionPolicyBridgeCore` 和共享判定器，企微沿用该改动前上游 `495bbc8373` 的 `im/wecom/permissionPolicy.ts` 原件（Git blob `285f1b8fe30a9026350d4e36df9de30d7e95c298`）。成员即使在完全访问会话也保留强确认，不能把这项前置视作所有执行引擎的临时权限已支持。

### 本批验收

合成 SDK 混入错误绑定人、发言人缺失、错误群或旧连接时，修改前两个渠道各调用 5 次停止任务，修改后仅确证绑定人的 1 次。开发中还复现并修正了复制企微事件造成 PDF 凭据丢失、撤销后再授权使旧输入恢复、失效排队项仍进入 BOT 准备等问题。以上为合成输入，并不证明真实平台会发送这些错误字段。

17 个定向文件共 516 项通过，按桌面 tsconfig 检查 11 个更改文件通过，ESLint 与 `git diff --check` 通过。未运行 Electron、真实 IM、模型或生产账号。可从 `apps/desktop` 在隔离目录中复跑。

```sh
pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/im/shared/__tests__/{personalImBootstrap,guestGate,imSettingsIpc,chatSettingsService,personalChannelCore}.test.ts \
  src/main/im/shared/__tests__/{stopCommandRouting,channelGuestToolPolicy,permissionModeControl,cardActionGroupLaneGuard,earlyUserMessagePersist}.test.ts \
  src/main/im/shared/__tests__/{turnRunnerCompanionRouting,turnRunnerSendOutcome,turnRunnerThreadRouting}.test.ts \
  src/main/im/wecom/__tests__/{adapter,pdfDelivery,textInteractions}.test.ts \
  src/main/im/feishu/__tests__/feishuAdapter.test.ts
```

## 第八批 · 群成员请求的临时权限、审批和撤销

从 `3cd8f7d949` 对照上游 `v0.1.206`（`ac1bb38cef`，Apache-2.0）和 #23523（`d029a07157`）。移入共享执行策略控制器、主进程策略桥、临时权限、BOT 权限变更排队和投递核验，并复用相应原测。旧版工具名只用于内部识别。保留飞书绑定人群聊的额外确认、企微绑定人的文字确认和各自的收件限制。没有在个人连接上开启群成员收信。

- `personalGroupAdmission → messageHandler → turnRunner → Session.send` 只对已核验的成员请求收紧权限。群里选择「每次询问」则沿用该设置，其他情况最多使用自动审批。已有的逐次询问权限不放宽。仅在同一会话、本轮原有权限未被用户改动时恢复。会话在恢复完成前不能接收新一轮。
- `botPermissionDispatch` 检查当前账号、BOT、群或话题专线、任务状态及权限版本。在占用会话和消息写入后分别读取，防止过程中归档或更换专线。桌面、插件和无运行实例的权限写入按照 BOT 依次执行。群成员授权或群权限改变后，即使恢复原值，旧输入也会失效。
- 飞书 SDK 复用上游 `routesOwnerDmCard`。个人成员请求只有在能确认绑定人私聊时才同时展示飞书授权卡。无法确认及企微成员请求只交桌面审批。发卡前丢失绑定、等待审批中撤权时拒绝操作。保留破坏性工具拦截和访客记忆访问确认。桌面当前远程协议无法表达访客记忆策略时沿用全部确认。
- 本地测试使用真实 `Session`、合成 Pi 适配器、内存 SQLite、模拟飞书与企微。修复前完全访问会话不能携带访客策略启动，撤销操作可留下审批占用，消息入库后专线归档仍能调用模型。三组用例在两个渠道都先失败后通过。覆盖切号、错群、错 BOT、排队、用户自行修改权限、模型失败、卡片绑定人丢失等。另修正了测试中发现的失效通知在切号后仍清理旧表情的问题。
- 定向测试去重后 23 个文件 614 项通过，其中桌面 597 项、共享策略 13 项、飞书 SDK 4 项。桌面按现有配置检查 22 个变更文件，`maker-shared` 和 `lizi-im` 分包类型检查均通过。ESLint 对比基线没有新增问题，`register.ts` 与 `pluginWriteAccess.test.ts` 仍有 18 项已有未使用符号。未启用真实 IM、生产账号、模型、Electron 或独立 Host。

从仓库根目录在隔离环境复跑本批测试。

```sh
(cd packages/maker-shared && pnpm exec vitest run src/__tests__/executionPolicy.test.ts)
(cd packages/lizi-im && pnpm exec vitest run src/feishu/__tests__/outboundLane.test.ts \
  -t 'reports a private approval|delivers permission cards|ignores deliverToOwnerDm|does not register deliverToOwnerDm')
(cd apps/desktop && pnpm exec vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/policy/__tests__/executionPolicyBridgeCore.test.ts \
  src/main/maker-ipc/__tests__/{botPermissionDispatch,interactionRouter,pluginWriteAccess,sessionPermissionPersistence}.test.ts \
  src/main/im/shared/__tests__/{personalImBootstrap,guestGate,chatSettingsService,channelToolPolicy,channelGuestToolPolicy}.test.ts \
  src/main/im/shared/__tests__/{permissionModeControl,permissionPresentation,cardActionGroupLaneGuard}.test.ts \
  src/main/im/shared/__tests__/{turnRunnerCompanionRouting,turnRunnerThreadRouting,turnRunnerSendOutcome}.test.ts \
  src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy}.test.ts \
  src/main/im/wecom/__tests__/{adapter,pdfDelivery,textInteractions}.test.ts)
```

## 后续接线

1. 独立 Host、跨端协议、同一 BOT 的其他运行实例权限同步及非个人群入口仍需单独核对。此次未全局替换审批或授权逻辑。继续保留绑定人限制。
2. 在个人飞书和企微的 SDK、主进程及桌面设置联合验证按群许可与暂停恢复，包括飞书 SDK 重启后的状态订阅。齐备后才能开放成员提问、恢复入口，更新 #24726 帮助。恢复前须由同一窗口读取当前列表。
3. 项目模型来源尚待接入。旧桌面的会话默认类型无法直接执行 ACP 路由，当前验证的是配置存取。
