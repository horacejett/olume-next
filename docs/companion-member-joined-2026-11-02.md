# 2026-11-02 真实成员加入事件专项

## 实施前基线

分支 `codex/cloud-member-joined` 基于已同步的访客授权 `2f557c6f0af8a65d3d0bda8708a3f2d60e95c86c`（30文件/185项及12项原授权断言通过）。2026-11-02 再核验 makecindy/cindy 最新正式 release 为 v0.1.121，固定 commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；沿用 `upstream/LICENSE`。公开产品规则指向私有 server #836/migration 007/009，但私有服务源码不可访问，不声称直接移植其数据库或后端。

## 行为与源码映射

| 行为 | 固定上游源码与测试 | 本服务落点/实施前状态 |
| --- | --- | --- |
| 每次真实人类加入落持久 system 记录；同次重放不重复、离群重入新记录 | bot-group-chat.md:675–702；chatServerMembership.test.ts 入群快照/重入/重放测试；chatServer.messageView:1219 | invitation accept、joinInvitation、append；not-started |
| 系统卡片只作 notice，不增加普通回复时间、不允许引用/反应/贴回/Thread根/继续讨论 | 原 messageView、消息投影、mobile chatServerClient；Membership 原测试 | Message/Block/state、既有受控卡片与Thread边界；not-started |
| 能力声明 memberJoinedVersion:1，旧端跳过欢迎但仍可领取普通消息/计划 | chatServer.claim:2404、fallback与重连；chatServer.test welcome声明/旧服务降级 | claim候选过滤与同lane队列；not-started |
| trigger严格字段、可信单独源读取、来源ID/seq/人类作者/名称与card一致 | chatServer.runExecution:2042–2091；原14项损坏矩阵 | Execution/GroupRound、源记录验证与消费者互操作；not-started |
| 无伪造@，默认无已有欢迎指令则NO_REPLY/空完成；绝不自动续轮 | chatServer.prompt:2269、deliverSettlement:1979；原静默/丢ACK/无续轮测试 | groupRounds事件调度/finish、完成幂等；not-started |
| requester为新人，当前guest模式、成员/账户代次、租约/停止/重试 | 原 validateExecutionAuthority、welcome取消/停用测试；guest专项 | 复用guestAuthorization；not-started |

实施前完整阅读消息/执行入口、邀请接受与成员代次、原UI/手机投影及工具授权边界；先复现原14项破坏源矩阵与协议协商，再写服务红灯。原 welcome 执行器宿主与 Membership 测试包含 Electron/SQLite/网络mock，未经运行不得写成已通过；采用固定完整函数或完整代码块的最小消费者复现，明确合成边界。

## 实施边界与风险

- 仅真实外部真人邀请接受从非joined变为joined时生成；已joined的重复接受以及新operationId重放不生成新事件。旧历史不补造入群记录。
- 源保持创建时名称快照，不随之后profile改名改写。系统origin仅由服务写，用户不能通过复制卡片、POST自报origin/trigger或历史同步制造事件。
- 欢迎任务使用主时间线lane，但旧端候选先按协议能力过滤，不能让未支持的旧欢迎任务堵塞普通消息。
- 沿访客授权模式和持久账户/成员代次；没有授权的伙伴不派发。欢迎不进入分工、Thread或连续讨论，不以固定欢迎词伪造模型结果。
- 本批仅C服务与专项文档；根/版本/锁文件/README/AGENTS不改，groupDiscussionParity仍关闭。真实客户端、模型、生产及手机原生不运行；新功能验收前保持not-started。

## 实施与证据

| 已实施行为 | 实现/验证 | 采用方式 |
| --- | --- | --- |
| 邀请接受、成员加入、源记录与欢迎任务在同一JSON事务提交 | joinInvitation返回是否真实加入；model接受分支、append系统事件；同operation/换operation/重启不重复、离群重入新源 | adapted-port |
| 名称快照与system来源、版本化卡片、单次入群revision | memberJoined.ts、Message.admissionRevision、state校验；内部revision不公开 | adapted-port |
| 仅协商版领取欢迎，老端普通任务继续；同lane已运行事件仍阻塞 | claim候选过滤，原claim协商HTTP，混用执行端BDD红灯/修复 | adapted-port服务，direct-port原claim函数 |
| 确切来源单独读取、严格trigger、序号不推进 | 原runExecution上下文与源校验代码块；原14种破坏源矩阵复现；102条消息外的真实HTTP来源读取 | direct-port代码块，adapted-port最小宿主 |
| 低信任事件提示词与notice；手机完整消费者读取 | 原事件prompt分支/untrustedJsonBlock、原系统messageView分支、完整mobile chatServerClient实际HTTP | direct-port消费者 |
| 静默完成、不可变完成回执、无续轮、停止、超时 | 原终态payload表达式+完整updateExecution函数；空串/NO_REPLY丢响应重启重试；两个伙伴均请求continue也无第二圈 | adapted-port服务，direct-port原终态代码 |
| 授权/成员/账户变化拒绝旧事件与结果 | 复用guestAuthorization；旧grant不可升级、离群重入、账户停用恢复、持久损坏测试 | adapted-port |
| 系统事件不能伪造普通请求、Thread、反应或计划 | 现有内容入口、Thread/quote/plan限制，新增反应拒绝与Thread read快照校验 | adapted-port |

