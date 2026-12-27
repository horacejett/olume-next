# 飞书、企微个人机器人群提问入口

接续 [上一批群权限记录](./im-group-choice.md) 的后续接线第 2 项。以本地桌面 `f8d93a9286` 为起点，沿用 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 的群提问规则、SDK、设置控件、帮助和原测试。版权和 Apache 2.0 许可见根目录。此轮补全本机个人机器人的授权及恢复入口。**已有群和新群均不会自动获得成员提问权。**

## 操作和边界

1. 本机打开「设置 → IM 机器人」，展开已绑定且在线的「飞书 / Lark 机器人」或「企业微信智能机器人」。在「回复方式」选「使用独立任务」或指定 BOT。
2. 展开「群聊」，在目标群打开「群成员也能提问」。企微未列出该群时，先由绑定人在群里 @ 机器人一次，再刷新。飞书读取群名和群列表的权限与成员提问许可分开。
3. 群成员需明确 @ 机器人，权限最高为自动审批。命令和个人私聊仍归绑定人。群、账号、连接、独立任务和各 BOT 分开授权。切换目标后要核对该目标原有的设置。
4. 默认连续 10 次后暂停成员提问。绑定人在群中 @ 机器人或在已显示暂停的群设置里点「恢复」可继续。上限支持 10、30、50、100 和不限，选择不限须确认。关闭开关可撤权。

## 修复与证据

- 先复现两个平台已授权群连续 11 条提问均未进入任务，以及未授权群恢复返回成功。桌面 `main/im/host.ts` 缺少个人飞书 `guests` 和企微 `admitMember`，且生产准入入口未构造 `guestGate`。现在接通三个入口。SDK 仅检查当前连接和对应群的明确许可，连续计数在任务准入时执行，以便最后一条已获准的任务能结束。保留消息来源、账号切换、排队期间撤权、工具范围和企微原消息身份校验。
- 复用现有列表、保存和恢复 IPC。沿用主进程可信窗口、本机账号、同窗口列表、资料锁和当前回复目标检查。开启、调整和恢复要求连接在线。拒绝重复开启消除暂停、过期列表修改上限、未暂停群恢复。切换 BOT 后旧确认框无法更新新目标。旧 preload 仍可撤权。
- 设置页复用上游群控件与原有组件，适配现有分组及五种语言。按 #24726（`b72cdfbadf`）更新两个帮助主题，保留本机实际的 App ID 设置和回复方式名称，未引入本机尚无的群项目入口。直接测试本机的 `buildHelpPrompt`，两个主题单独路由时新增测试均先失败后通过。生成前后均通过帮助一致性检查，25 个主题仅改这两项的摘要、正文。
- `personalImBootstrap` 在隔离目录用临时 SQLite 和合成事件驱动实际 SDK 工厂接线、主进程处理器及任务路由。拦截模型调用，验证两端均准入 10 条、第 11 条暂停、显式恢复、撤权后重开不恢复旧请求。另在真实任务运行器解析 BOT 会话时撤权，检查在途操作失效。SDK 传输另用夹具验证飞书状态订阅重建、图片、文件和企微语音、PDF 与结束标记。
- 定向 Vitest 共 43 文件 1179 项通过，含桌面 31 文件 673 项、帮助 2 文件 36 项、SDK 10 文件 470 项。改动涉及的 14 个 TS/TSX 文件通过定向语法、语义检查及 ESLint。五语言 14950 个键一致，术语检查无新增违规，语言检查仍有 1420 个警告。Chromium 实际设置组件搭配模拟列表预览飞书开启、企微关闭和暂停三种状态，浅深主题及 460 × 620、720 × 680 两种尺寸共 12 个组合。

```sh
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/im/shared/__tests__/{personalImBootstrap,imSettingsIpc,chatSettingsService,guestGate,personalChannelCore,stopCommandRouting,channelGuestToolPolicy,permissionModeControl,permissionPresentation,cardActionGroupLaneGuard,earlyUserMessagePersist,turnRunnerCompanionRouting,turnRunnerSendOutcome,turnRunnerThreadRouting,turnPdfArtifacts,inboundMediaVerify,groupHistoryImages,inboundFileStaging,localMarkdownImages}.test.ts \
  src/main/im/wecom/__tests__/{adapter,pdfDelivery,textInteractions}.test.ts \
  src/main/im/feishu/__tests__/{feishuAdapter,permissionPolicy,groupContextInjection}.test.ts \
  src/main/maker-ipc/__tests__/{botPermissionDispatch,interactionRouter}.test.ts \
  src/preload/__tests__/imChatSettings.test.ts \
  src/renderer/components/settings/__tests__/{ImChatSettingsSection.test.tsx,ImReplyTargetField.test.tsx,settingsSearchCatalog.test.ts})
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/__tests__/{helpPrompt,helpRouting}.test.ts)
(cd packages/lizi-im && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/feishu/__tests__/{wsClientGroup,wsClientGroupThreadRouting,historyImages,outboundFile,outboundLane,streamingText,feishuOpenerConsume,fileRecoveryLifecycle}.test.ts \
  src/wecom/__tests__/{index,media}.test.ts)
(cd apps/desktop && node scripts/help-kb-guard.mjs && node scripts/check-i18n.mjs && node scripts/check-i18n-glossary.mjs)
```

未启动 Electron、未接入真实 IM 或模型，未做安装包验收。真机应以绑定人与另一名成员在独立测试群复核授权前后、恢复、图片和文件回传。独立 Host 及跨设备同步、BOT 单独绑定的其他连接、群项目与模型选择和 ACP 执行路由仍需另验。
