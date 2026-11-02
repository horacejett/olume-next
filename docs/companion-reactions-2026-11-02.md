# 2026-11-02 群讨论消费者审查与消息反应

## 实施前基线

C工作树分支 codex/cloud-reactions，基于上一批 `9c67041fd8d2eaa72dd60e6ab96c0f13f9e46a93`。根先收尾账户V5/冷备再审邀请，C继续独立候选，不改根宿主、版本、contract、公共文档。手机原生明确暂缓。

2026-11-02T13:23:14Z 通过GitHub API核验 makecindy/cindy：8988 stars、Apache-2.0、pushed_at=13:17:41Z；release/tag仍为v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`。LICENSE固定blob仍Apache-2.0。元数据只用于身份核验，不作成熟度评分。私有cindy-server和其数据库实现不可读；后端适配不得声称直接移植。

## 四条消费者链的选择

| 方向 | 固定v121完整入口/核心链 | 本批决定 |
| --- | --- | --- |
| 反应 | renderer/ChatServerControls.useChatReaction → preload/preload.ts:6384 → register.ts:13807可信窗口 → chatServer.react/reactors:2789 → POST/GET messages/:id/reactions；Message.reactions{emoji,count,me} → messageView/ChatReactionButton；WS reaction.changed → chatHistory receive重读 → bumpMessageReactions；renderer换账号/卸载丢弃旧结果 | 本批优先完成这条：不启动伙伴、不依赖Thread、不需要总capability；持久与外部真人成员权限必须完整 |
| Thread | ChatThreadPanel/ThreadPanel → chatServer.thread/reply/followThread/shareToMain；messages?threadRootId、read.threadRootId/following、专线route_key、Thread文件范围、来源消息/继续/取消与执行投递 | not-started，不能只放开threadRootId字段。旧数据目前threadRootId=null，保持显式不支持 |
| 引用 | ChatMessageActions onQuote → chatServer.quoteSnapshot:1320（服务端授权读取，拒system/deleted/Thread分享）→ buildBotGroupQuoteCard/immutable postedQuotes；Mobile.send冻结content和接收人重试 | not-started，不能相信请求自报作者/文本或把quote当Thread |
| 附件水位 | chatServer Execution.attachment_after_seq → run:2193历史向前翻页、过滤Thread/队列、最多40附件；协议文档要求按伙伴/群/权限版本/分工步骤隔离成功投递水位 | not-started；必须与成功complete、失败/取消、主力/授权变化联动，不能在claim或下载时推进；继续省略字段使用上游旧范围 |

`groupDiscussionParity` 还包括mentionsAll、planningMode、automatic continue与cancel-planning，**本批不开放总能力**。跨region无独立Global身份部署，继续拒绝跨区；chat/tools与外部伙伴仍未实施，真人不按群主执行。

## 反应协议、权限与持久化

- POST正文 `{operationId,emoji,present}`，操作当前调用Actor，不能自报其他actorId。emoji保持原z.string().min(1).max(128)合同，不另造emoji白名单；present=true添加、false移除。相同Actor/emoji集合去重，重复“加入/移除”不改变状态，幂等重试不能撤销更晚的明确操作。
- GET查询 `emoji,limit=1..100,after=<actor UUID>`，按actor_id稳定排序；原消费者每100项继续读，不因当前群容量截断。历史成员保留反应和身份，离群者不能读/写/重放旧权限。
- 消息/房间/当前成员三重检查，跨owner未加入、伪造X-Chat-Actor、其他群消息、direct、归档写全部拒绝；群主不能替别人取消反应。bot Actor仍必须属于调用账户且在群中，不产生模型执行。
- JSON消息内可选reactionActors数组保留来源Actor集合，公共消息只给聚合count/me；旧快照缺字段按空读取，不强制写盘迁移。所有snapshot/page/single-message按当前读者投影me，缓存/回执不能把一个读者的me交给另一个读者。
- 变化发精确 `reaction.changed`，entityId为messageId，data仅emoji/present；不改消息seq/createdAt，不开新轮次或取消旧执行。移除最终一个反应后聚合为空；WS重连通过现有游标回放，缓存重读最终授权投影。
- 现有单实例JSON/owner8MiB/store64MiB和receipt限额继续约束；不引入数据库/依赖。错误和状态持久化原子提交。

## 实际实施与源码映射

以下上游文件全部来自上面的固定commit。桌面UI位于 `apps/desktop/src/renderer/features/bots/`，主进程位于 `apps/desktop/src/main/maker-ipc/`。

| 行为 | 上游文件/测试 | 本地实现/证据 | 状态 |
| --- | --- | --- | --- |
| 当前Actor加入/取消，按当前读者聚合count/me | `chatServer.ts:2789` react；`ChatServerControls.tsx` useChatReaction；`ChatReactionButton.tsx`；preload 6384、register 13807 | `reactions.ts` setReaction/reactionSummary；`model.ts` POST、snapshot/page/single-message；`reactions.test.ts` 两账户、重复请求、晚于旧重试的取消、bot读者 | adapted-port |
| 当前成员授权、拒绝伪造Actor与跨房间；归档只读 | 原groupRoom、reactors snapshot、trusted-renderer IPC边界；原群角色合同 | 复用writeRoom/requireRoomAccess/caller Actor；授权在幂等回执之前，历史成员数据保留；BDD撤权、归档、同名/异群 | adapted-port |
| 反应者按actor_id唯一，超过群容量继续分页 | `chatServer.ts:2795` reactors；`__tests__/chatServer.test.ts` 三项reactors原测试 | `reactorPage` 稳定独占游标；102名历史Actor服务分页；原1105名/12页、无进展失败、输入格式三项测试 | adapted-port（服务）；direct-port（固定原函数/测试断言） |
| 持久化、旧数据与损坏数据失败 | 公共Message.reactions合同；私有后端迁移不可读 | `state.ts` 可选reactionActors与完整校验；重启恢复、旧字段缺失、未知Actor拒绝且不覆盖损坏文件 | adapted-port；JSON存储沿用本服务边界 |
| 实时通知、断线补读、撤权清缓存 | `chatServer.ts:409/1036` 消息反应revision；`packages/maker-shared/src/chatHistory.ts:110/195/286` apply/ensure/receive | reaction.changed；共享WS授权/回放；新增GET `/changes`；原完整chatHistory真实HTTP测试，另有真实WS断线重连测试 | adapted-port（服务）；direct-port（完整原缓存模块） |
| 反应不启动/停止执行，不改消息seq和创建时间 | react只写reaction、通知changed；CHATTER_CHANGES不触发租约重查 | 在途heartbeat仍成功、停止后仍STOP_REQUESTED；无执行消息测试 | adapted-port |

`verify-upstream-reactions.ts` 从固定Git blob提取原react/reactors/result/id函数、原三个测试块，使用 `pinnedClient` 引入原身份展示函数和**完整**chatHistory模块。原断言未重写；Electron API、groupRoom及API响应夹具为合成依赖，未将截取函数包装等同于运行完整应用。产物只放 `.codex-audit/`。上游Apache-2.0来源/许可证沿用仓库 `docs/SOURCES.md` 与已有许可证文件，本服务实现依据公开消费者适配，不复制不可读的私有后端。

完整原缓存互操作首先失败于 `UNSUPPORTED_CAPABILITY`，定位到旧服务缺少 `/changes` HTTP入口；仅WS回放不足以让该消费者重连恢复。本批复用同一授权与日志选择逻辑，增加scope/after/limit分页、hasMore、超前游标CURSOR_AHEAD和过期RESET_REQUIRED。WS保持原错误码，未放宽授权。分页以最后一项seq继续，末页推进到所属日志head，跨scope间隙不丢事件。

## 验证命令与结果

Node 22.22.3、pnpm 10.33.2；无新增依赖或锁文件改动。只用合成账户、loopback、临时JSON，未读取真实账户资料。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm exec tsc -p tsconfig.json
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/companion-cloud --maxWorkers=2
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next node --experimental-strip-types services/companion-cloud/verify-upstream-reactions.ts
pnpm exec vitest run --config .codex-audit/reaction-upstream.config.mjs --maxWorkers=2
```

