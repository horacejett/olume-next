# 2026-11-02 讨论队列与分工卡源码基线

## 实施前基线

- C 工作树 companions，分支 codex/cloud-group-plans，起点 `1e1697b8f8dfd211d41d1d4fd4563dd67df74563`；上一批 `679b256f4` / `1e1697b8f` 已核验远端 commit/tree。总控正在集成0.1.7；本批不改runtime、公共合同、根版本/锁文件/公共文档。
- 2026-11-02T11:34:59Z，github-repo-fact-check脚本确认 makecindy/cindy，8982 stars，Apache-2.0，API pushed_at=2026-11-02T11:35:00Z（上游返回值）。星数仅记录，不作为成熟度证明。
- GitHub API latest release 仍为 v0.1.121，发布于2026-10-30T06:31:54Z；tag Git ref直接指向 `727afb1ad6902176e2ec55254154b900c489a998`。源码固定读取该Git tree，不使用当前checkout的HEAD；不切beta。
- 私有 xindong/cindy-server@8a61a72c 仍无可读源码。公开本地群的状态机、纯步骤规则和原测试优先复用，SQLite/native/client环境改为既有服务JSON/HTTP/租约边界；服务端部分如实标 adapted-port。

## 行为 → 源码 → 本服务映射（实施前）

| 行为 | 上游完整链路 | 目标与状态 |
| --- | --- | --- |
| 真人署名独立安排卡、列表/历史读取、kind=talk/work | Desktop BotGroupPlan.tsx/BotGroupChatView → chatServer.planView/getGroup（cindy.plan data.planId）→ GET plans?ids；Mobile经Desktop bot-groups Remote Resource展示同DTO | plans/state/model + 原消费者互操作，not-started |
| 分工步骤、相邻同伙伴合并、Unicode截断、最多6步 | botGroupMentions.splitBotGroupRelaySteps → botGroupDivision.draftPlanSteps（客户端80 Unicode字符）→ openWrittenPlan/decideArrangement → POST plans（产品服务合同200字） | 直接复用步骤纯规则，服务校验 owned/joined，not-started |
| proposed/start/waiting/continue/done，失败/retry，dismiss/stop/superseded，换人/删步 | botGroupChatService.planAction/editPlanStep/beginStep/runStep + localDb botGroupsTx；chatServer.actPlan wire CAS | JSON事务适配，not-started |
| 前5位自动、6位起逐步继续、NO_REPLY也完成一步、每卡独立专线 | bot-group-chat §4.0/7.0 → chatServer.runExecution talkPlanId/discussionTurnBrief → 原 execution heartbeat/complete | 计划调度与真实客户端入口，not-started；完成前不声明groupSingleSpeaker |
| 步骤期间补充、完成前竞态、waiting返工、失败后保留补充 | chatServer.sendMessage commentPlan → plans/:id/messages；runExecution note_message_ids/context_seq；本地runStep carriedNotes/late notes | 明确每次执行消费边界、旧租约栅栏，not-started |
| 主力切换/成员移除/归档/会话撤销、超时、重启与幂等 | 上批授权 + plan_step/access_revision/epoch；本地recoverRunningSteps与stopPlan | 延用同一存储和鉴权，not-started |
| 实际桌面/移动路径、背景任务、打包与平台 | Desktop IPC/remote-resource/service → 主机本地workDir/worktree/skills/model → HTTP共享计划；Mobile直连chatServerClient仅stop读取plans，完整卡控制走被控Desktop | 原函数loopback验证；不启动Electron/手机/真实模型，实机未验收 |

必要差异先记录：云服务只管理共享计划与租约；项目目录、worktree、权限等待与模型Session仍属于原Desktop执行宿主，不能在云端伪造成功。跨owner邀请/访客授权、Thread、历史计划导入目前缺口不因新增计划而自动完成。完整groupDiscussionParity还包含附件投递水位、planningMode等合同，不提前开放。

## 本批结果与源码映射

以上表格保留实施前状态；以下为本批验收结果。群聊整体仍为**部分完成**，不能据此宣布公开客户端所有群功能已经对齐。