欢迎派发给加入时已有主力配置且授予新人chat/tools的伙伴，不依赖普通消息的responseMode或@；这是独立事件的公开合同适配规则，无法对照私有服务收件人算法逐行验证。没有授权的伙伴不派发，之后授权不会补发旧事件；新加入才产生新的授权轮次。没有新增欢迎开关、固定欢迎回复、私密历史扫描或事件新鲜期。

领取时事件context_seq保持源记录序号，普通顺序执行仍沿原逻辑推进上下文。旧端不声明memberJoinedVersion时跳过**排队**欢迎；**运行中**欢迎仍参与同lane互斥。复核中曾用反例发现“直接过滤所有事件”会让新旧端同时运行，新增混用红灯后修正，证据 `.codex-audit/member-joined-mixed-claim-red.log` / `-green.log`。

`admissionRevision`记录真实加入时的成员代次，JSON验证拒绝同人同代次重复源、错误作者/名称/trigger、跨源序号、系统Thread/反应、owner模式伪造等损坏。旧数据不补造历史加入事件。完成和领取回执沿当前授权复核；系统事件不进入计划与自动续轮，服务也不信任客户端自报continueDiscussion。

## 命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-member-joined.ts
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 实施前固定原代码的17项最小消费者复现通过，包含原14种破坏源矩阵；7项服务红灯保存在 `.codex-audit/member-joined-red.log`。
- 本批新增10项服务BDD和20项消费者验证（17项原代码最小复现 + 3项实际HTTP链）。类型检查与完整 **32文件/215项通过**，`.codex-audit/member-joined-final.log`。
- 原静默payload和updateExecution保持；包装器只提供无附件终态、API、executorId与事件运行上下文，不声称运行完整deliverSettlement文件分支或Agent生命周期。
- 旧邀请测试现在明确断言“用户消息 + system记录”；反应测试比较反应操作前后执行列表不变；访客普通执行测试显式筛普通执行，新增事件本身由独立BDD覆盖。没有删掉拒绝/撤权断言或通过隐藏事件使旧测试变绿。
- 无依赖安装，无根宿主/版本/lockfile/README/AGENTS或生产变更；审计生成物均在 `.codex-audit/`。

## 未完成与保留差异

**部分完成**：本批覆盖当前服务已支持的“外部真人通过邀请真实入群”链路；外部伙伴加入、跨owner伙伴执行、群主转移/解散/个人隐藏、访客分工及跨区域身份仍是缺口。groupDiscussionParity继续关闭，不用单批事件验收宣称完整群能力。

上游完整chatServerMembership.test.ts及chatServer.test.ts welcome宿主未运行；本批运行固定原校验/协商/提示词/notice/终态函数及完整手机消费者，并在服务BDD中复现持久化、取消、重试、旧端与无续轮。没有把合成dispatch、合成终态或协议测试称为真实模型、手机或安装版验收。原私有migration 007/009未复制；JSON的记录、授权与任务原子性是本服务适配。

原生手机按维护者要求暂缓。macOS Node22 loopback已运行；Windows/Linux与真实Electron未运行。生产部分均为平台无关TS/JSON，无新增平台分支、Shell、进程、图标或打包资源；审计脚本使用现有Node/path/Git机制。旧二进制不认识system记录/trigger，回退需停服恢复完整旧备份，不能删除字段继续运行。

## CHANGELOG

- 新增真实人类加入的持久系统notice与授权欢迎执行，保持名称和成员代次快照。
- 接通memberJoinedVersion协商、旧端普通任务兼容及运行中事件的同lane互斥。
- 禁止伪造事件、自动续轮和历史重放触发；保留静默/取消/重启回执语义。
- code-simplifier独立复核：消息追加选项提取为具名interface；system卡片在整条消息校验处统一检查，去掉同一纯校验的重复调用。原断言未改，类型检查与32文件/215项再次通过，`.codex-audit/member-joined-simplified.log`。