- 类型检查通过；C专项 **19文件 / 108项通过**，包含新增8项BDD、1项固定原消费者HTTP/完整缓存互操作；此前99项全部保留通过。
- 三项固定原reactors断言先于服务实施运行并通过，最终复核 **3/3通过**；日志 `.codex-audit/reactions-original.log`。
- 红灯证据：`.codex-audit/reactions-red.log` 三项失败（501/403）；`.codex-audit/reaction-consumer-red.log` 原缓存因缺少HTTP changes失败。最终回归 `.codex-audit/reactions-full.log`。
- 覆盖正常添加/取消、同Actor去重、幂等冲突、旧重试、不同读者me、102名历史分页、无效输入、特殊字符串、归档、越权/撤权、JSON恢复/损坏、在途执行隔离、真实WS重连，以及HTTP分页/超前/窗口过期与缓存撤权清除。

## 保留差异、未验证项与回退

- reaction.changed保存最小emoji/present数据，不保存带某一读者me的message快照；原缓存收到缺message事件后执行已支持的bootstrap，以当前授权投影读取。最终状态与权限已验证，代价是额外快照请求；服务性能路径属于intentional-divergence。以后若优化为事件内message，必须发送时按订阅Actor投影，不能复用某一读者缓存。可回退到当前安全bootstrap路径。
- JSON数组保存Actor集合，私有SQL迁移不可读取；容量仍受owner 8MiB / store 64MiB限制。旧服务不消费新增字段；回退前须停服并保留整套一致备份，禁止直接丢弃反应数据冒充无损降级。
- Thread、引用、附件成功投递水位仍not-started，跨区域身份/部署blocked；外部伙伴chat/tools与对应权利分档未实现。`groupDiscussionParity` 未发布，guestAccess=none保留。不能将本批称为群讨论总能力完成。
- macOS仅实际运行Node服务和HTTP/WS消费者，不启动Electron、手机、native、模型、ASR、IM或生产。Windows/Linux未运行；新增代码只使用跨平台Node/URL/JSON API，无Shell/图标/打包资源更改，未将静态检查写成跨平台运行验证。
- 独立候选尚待根串行整合与部署验收；根宿主、contract、版本、README/AGENTS均未改。手机原生维护者已暂缓。

## CHANGELOG

- 完成消息反应的服务适配、历史成员分页和当前读者投影，保持取消/旧请求重试/持久化边界。
- 原完整历史缓存验收发现并补齐HTTP增量恢复入口，复用已有WS授权与回放日志。
- 固定上游消费者/原测试与本服务BDD构成可重复证据；code-simplifier变更单独提交，不改行为断言：抽出HTTP分页处理，移除反应字符串完成类型校验后的重复转换。简化后类型检查及19文件/108项再次通过，日志 `.codex-audit/reactions-simplified.log`。