| 行为 | 固定 v121 关键源码 | 本服务实现 / 验证 | 实施状态 |
| --- | --- | --- | --- |
| 真人署名的独立卡片、kind/work/talk、按卡片ID读计划 | `apps/desktop/src/main/maker-ipc/chatServer.ts` ServerPlan、planView、detail；`renderer/features/bots/BotGroupPlan.tsx`；Mobile同名组件经bot-groups Remote Resource | `plans.ts` create/discussion、`model.ts` GET plans、`state.ts` 卡片与计划关联；plans/discussions/plan-interop测试 | adapted-port |
| 写定分工步骤与辅助模型判断边界 | `botGroupDivision.ts` draftPlanSteps/parsePlanDecision；`chatServer.ts` openWrittenPlan/decideArrangement；`botGroupMentions` 拆分输入 | 原draftPlanSteps逐字加载执行，相邻同伙伴合并；POST plans接收1–6步、非空任务≤200 UTF-16 code units；客户端原规则以80 Unicode字符截断。云端不再运行辅助模型 | adapted-port；原纯规则仅在原客户端及互操作测试直接复用 |
| proposed/start/waiting/continue/done、failed/retry、stop/dismiss/superseded、换人/删步 | `botGroupChatService.ts` planAction/editPlanStep/beginStep/runStep；`localDb/worker/opHandlers/botGroupsTx.ts` createPlan/settleStep；`chatServer.ts` actPlan | `plans.ts` 状态迁移、版本CAS；`model.ts` operationId幂等、角色验证、HTTP入口；plans.test.ts | adapted-port |
| 按点名/成员顺序讨论，前5位自动、第6位等待，NO_REPLY不发消息但完成一步，不再续第2/3圈 | product-rules §4.0；`chatServer.ts` singleSpeaker/claim/runExecution/settleExecution、discussionTurnBrief、executionLane | `groupRounds.ts` 生成talk计划；`plans.ts` discussion/finish；discussions.test.ts六伙伴与重启验收 | adapted-port |
| 单伙伴直接回复、mentioned静默、只@真人不唤醒；活动卡中的显式点名仍走普通专线 | `chatServer.ts` sendMessage commentPlan/shouldPlan；`executionLane` 区分main/plan | `model.ts` 消息路由、claim按plan_id隔离；discussions.test.ts；旧群16项回归 | adapted-port |
| 运行中补充、完成时仍有未消费补充则续当前步、waiting work返工、失败保留已有结果与补充 | `botGroupChatService.ts` carriedNotes/runStep/late notes；`chatServer.ts` note_message_ids/context_seq、plans/:id/messages | `plans.ts` addNote/finish，context_seq为每次claim时消费边界；plans/discussions测试 | adapted-port |
| 停止与迟到交付、租约过期、主力切换、停用、成员移除/换人、归档 | `chatServer.ts` actPlan/stop/checkLease/updateExecution、访问修订与epoch；本地stopPlan | `model.ts` / `plans.ts` 统一失效旧租约；plans.test.ts；沿用当前身份和媒体权限 | adapted-port |
| JSON恢复与损坏数据拒绝、旧无plans快照兼容 | 本地事务原子性、recoverRunningSteps；云wire保存plan_id/plan_step | `state.ts` 加载校验source/card/step/result/note/active execution，拒绝缺卡和重复活动执行；运行/等待状态重启测试 | adapted-port；持久层差异见下 |
| 原客户端实际HTTP调用 | `chatServer.ts` openWrittenPlan/planView/actPlan/claim/updateExecution；完整 `apps/mobile/src/chat/chatServerClient.ts` send/stop | `plan-interop.test.ts` 原函数建work并开始、交付、继续、手机停止；原Mobile send创建talk、原Desktop claim按顺序交付 | adapted-port；仅函数与loopback合成证据 |
| 原测试复现 | `maker-ipc/__tests__/botGroupChatService.test.ts` 的“分工 plan transactions”“分工 decision and step brief”两个describe，共4项 | `verify-upstream-plans.ts` 固定Git源码与原断言；原botGroupsTx/botGroupDivision运行，测试专用内存SQLite适配 | adapted-port（测试运行器边界）；不是生产数据库 |
| 历史计划导入、Thread、引用/反应/子任务卡、跨owner邀请与真人协作、guest权限分档 | chatServer相关迁移/Thread/成员源码 | 不接受未知写入，不返回假成功；仍在上批范围外 | not-started |
| 私有后端源码和其原测试 | `xindong/cindy-server@8a61a72c` | 无访问条件，不能作为direct-port证据 | blocked |

## 对总控的接入合同

- 新增模块选项 `CompanionCloudOptions.groupSingleSpeaker?: boolean`。仅显式为true时 `/me.capabilities.groupSingleSpeaker` 为1，普通群请求进入talk队列；缺省仍为上一批旧群轮次。work plans原路由两种模式均可用。没有新增 `groupDiscussionParity`、`groupLifecycleVersion` 或历史导入能力。
- 根runtime/公共合同/环境配置尚未接入这个选项。本批不宣称统一服务或正式端点已启用队列；总控应在独立验收实例显式传入再做发布检查。
- `GET /conversations/:id/plans[?ids=...]` 返回原ServerPlan数组。`POST /plans` 使用原 `operationId/sourceMessageId/organizerId/request/steps`；`POST /plans/:id` 使用 `expectedRevision/action/position?/botId?`；`POST /plans/:id/messages` 使用原真人正文/附件消息体。
- 执行仍是既有claim/heartbeat/complete/fail/cancel，增加 `plan_id/plan_step`；只向 `planVersion:1` 的执行宿主派发计划。相同计划串行，main和不同plan是独立执行通道。卡、消息、执行和事件在同一JSON事务落盘。
- `execution.changed` 含botId/status，与原WS queuedForThisDevice及checkLease/autoContinuePlans共用既有通知链。主动WS权限撤销仍由原realtime层处理；本批没有另建消息总线。
- Mobile直连createChatServerClient能发送请求、读取基础投影并停止计划；它的直接load仍返回plans空展示。完整移动卡与控制来自被控Desktop的bot-groups Remote Resource。本批未将直连基础投影视为完整手机计划UI。

