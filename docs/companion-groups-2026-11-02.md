# 2026-11-02 群聊、成员与伙伴发言源码基线

## 身份与范围

- 工作树 `OLume-cloud-worktrees/companions`，分支 `codex/cloud-group-parity`；起点 `860f986ebdf71234c535e4895e38689976109cc3`，即总控 `dd0a2e66756a0dc7fc829c57aa6628e5bb84f1a3` 加已整合 C 第二批。仅本模块和本专项记录可写；公共 runtime/contract/版本/锁文件由总控管理。
- 正式上游 `makecindy/cindy` v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。2026-11-02 GitHub [latest release](https://github.com/makecindy/cindy/releases/tag/v0.1.121) 再核实，未转 beta。Git ls-remote 此轮 HTTP2 失败，不能称 Git 远端查询成功；本地固定 Git blob 与正式 release 完整 SHA 一致。
- 私有 `xindong/cindy-server@8a61a72c` 未取得源码；公开 `docs/dev-rules/chat-server-feature-parity.md` 指向它，但不能替代服务器源码或运行证据。可直接复用公开客户端/纯规则及原测试；服务边界按公开 wire 合同适配。
- 保留头像 `avatarRetention` 缺省 retain、总控 loopback 三种白名单，以及已有单聊/媒体/租约兼容。旧生产目录、账户和用户数据不写。

## 入口与完整链路

所有路径以下均相对锁定客户端根；源码快照只在忽略目录 `.codex-audit/client-v121/`，不提交大文件。

| 层 | 源码与核对要点 | OLUME 边界 |
| --- | --- | --- |
| Desktop UI / 状态 / IPC | `renderer/features/bots/BotGroupCreateDialog.tsx`、`BotGroupSettingsDrawer.tsx`、`BotGroupChatView.tsx`、`botGroupStore.ts`；`packages/maker-shared/src/botGroupChat.ts` 的服务 DTO；创建只选本机 own bots、群名称40字/最多6伙伴 | 不改客户端/Jotai/原桌面数据；实现原服务路由，不能新增平行概念 API |
| Mobile UI / 状态 | `session/BotGroupCreateSheet.tsx`、`useBotGroupSettingsManagement.ts`、`useBotGroupChat.ts`、`chat/useChatServer.ts`；直连与经 Desktop 两条路径 | `chatServerClient.ts` 原函数通过合成 HTTP 验证；不把函数测试写成真机 |
| Desktop 网络与执行 | `main/maker-ipc/chatServer.ts` 的 createGroup/updateGroup/setMembers/sendMessage/runExecution/settleExecution/claim；原 HTTP、WS、scope游标；共享单聊身份和媒体 | `model.ts` / `realtime.ts` / `objects.ts`，所有 actor 仍来自 CloudAuthenticate owner，读写与租约不能信请求自报归属 |
| Mobile 消费者 | `chat/chatServerClient.ts` groupSettings/manageGroup/send/load/stop；`chatServerSubscription.ts` reset、撤销与重订阅 | 权限错误、修订冲突、游标和输出形状与原消费者一致 |
| 公开原测试 | Desktop `__tests__/chatServer.test.ts`、Parity、Membership、GroupOpen、Threads；Mobile `__tests__/chatServerClient.test.ts`、useBotGroupSettingsManagement；shared `botGroupPresentation.test.ts` | 优先运行/提取原测试，再补服务 BDD；明确 mock/native/数据库边界 |
| 持久化 / 迁移 | `chatServerMigration.ts`、chatLocalHistory/chatSendJournal、shared chat-history；历史作者快照、固定operationId、附件与回执不能因重试重复 | 继续 JSON 原子快照、实例锁；旧 direct v1 加载不受影响；新增群状态需校验与重启证据 |
| 后台 / 取消 / 恢复 | claim 带 accessPolicyVersion/planVersion/directRoomVersion；heartbeat、complete/fail/cancel；成员移除/权限变化要失效已领租约；重新鉴权与 WS 访问撤回 | 更新消息、执行、成员与通知同事务；取消后迟到结果不能落盘 |
| 平台 / 打包 | HTTP消费者原生宿主分别为 Electron、Expo；服务现有 Node22打包，无新原生依赖 | macOS合成HTTP/WS；不启动桌面/手机；Windows/Linux静态兼容检查与未实测项分列 |

## 实施前行为矩阵

| 行为 / 原入口 | 源码证据 | 当前状态 |
| --- | --- | --- |
| 建群、按选择顺序加入 own bots；列表/快照/成员 | desktop chatServer createGroup；mobile list/snapshot/members | not-started |
| 名称、简介、responseMode、speakingMode、organizerId 修订 CAS | desktop updateGroup/manage；mobile manageGroup | not-started |
| 邀请/移除/角色/退出，X-Chat-Actor 当前角色复核 | desktop setMembers/manage；mobile manageGroup/leave，shared chatGroupMembership | not-started |
| 群消息与 @ 顺序、附件、群专线执行、complete产生回复、NO_REPLY | desktop sendMessage/runExecution/settleExecution；mobile send/stop | not-started |
| 移除成员后 HTTP/媒体/WS/租约立即失权 | desktop Membership/GroupOpen 原测试、chatAccessLost | not-started |
| 单聊兼容、跨owner拒绝、会话撤销、重启/幂等、取消/迟到完成 | 既有服务边界 + 原 claim / execution 更新 | not-started |
| 单发言者 talk 队列、work 分工卡、5人后手动继续、补充/重做、权限分档 | product-rules/bot-group-chat §4.0/7；chatServer planView/actPlan + mobile plans | not-started |
| 旧服务器 auto/sequential 三圈10条、deferExecution/continue/cancel-planning | bot-group-chat §4.1–4.4、chat-server-feature-parity；不可将单圈实现冒充完整发言编排 | not-started |
| 跨账户邀请链接/真人加入、公开可信成员事件 | chatServerInvitations/Membership；成员事件需要 origin=system 与原 trigger 栅栏 | not-started |
| 解散、个人隐藏、Thread/引用/反应、历史导入 | chatServer相关原测试；能力位必须逐项完成后才打开 | not-started |

尚未实施，不宣称群聊完成。尤其不能返回 `groupSingleSpeaker` 或 `groupDiscussionParity` 能力位来绕过未实现的卡片、调度、暂停与恢复；缺口要保留具体状态。未知跨账户权限不得退化为 ownerId 自报或全局 actor 查询。

## 上游运行记录（持续补充）

首次尝试直接在当前根运行忽略目录中的原 shared 测试，被服务 vitest include 范围排除，未执行测试；这不是测试通过。后续使用独立临时配置，保留原断言并记录实际结果。没有安装依赖或访问真实凭据。

## 本批交付与最终矩阵

以上为实施前记录；本节覆盖其最终状态。**群聊整体仍为部分完成。** 本批仅交付同一账户的真人群主与最多六位自有伙伴、主时间线及旧服务器轮次合同。服务端实现是 `adapted-port`（公开客户端 wire/行为适配），不是私有服务器源码移植；测试从固定 Git blob 直接加载的原客户端函数及纯规则测试为 `direct-port` 验证材料。

| 行为 | 上游源码 → 本服务实现/测试 | 最终状态 |
| --- | --- | --- |
| 建群、选择顺序、列表/快照/成员、旧 direct 快照兼容 | Desktop `chatServer.ts:3049` createGroup、Mobile `chatServerClient.ts` list/groupSettings → `groups.ts`、`model.ts`、`state.ts`；groups / group-interop | adapted-port，同 owner 范围 |
| 群设置修订 CAS、名称/背景、响应与发言模式、负责人 | Desktop `chatServer.ts:3081` updateGroup、`:2652` 管理 schema；Mobile `:335` manageGroup → groups.updateGroup；原 Desktop/Mobile 入口和修订冲突/重放测试 | adapted-port |
| 邀请/移除、角色、ban/unban、伙伴自行离开、归档/恢复 | Desktop `:3230` setMembers、shared `botGroupChat.ts:824` 管理 DTO、产品规则「群归档与找回」 → groups.changeGroupMember / requireGroupManager；原 setMembers 移除/重新加入，BDD 管理员归档、封禁/解禁/离开/群主不能离开 | adapted-port，同 owner 范围；真人转让/离开缺口见下 |
| 发言、接收人顺序、NO_REPLY、原执行交付 | Mobile `chatServerClient.ts:567` send、Desktop `chatServer.ts:2404` claim / `:1813` updateExecution / `:1979` settle → model / groupRounds；原 Mobile 发言 + Desktop heartbeat/complete + Mobile load/stop | adapted-port，文本与 sealed media；卡片/子任务发帖未完成 |
| 首圈并行、定向串行、第二圈起轮转、三圈十条、单伙伴一圈、整圈静默结束、手动继续 | `bot-group-chat.md` §4.1–4.4、Desktop settle 的 continueDiscussion → groupRounds；正常/失败/NO_REPLY/额度/上下文/重启/手动继续 BDD | adapted-port，旧协议范围；@所有人差异见下 |
| deferExecution 两分钟回退、continue、cancel-planning、插话取消、停止和迟到结果 | Desktop send/decision 及原更新函数 → model / groupRounds；延期重启、取消不复活、超时不自动重跑、原 Mobile stop 后迟到完成拒绝 | adapted-port |
| 成员移除/降权、停用、换主力时撤回运行资格 | Desktop Membership/GroupOpen、Mobile manageGroup 当前角色注释、原 claim/update → groups / model；旧管理请求重放403、旧 claim 重放403、旧 complete 拒绝、换主力后下一圈仍可领取 | adapted-port；角色修改保守撤租见差异 |
| 群附件 metadata 与短时下载票据撤权 | 原 chatServerMedia / Mobile media + 本轮成员合同 → objects/index/model；移除后旧 GET 票据403，主人仍可读取，其他 owner404 | adapted-port；既有 Range/HEAD/ETag/取消行为保留 |
| 身份/会话、WS、幂等与持久化 | 原 chatServerSubscription + CloudAuthenticate → realtime/model/store；跨 owner scope_error、撤销后 socket关闭、重启恢复、损坏快照拒绝且不覆盖、空轮询字节和mtime不变 | adapted-port；WS 是真人账户连接，不伪造 acting-bot WS |
| 单发言 talk 卡、work 分工、5人后等待、补充/重做/计划恢复 | 产品规则 §4.0/7，Desktop planView/actPlan、Mobile plans → POST plans 尚未支持 | not-started；GET plans 返回真实空集；能力位未开启 |
| 跨账户/跨区域邀请、真人加入/转让、访客权限分档、可信系统入群事件 | chatServerInvitations/Membership、member.joined trigger | not-started；绝不接受自报 owner 或全局 actor 查找 |
| 解散、个人隐藏、Thread/引用/反应、群历史导入、子任务卡与伙伴主动发帖 | 对应原客户端入口 | not-started；未知写入501，群 `/messages` 仅真人源消息，伙伴交付须原 execution complete |
| 私有后端直接移植 | `xindong/cindy-server@8a61a72c` | blocked：源码不可取得，不能写成 direct-port |

`GET /me` 仍只声明既有 `companionHome` / `directRoomClaim`，没有 `groupSingleSpeaker`、`groupDiscussionParity`、成员入群触发、解散或隐藏能力。代码可供总控整合，不表示正式客户端群聊全部可用，也不表示已向公网部署。

## 明确保留的分歧与回退

1. **intentional-divergence：同 owner、六伙伴范围。** 身份库暂时按 owner 分区，只有一位真人群主；跨 owner 参与者查不到，真人群主不能退出。原因是跨账户授权/邀请未交付，影响多人协作。回退为保持该入口不对正式客户端切源；后续先实现可信邀请和共享成员模型，再扩大范围，不做请求自报 owner 的兼容旁路。
2. **intentional-divergence：JSON 快照、单实例与既有配额。** 沿用本服务本地 JSON/原子事务/实例锁，不复制上游客户端 SQLite。消息、轮次、租约、已读与回执一起落盘，旧 direct v1 可加载。空 claim 不写快照或记录回执，心跳不记录幂等回执；仍受 owner 8 MiB、全文件64 MiB、回执20000上限。回退需恢复上线前快照，不能让不认识 group 的旧 binary 读新群数据。
3. **intentional-divergence：角色变化保守撤销旧 access revision。** admin/member 变更也递增成员访问修订并取消旧执行；避免旧授权恢复。影响是即使角色升级也可能结束正在运行的回答；后续获得上游后端 accessRevision 语义后再缩小撤销范围。成员被移除后旧管理/领取回执不能绕过当前角色；用户会话仍由宿主每次验证。
4. **intentional-divergence：未声明新讨论协议的 @所有人。** v121 无 `groupDiscussionParity` 时把 @所有人展开成 actor IDs，不发 `mentionsAll`；服务无法可靠区分“逐个点名全部伙伴”和“@所有人”，按显式接收人顺序串行。不猜测该标记；新能力完整后才能开启并修复首圈并行。只点名真人绝不扩展为唤醒伙伴（产品规则分享至主群的不变量）。
5. **intentional-divergence：维护由请求驱动。** 延期与租约到期在 claim/相关写入时推进；没有新增独立 timer。无人轮询时不会执行模型，GET 可能暂时显示旧状态；下一次宿主领取会恢复。保留这一限制，不将合成时钟推进称后台计时器验收。
6. 群消息仍沿用本服务既有文本/媒体尺寸限制；没有开放卡片/引用/Thread，也没有返回伪成功。停用伙伴会取消执行，但保留成员和历史档案，未伪造 `origin=system` 入群/退出消息。未知或不支持的字段/操作不能声称已对齐。

## 验证与修复记录

环境：macOS、Node 22、pnpm 10.33.2；只用临时数据目录、合成账户/时钟、真实 loopback HTTP/WS。没有安装依赖、启动 Electron/手机、调用真实模型/ASR/IM、读取凭据或改旧生产。

```sh
# 在本专项工作树；PATH 含既有 Node 22 / pnpm 工具目录
pnpm exec vitest run --config .codex-audit/group-upstream.config.mjs --maxWorkers=2
pnpm exec tsc -p tsconfig.json
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 上游 shared 原文件 `botGroupPresentation.test.ts` / `botGroupQuote.test.ts`：**2文件85项通过**；原断言未改。它们证明展示与引用规则可运行，不证明尚未实现的服务引用接口。日志 `.codex-audit/group-upstream-tests.log`。
- 本轮服务全量：最终结果见下方验收行；范围包含既有 direct、媒体、头像生命周期、HTTP Range、认证边界及新 groups/group-interop。日志 `.codex-audit/groups-regression.log`。
- 原桌面闭包中 createGroup/updateGroup/setMembers/managementActor/claim/updateExecution，以及 `id` / `groupInput` schema 从固定 commit 逐字提取；完整 Mobile createChatServerClient 经 pinnedClient 读取同一 Git tree。测试只注入传输、合成身份和本机登记/偏好/通知空操作，不改函数内部请求，不代表完整 Electron 执行器或 UI 已跑通。关键动作经实际服务端口传送。
- 初次回归旧断言将 group 期待为501，与新功能冲突；改测未知 channel 类型501，群成功路径由新测试覆盖。随后两项新增测试的断言修正：执行列表包含另一位伙伴，改为按目标ID匹配；跨 owner WS 沿用既有 `PERMISSION_DENIED`，HTTP仍404。没有为了通过测试放宽权限。
- 审查修复：只@真人不能扩大接收人；管理员降权后的回执重放重新鉴权；空 claim 不写盘；主力切换导致末位失败后推进下一圈；归档允许群主和管理员，与公开规则一致；公开 room DTO 不暴露内部 rounds/reads。
- 既有 `avatarRetention=retain` 和 localhost/127.0.0.1/[::1] 显式 loopback 白名单未改。未改根版本/锁文件/runtime/公共合同；由总控集成时递增根patch并更新公共 README/AGENTS/CHANGELOG。

### 未实测项

- macOS：仅上述服务/消费者函数合成验收，没有真实 Desktop UI截图、原生运行器、模型回复或手机测试。
- Windows/Linux：本批静态核对仅使用 Node 标准 crypto/path/fs、HTTP/WS、既有打包模块，没有新增 Shell、图标或平台原生依赖；未运行对应系统 CI/进程终止/安装包。Ubuntu部署验收归总控，不能引用其他批次结果证明本群增量。
- 没有私有服务端源码/原后端测试、跨账号实网、生产容量或真实长期恢复验收。完整群能力与这些验证尚有缺口。

### 本批验收行

2026-11-02：`pnpm exec tsc -p tsconfig.json` 通过；带 `OLUME_CLIENT_SOURCE` 的伙伴服务全量 **9文件65项通过**，含16项群BDD和1项固定v121群消费者互操作。上游原 shared **2文件85项通过**。代码结构复核按 code-simplifier，仅涉及本次修改；可读性调整单独提交并重新运行上述伙伴回归，不扩展到其他服务。

code-simplifier 后验收：成员DTO只查一次成员记录，room投影改用直接分支，撤权条件复用命名函数，接收人和成员终态去掉嵌套三元。未修改测试断言；类型检查与同一 **9文件65项** 回归再次通过，日志 `.codex-audit/groups-simplifier.log`。功能提交 `679b256f4` 与可读性整理分开，便于总控串行整合。
