# 2026-11-02 引用消息链路专项

## 实施前基线

C独立分支 `codex/cloud-quotes`，基于反应候选 `3c528d1e75e7234bfb26d48c243f5b494af911d4`。总控继续串行整合，本批不改根宿主、contract、版本、README/AGENTS。只用合成账户/loopback；真实手机原生已暂缓。

2026-11-02T13:48:05Z 核验 makecindy/cindy：8989 stars、Apache-2.0、pushed_at=13:33:13Z、identity confirmed；GitHub最新正式release与tag v0.1.121仍指向 `727afb1ad6902176e2ec55254154b900c489a998`，固定LICENSE blob已读。星数不用于成熟度评分，私有cindy-server不可读。

## 行为与源码映射（实施前）

| 行为 | 固定上游源码 | 当前服务缺口/采用路径 |
| --- | --- | --- |
| 引用选择/取消/失败保留，主时间线而非Thread | desktop renderer/features/bots/ChatMessageActions、BotGroupChatView、BotGroupQuote；mobile会话引用组件；docs/product-rules/bot-group-chat.md §10 | UI在只读客户端，不更改；服务完整承接既有发送入口 |
| 当前权限读原消息，拒绝跨群/系统/Thread/已删/计划卡 | desktop main/maker-ipc/chatServer.ts quoteSnapshot:1320、messageView:1220；mobile chat/chatServerClient.ts send:567 | 现有scoped GET可复用；新增引用内容接收边界，不能把请求里的作者/摘录当身份或权限 |
| 版本卡片、摘要/附件、旧端fallback与展示优先级 | packages/maker-shared/src/botGroupQuote.ts及完整原测试；botGroupTask.botGroupMessageSummaryText | 复用原纯函数与原测试，适配类型依赖；当前content与state只接受计划card，需补引用 |
| 丢响应/重启不重建快照或接收人 | chatServer postedQuotes/sendJournal/sendMessage；mobile postedQuotes/durable.send | 服务once回执在当前授权之后、业务校验之前；保留冻结请求的重放，不用当前名字产生OPERATION_CONFLICT |
| 伙伴上下文仅低信任数据，引用不授工具权 | chatServer quoteContext/run、withReplyRecipient；bot-group-chat §10 | 显式mentions沿用当前角色授权；引用卡片不得产生owner、角色、guestAccess或额外执行能力 |
| 分工请求与补充消息携带引用 | chatServer planRequest/buildBotGroupQuoteCard；服务plans.create/addNote | 当前计划把所有card都拒绝，需仅排除计划等控制卡片、允许普通引用 |
| 持久/恢复与消息同步 | chatHistory snapshot/changes；原消息内容card合同 | JSON保留引用，现有WS与HTTP恢复复用；旧数据无引用继续读取 |

先运行原引用纯函数测试和移动发送测试，再由原真实消费者暴露服务红灯；实现后验证正常发送、引用伙伴点名、同群授权、嵌套引用、无正文、持久恢复、丢响应重试、撤权、计划/执行链。Thread与附件投递水位仍not-started，不宣称groupDiscussionParity。

## 实施与验证

| 已实施行为 | OLume文件/测试 | 采用方式 |
| --- | --- | --- |
| 引用schema、Unicode截断、摘要/附件、live/snapshot/deleted显示判定 | `services/companion-cloud/upstream/botGroupQuote.ts`及完整15项原测试；quoteTypes.ts仅缩窄UI类型与摘要依赖；LICENSE/SOURCE.md留来源 | adapted-port；所有原引用函数体保留，仅导入边界适配 |
| 保存主时间线引用，不建Thread、不推导权限 | quotes.ts、model.ts content；quotes.test.ts同群目标、跨群/不存在/计划卡拒绝、冒充名字不影响实际author/mentions | adapted-port |
| 当前成员、原请求重试、持久恢复 | model.ts复用当前权限与once回执；state.ts验证引用指向同房间更早消息、完整正文、schema | adapted-port；旧JSON无引用保持原样，损坏引用拒绝启动且不覆盖文件 |
| 分工请求/补充/伙伴交付携带引用 | plans.ts仅排除控制卡，state.ts不把quote计作plan；BDD创建/开始/补充/领取/交付/停止/重启 | adapted-port |
| 真正发送端生成快照、冻结content/mentions、丢响应与重启恢复 | verify-upstream-quotes.ts引入完整原手机client；截取原桌面quoteSnapshot/messageView/quoteContext；quote-interop.test.ts真实HTTP | direct-port消费者/原断言，API与本地Bot映射为合成边界 |