## 保留差异、原因与回退

1. **intentional-divergence：显式启用与同owner六伙伴范围。** 延用上批身份隔离，只允许群主和自己的伙伴。talk因此最多6位，第6位需要继续；跨账户/更多成员未实现。模块缺省不切换旧实例。若要回退新模式，先停止开放计划、清理活动执行并备份；仅关闭选项不会删除既有计划，也不能让不支持card/plan的旧binary读新快照。
2. **intentional-divergence：JSON事务而非本地SQLite。** 沿用现有单实例锁、owner 8 MiB / 全文件64 MiB / 20000回执上限，无新生产依赖/数据库。旧群缺plans字段按空数组读；计划和卡相互绑定。恢复旧binary需同时恢复上线前一致快照，不可只换程序。
3. **intentional-divergence：云租约恢复。** 服务重启保留尚有效的60秒运行租约；过期后在下一次claim/相关写入中将步骤置为failed/waiting，用户重试。公开本地实现应用重启直接recoverRunningSteps；云服务不能把服务器重启当远端Desktop进程已退出。原桌面15秒心跳不变，云端没有新增主动timer。GET可能暂时显示未维护的旧状态。
4. **intentional-divergence：补充的消费边界。** 每次claim固化context_seq，完成后检查更晚的note消息并安排同一步继续。避免吞掉完成竞态中的补充；若客户端在领取后又读取较新计划，可能再次看到同一补充。没有伪造私有后端的精确ack协议；后续若取得消费确认合同可收窄为精确一次，当前采用至少一次传达。
5. 沿用上批访问修订保守策略：角色变化也可能取消执行；主力变更、停用或成员移除后保留旧成果、停在failed/waiting，可换人重试。原因/回退见群聊报告。头像retain缺省、loopback白名单未改。
6. Desktop负责项目文件夹/worktree、权限等待、模型候选/超时、自己的plan Session和本机autoContinue偏好。云服务不能替这些宿主环节返回成功。真实输出附件沿既有媒体链路，附件投递水位、Thread等完整讨论扩展仍未交付；不开放groupDiscussionParity。

## 验证与CHANGELOG

2026-11-02 增量：在同owner群中新增work计划、talk单发言队列、独立卡片、版本控制、补充返工与终止恢复；仅修改C专项目录与本报告。没有安装依赖，未改根版本、runtime、公共合同、README/AGENTS/根CHANGELOG，由总控集成时更新。

环境为macOS、既有Node 22 / pnpm 10.33.2。所有数据为临时合成账户和loopback HTTP/WS；没有读取生产数据、启动Electron/手机、调用模型/ASR/IM或部署。

```sh
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-plans.ts
pnpm exec vitest run --config .codex-audit/plan-upstream.config.mjs --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 上游两个原describe：**1文件4项通过**。完整原createDatabase SQL fixture与断言保留；只用Node内存SQLite替代better-sqlite3的pragma/transaction接口，并缩窄原事务分发器到两个被测函数。不是完整原生客户端测试套件；Node实验性SQLite警告仅出现在该测试过程。
- 伙伴服务：**12文件79项通过**，含本批plans 9项、discussions 4项和原消费者plan-interop 1项；旧65项全部回归。初次新增恢复测试误用了owner索引，修正合成fixture读取后通过；未放宽任何授权断言。TypeScript通过（新增校验的空值收窄已修正）。
- 原消费者函数取自固定commit，注入传输、合成身份、本机偏好/通知空操作；plan逻辑及HTTP body保持原样。未执行真实模型、Electron renderer、Remote Resource整条真机路径；没有同尺寸应用截图。
- code-simplifier复核限定新代码，计划动作与存储校验保持模块边界；可读性调整单独提交，结果追加于下方。
- Windows/Linux仅静态核对本批生产代码使用Node标准库、现有JSON/HTTP模块，无新增Shell/图标/平台二进制；未执行两平台CI/安装包/进程终止。Ubuntu部署归总控，本批不能沿用旧发布证明新计划功能。

根集成、真实Desktop/手机、私有后端语义、跨账户和长期容量仍未验收；这些缺口均未标成完成。

### code-simplifier 后验收

功能提交 `7c70a562ae389acca7bf996f12a18087be3c1f22` 后，单独提取共享卡片构造、访问失效判断与计划进度校验，移除内部begin的不必要导出；保留原有事务顺序、错误与事件。未改任何测试断言。`pnpm exec tsc -p tsconfig.json` 通过；带OLUME_CLIENT_SOURCE的同一 **12文件79项** 全量再次通过，日志位于忽略目录 `.codex-audit/plans-regression.log`。上游原测试的可重复脚本已纳入专项目录，**4项通过**。
