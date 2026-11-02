# 2026-11-03 跨主人讨论与分工专项

C独占服务及本报告，分支codex/cloud-shared-plans基于db04f50c055c75467e92247e87cd0ffeb4e98a4b。固定makecindy/cindy v0.1.121 /727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0；官方release本轮已核验，main未发布提交不作基线。私有后端不可得，服务只能adapted-port。

## 实施前源码与行为矩阵

| 行为 | 固定公开源码 | 现有缺口 |
| --- | --- | --- |
| 外部成员发起计划/讨论，真人署名安排卡 | chatServer.openWrittenPlan/actPlan/planView、sendMessage commentPlan，botGroupChatService与botGroupsTx | model GUEST_PLANS_UNSUPPORTED；plans只找ownedActor |
| 每一步owner/chat/tools、独立授权专线与目录 | chatServer.runExecution:2042–2160/2294–2307；chatServer.test:2030–2099 talk/work原场景 | begin固定owner，缺计划创建者与每步主人证明 |
| proposed/start/waiting/continue/retry/reassign/remove、notes竞态、停止 | 完整actPlan、botGroupChatService.planAction/runStep与原事务测试 | 需保留原状态机并接入当前授权 |
| 讨论前5自动，6起人工、NO_REPLY完成一步 | bot-group-chat §4.0；discussionTurnBrief、原runExecution talkPlanId与plan.kind | releaseDiscussion拒绝foreign bot/creator |
| 当前成员、grant撤回、账号代次、冷恢复 | 原validateExecutionAuthority/botGroupToolAuthorization；已有C租约/群成员/正本服务 | 旧计划恢复只认宿主human，内部证明不可泄露到公共DTO |
| 入口/后台/跨平台 | 原desktop完整计划API/执行函数；完整mobile基础client，桌面承担真实workspace/Engine | 不在服务端模拟工作目录或模型成功；手机原生继续暂缓 |

已运行固定原计划事务/提示词4项，日志shared-plans-upstream-baseline.log；旧代码反向映射已读取plans/model/state与此前计划报告。

拟采用的适配边界：计划保存创建者授权以及各步骤的授权快照，自动交接不能刷新已失效证明；显式换人可重建目标步骤授权，必须保留创建者仍有效的原始意图。旧无证明的同宿主计划保持受限恢复路径，不据此扩展到外部伙伴。公开后端未披露持久字段与精确重试策略，具体保守差异将随验证明确记录。

## 逐项交付映射