桌面入口核对为 `preload/preload.ts:6419` BotGroupSendInput → `register.ts:13881` BOT_GROUP_SEND可信窗口校验 → 原sendMessage；renderer选择引用只保存messageId/展示草稿，服务端不新增IPC。主请求、计划与普通执行仍由已有lease/取消链处理，引用不推进附件投递水位。

实际互操作：原桌面函数从当前授权GET消息生成伙伴引用与附件摘要；完整原手机client自动加入仍在群内的伙伴作者，真实POST到本服务；模拟服务写入成功但响应丢失后，更名/移除伙伴、重启服务和重建手机client，原durable body重试保持字节等价content/mentions且只产生一条消息。另验证direct引用、跨房间拒绝、嵌套引用不重复摘要、原quoteContext优先已加载原消息。附件实际经过合成HTTP prepare/PUT/seal/伙伴交付，引用只保存摘要，不复制附件或扩大其权限。

引用快照继续是成员提交的低信任内容。恶意快照即使写了“群主/授予owner工具”，保存消息的authorId、执行接收人和角色仍由服务当前身份/mentions决定；访客不能因引用伙伴而执行其owner工具。原quoteContext在读到原消息时使用原文，否则只提供快照数据。没有把显示名字或引用正文当授权依据。

## 命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm exec tsc -p tsconfig.json
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/companion-cloud --maxWorkers=2
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next node --experimental-strip-types services/companion-cloud/verify-upstream-quotes.ts
pnpm exec vitest run --config .codex-audit/quote-upstream.config.mjs --maxWorkers=2
```

- 类型检查通过；22文件/130项通过（原108项、15项移植原引用测试、6项BDD、1项原消费者实际HTTP链）。
- 两项移动原发送断言另行通过：新引用取当前名字/伙伴接收人并拒绝已删原文；丢响应重试不重建已冻结content。断言不改，生成产物只放 `.codex-audit/`。
- 红灯 `.codex-audit/quotes-red.log` 4项服务缺口失败；最终 `.codex-audit/quotes-full.log`。完整回归曾发现未知控制卡错误码被改成400，已恢复旧501合同，未改原断言。
- 取消覆盖带引用的在途执行：stop后heartbeat仍STOP_REQUESTED。缺失/越权、无实质正文、重复引用、错误schema/字段、退出成员、冻结回执冲突、JSON重启/损坏均有服务BDD。
- 无依赖安装；保留来源许可证和原代码注释。Jotai/UI/根版本/锁文件未触及，本服务沿用JSON文件，无本地数据库。

## 保留差异与未验证项

- 服务写入只接受有效 `cindy.quote` revision 1、同房间已存在的更早主时间线消息，并要求单份引用与正文/附件；未知revision或坏schema明确拒绝。上游读取函数仍保留“未知卡片显示fallback”的原行为，但本服务没有开放任意卡片存储。这是intentional-divergence：防止伪造控制卡和未来未支持类型；影响是旧端不能把未知引用版本写入本服务。以后扩展版本须先移植解析/迁移测试，当前回退为保留拒绝，不静默删除引用。
- 后端编辑/删除消息与Thread尚未实现。已删除/Thread/系统原消息的拒绝或显示行为只在原纯函数/原发送测试和原quoteContext合成数据中验证，不能宣称运行了本服务删除接口。跨本地旧消息ID的批量引用导入映射未实现，不重写旧引用目标。
- UI草稿取消/失败恢复/引用定位已阅读原入口，不启动Electron或真实手机，未做界面交互截图。手机原生维护者已暂缓；macOS仅Node服务与真实HTTP消费者实跑，Windows/Linux未实跑；新增纯TS/URL/JSON逻辑无平台Shell/图标/打包资源修改。
- Thread、附件成功投递水位仍not-started；跨区域联合身份仍blocked；外部伙伴chat/tools权限分档仍未实现，groupDiscussionParity不开放。不能称群讨论总能力完成。
- 邀请账户门禁候选 `e7c2cc625` / `ec059c0d3` 在独立分支已交付。本引用分支仍基于反应候选，根应只串行cherry-pick引用增量，不整体覆盖账户门禁或其他专项。
- 回退须停服并保持消息/引用目标/计划一致备份。原旧服务不接受quote卡片快照，不能把忽略新字段的降级称为无损回退。

## CHANGELOG

- 接通引用内容保存、当前房间校验、幂等恢复、计划请求/补充与执行交付。
- 移植原引用纯函数及15项原测试；加入完整手机消费者、桌面原引用函数与原移动发送断言验收。
- code-simplifier复核另行提交，限制在本批适配代码：共用引用校验的状态读取，保留上游函数与原断言。简化后类型检查与22文件/130项再次通过，日志 `.codex-audit/quotes-simplified.log`。
