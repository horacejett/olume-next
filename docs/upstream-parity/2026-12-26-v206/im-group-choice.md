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

## 后续接线

1. 个人群成员提问与恢复入口待实际收信和执行都支持后再开放。恢复前须由同一窗口读取当前列表。还需接上项目模型来源，旧桌面的会话默认类型无法直接执行 ACP 路由，已验证的是其配置存取。
2. 已有企微 SDK 的 `acceptSender` 和发言人身份判定，个人飞书与企微尚未接入按群许可的成员回调。需配套验证飞书 SDK 暂停后重启的状态订阅，再接授权回复和命令限制。在消息进入任务前、排队后及真实执行前复核原连接、账号、回复目标与群权限。
3. 当前 `turnRunner` 已阻止已绑定 BOT 解析失败后回落原通道。开放成员提问前，仍需验证临时权限收紧、会话模式恢复、卡片归属与在途撤权。联验真实桌面界面与合成通道通过后才更新 #24726 帮助。独立 Host 的权限和配置能力须单独核对。