| 行为 | 固定上游源码/测试 | OLUME 实现与证据 | 状态 |
| --- | --- | --- | --- |
| 已入群真人创建分工，原创建入口自动start，安排卡署名 | `apps/desktop/src/main/maker-ipc/chatServer.ts` 完整openWrittenPlan/planView/actPlan；原botGroupsTx事务测试 | `model.ts`、`plans.ts`、`state.ts`；shared-plans和shared-plans-interop的真实HTTP创建/冷恢复 | adapted-port |
| 跨主人步骤owner/chat/tools与当前账号授权 | chatServer.validateExecutionAuthority、botGroupToolAuthorization完整实现与12项原断言；docs/dev-rules/protocol-compatibility.md:37–47 | `planAuthorization.ts`、`guestAccess.ts`；三个实际计划执行经过原工具授权消费者，tools不能owner-action、chat拒绝工具 | adapted-port |
| 混合主人讨论队列、NO_REPLY与自动交接 | chatServer.runExecution、botGroupChatService、docs/product-rules/bot-group-chat.md §4/§10 | `groupRounds.ts`、`plans.ts`；两种创建者、owner/chat交接、NO_REPLY无回复但推进步骤 | adapted-port |
| start/continue/retry/reassign/remove/stop/dismiss、CAS与补充竞态 | 完整actPlan/updateExecution；botGroupsTx/botGroupDivision原事务及提示词4项 | `plans.ts`；proposed控制、等待后返工、晚到补充重跑、失败换人、CAS；原手机stop与桌面动作通过真实HTTP | adapted-port |
| 停止自己的伙伴，保留别人的分工 | 原chatServer.stopRound/执行control，工具归属规则 | `model.ts`/`plans.stopStep`；运行任务等待cancel确认→等待失败步骤→创建者换人；管理员/创建者仍可停整计划 | adapted-port |
| 工作与讨论的专线和项目目录选择 | 原runExecution完整laneSetup异步块；原chatServer.test.ts talk/work场景 | verify-upstream-shared-plans固定原块＋shared-plans-interop五种模式；chat不读目录，tools以权限revision隔离，owner可复用自己的旧目录，talk不创建工作目录 | direct-port（验证消费者）；服务返回合同为adapted-port |
| 负责人可选择群内外部伙伴 | 原群设置organizer、openWrittenPlan选择负责人 | `groups.ts`注入当前成员解析；shared-plans外部负责人测试；不改变guestAccess | adapted-port |
| 持久化、撤权、临时故障、重启 | 原执行实时授权/租约与计划状态合同；私有后端实现不可得 | `state.ts`、planAuthorization；当前和未来步骤撤权、账号代次/503、有效租约冷恢复、损坏证明/作者拒绝、延期不自动续签 | adapted-port；保守差异见下 |
| 原生UI、真实模型、完整workspace/Session引擎、原手机完整计划交互 | 原桌面/手机消费者及UI/Session分别拥有这些边界 | 本批运行固定原协议函数和laneSetup；没有启动Electron、手机或模型；正式入口由客户端专项验收 | blocked（本批未实测） |

本批取消的是公开合同已经具备、服务曾明确返回GUEST_PLANS_UNSUPPORTED的跨主人计划限制。没有宣称取得私有后端源码，也没有声明完整群讨论对齐；`groupDiscussionParity`仍不声明。此前报告中“跨主人分工未实现”的状态由本报告上述已验收项取代，其他群容量、旧伙伴群主迁移和邀请接受缺口仍保留。

## 授权、存储与恢复

新计划保存创建者的账号代次/区域/成员版本；每一步独立保存access_mode/access_revision及需要时的伙伴主人证明。计划创建和显式换人从同一JSON事务状态取证；普通重试、自动交接、冷恢复不得刷新旧授权。真实伙伴主人决定owner，群主/管理员角色只授予计划管理权。对别人的计划进行start等操作仍使用原创建者有效意图；输入自报access_mode不被接受。只有创建者或当前真人管理员的补充可进入计划上下文，其他成员无点名发言保持普通消息。

当前步骤授权失效会取消该执行并把步骤置为失败/等待，保留计划供明确换人。创建者账号代次失效或离群会结束开放计划；查询账号正本临时失败不作为撤权，保留可重试租约，但实际领取/心跳/交付继续严格503。只有已完成的交付能推进后续步骤。延期消息保存外部伙伴主人证明；到期不借当前新代次重新派发旧请求。

计划公共DTO在创建、动作回执及读取时剥离创建者/步骤内部证明；公开执行同样沿既有publicExecution剥离证明。JSON恢复校验实际人类创建者、真实伙伴归属、mode、revision上界、计划卡作者必须等于创建者。旧无证明同宿主计划仍可读取及保守恢复；需要用户动作时只能由实际创建者补齐证明，外部管理员不能代签旧计划意图。显式换人随后可按新授权执行。

新增字段均为JSON增量，未引入数据库/新依赖。旧服务不理解外部创建者计划及新的证明约束，**回退必须停服恢复本批前完整备份，不能用旧二进制直接读写新状态，也不能只删证明字段**。房间宿主和每个伙伴所属账户须一致备份。有效未过期租约可在重启后完成；既有60秒云租约策略与本机进程重启即停止不同，沿已有计划专项的intentional-divergence。

## 保留差异与未验证项

