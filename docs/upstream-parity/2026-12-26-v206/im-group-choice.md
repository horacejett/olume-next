# 飞书与企微个人机器人群提问权限

本批从桌面 `bb531325e924b293e7ebe4b2fde4fec5e63c26dd` 接续，固定对照上游 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，沿用根目录许可证、版权与来源说明。**已验证本地设置处理器、回复目标选择与按群授权。主进程启动尚未注册这些入口，真实消息接收与帮助没有变化。**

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

## 后续接线

1. 在主进程注册一次设置处理器，每次激活账号后挂载个人连接的群来源，停机时卸载。个人接管配置应通过 `isBusy` 查询对应通道的 `turnRunner.hasActiveWork()`，缺失时不能推断为空闲。再接原始频道常量、preload 与设置页。保存和恢复前须由同一窗口读取当前列表。还需接上项目模型来源，旧桌面的会话默认类型无法直接执行 ACP 路由，已验证的是其配置存取。
2. 接收侧需成组迁移。个人飞书当前未传每群的 `guests` 回调，个人企微的 `acceptOwner` 只允许绑定用户，群发言人固定标为绑定用户。必须同时迁入企微的 `acceptSender`、发言人身份、授权回复和命令限制，在消息进入任务前、排队后及真实执行前复核原连接、账号、回复目标与群权限。
3. 当前 `turnRunner` 存在 BOT 解析失败回落原通道的路径。访客必须避免发生该回落。还需接入临时权限收紧、会话模式恢复、卡片归属和在途撤权测试。独立 BOT 保持现有入口。联验真实桌面界面与合成通道通过后才更新 #24726 帮助。独立 Host 的权限和配置能力须单独核对。