- **intentional-divergence：授权快照保守失效。** 群内角色版本变化会使外部创建者/伙伴主人证明失效，即使仍有部分权限；宿主人类对自己伙伴的既有owner计划保留真实所有权，仍检查joined和账号代次。原因是群管理角色不能续签跨账户原始意图；影响为用户需要发起新计划或明确换人。后续仅凭固定公开证据调整，不自动刷新旧证明。
- **intentional-divergence：旧计划升级。** 无证明旧计划的主动继续/换人需实际创建者补齐，外部管理员仅能停止/驳回。此保护避免把旧单账户意图扩为跨账户授权；回退使用完整备份。
- 原生工作目录、分支/文件操作、Session、模型、自动continue偏好仍由原桌面实现。本批完整laneSetup块用内存metadata和合成路径注入IO；不谎称实际创建工作区。其工具校验回调在此宿主明确拒绝调用，另用完整原执行授权＋工具授权消费者验证真实计划租约，避免成功stub掩盖缺口。
- 同群上限沿现有7个成员（含真人）、最多6步；双真人混合群最多5个伙伴，因此本批混合讨论最多自动5步。第6步人工继续沿既有同主人测试覆盖，没有绕过成员限制制造虚假的混合6伙伴用例。
- botGroupsTx原测试仅替换better-sqlite3的测试适配层为Node22内存SQLite，不在服务生产状态引入SQLite。完整原chatServer.test/React界面/引擎套件未运行，不能把片段或协议消费者等同原应用全测。
- macOS Node22合成HTTP、JSON重启和原消费者通过；Windows/Linux本批未实测。未新增平台分支、Shell进程、图标或打包资源，所有路径沿node:path和相同服务打包入口；根宿主、发行包及Ubuntu验收由总控单独完成。原生手机仍暂缓，真实AI/IM、跨区域和线上群未触及。

## 可重复验证

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-plans.ts
pnpm exec vitest run --config .codex-audit/plan-upstream.config.mjs --maxWorkers=2
node --experimental-strip-types services/companion-cloud/verify-upstream-guest.ts
pnpm exec vitest run --config .codex-audit/guest-upstream.config.mjs --maxWorkers=2
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

原Git tree由pinnedClient固定，绝不以工作区漂移文件代替。最小宿主运行原完整openWrittenPlan/actPlan/planView/claim/updateExecution、手机chatServerClient、完整laneSetup块及实时工具授权函数。SOURCE与Apache-2.0许可证保留在services/companion-cloud/upstream；临时生成物/日志仅在忽略的.codex-audit，不提交凭据或生产数据。

## CHANGELOG

- 跨主人计划/讨论从创建、按步骤执行、补充、失败、换人、停止直到冷恢复贯通；所有服务变更属于公开合同适配。
- 修复持久计划卡作者仍硬编码宿主人类导致外部创建者冷恢复失败；校验现在要求实际创建者且拒绝伪造作者。
- 原入口自带start，互操作测试遵守原语义，未在服务放宽重复start；chat工具校验按原逻辑拒绝，未改为成功。
- 原事务/提示词4项通过；旧服务入口501红灯已记录。当前专项21项BDD及9项原消费者互操作，完整回归结果在收尾追加。
- 功能阶段类型检查通过，完整伙伴服务 **47文件381项通过**（shared-plans-final.log，52.28秒）；既有媒体/订阅/取消/话题/群主/成员测试一并通过。未新增依赖，根版本由总控串行整合递增。
- 独立code-simplifier复核：点名伙伴只解析一次身份，旧步骤只查询一次成员，移除requireCreatorIntent已保证的重复授权守卫；状态语义/测试断言保持。类型检查及 **47文件381项再次通过**（shared-plans-simplified.log，53.23秒）。固定原工具授权 **12项通过**（shared-plans-original-authority.log）。功能提交 `5b47da951e7e830f045572a1ad8e13fa3af6e930`。
