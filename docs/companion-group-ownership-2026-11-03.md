# 2026-11-03 群主转让专项

总控明确优先完整转让链，C仅修改本服务及本报告。分支codex/cloud-group-ownership基于默认资料广播 `6a607c8f23b305f489127ce7a2fa589db330d23f`。固定makecindy/cindy v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0沿upstream/LICENSE；私有后端未取得，全部后端状态机只能标adapted-port。

## 实施前公开基线与反向审计

| 行为 | 固定上游源码/测试 | 本服务落点/初态 |
| --- | --- | --- |
| 群主转让目标为已入群真人，非真人400 HUMAN_OWNER_REQUIRED | protocol-compatibility.md:37–47；bot-group-chat.md:565；ChatGroupSettings及原测试 | transfer路由不存在；not-started |
| 使用当前快照选管理Actor，拒绝bot/integration/left，保留旧伙伴群主交接入口 | chatServer.ts managementActor:1210/完整manage；maker-ipc/__tests__/chatServer.test.ts:386–407五场景 | 固定原函数消费者；not-started；旧伙伴群主数据迁移另列 |
| 新群主权限生效，旧群主不能再次管理，重复回执不重做转让 | 原manage POST仅operationId/actorId，无expectedRevision | groupOwnership/model/once/成员revision；not-started |
| 真人离群带走其伙伴；主人缺席时伙伴不可重入 | bot-group-chat.md:565；原手机leave及groupMembership | groups/state/rounds/plans；not-started |
| 邀请基于发行人实时角色/代次，执行依归属/访问授权 | 原invite入口、guest执行公开合同与当前服务已有映射 | invitations/guestAccess/groupRounds/plans；待交接行为复验 |
| 转让后新群主解散、原群主离开与再次受邀进入、冷恢复 | 原手机manageGroup/leave/dissolve与chatGroupView | 解耦存储宿主和角色owner；not-started |

已确认必须一起改的旧假设：validateState把宿主human固定为唯一joined owner；dissolved_by也只能宿主；notice无条件发到宿主本人actor；加入邀请总按foreignOwner捕获访客证明。因此单补transfer POST会导致冷恢复失败、离群泄露后续群事件及原宿主重入失败，不能视为完成。

## 明确的适配选择（不是私有实现事实）

- 保留房间/附件/回执的原存储宿主和伙伴所有权，群owner仅为成员角色。新群主仍需遵守他人伙伴的guestAccess，不能因群主身份取得私人伙伴所有权/工具权限。
- 公开源码未规定原群主转让后的具体角色；按最小权限降为member，原因、影响及回退在交付保留。双方accessRevision按既有角色变化规则递增，群revision一次递增；不伪称上游私有字段完全相同。
- 转让回执只确认已发生事实；仍要求调用者/目标当前成员、非解散群及同一请求指纹。新的转让事务只允许当前owner，旧回执不得重写角色。离群/撤销/解散后的重放拒绝。
- 真人离开/被移除/封禁时其伙伴撤为left并提高代次，作为依赖主人离开的撤权，不额外永久封禁伙伴；主人回来后需有权限者重新邀请，不能自动复活旧执行。
- 新owner可停止/撤销共享分工；创建、继续执行他人伙伴的访客分工仍未实现，不能因群主转让旁路现有能力边界。
- 当前JSON从未支持旧伙伴群主，保留原客户端legacy消费者测试但不凭空给存量数据创造该角色；整体群能力仍部分完成，groupDiscussionParity不声明。

## 已实施矩阵

| 行为 | 实现与验收证据 | 状态 |
| --- | --- | --- |
| 当前真人owner转让给有效的已入群真人 | groupOwnership.ts；即时readAccountAuthorization、严格字段/同区域/非本人/非伙伴、admin不能转让；核心BDD | adapted-port |
| 一次角色交换、revision与不可重做的历史回执 | model转让事务 + once；并发相同operation、改载荷、撤销、交回后重放、丢ACK重启 | adapted-port |
| 新群主独立于数据宿主 | state校验唯一joined human owner；原宿主可离开，dissolved_by以真正owner验证；真实冷恢复 | adapted-port |
| 新主管理/解散、旧主本人降权 | 原manage、managementActor、完整手机groupSettings/manageGroup/leave/dissolve；真实HTTP | direct-port消费者，adapted-port服务 |
| 主人leave/remove/ban后伙伴撤权与历史保留 | groups级联left/提高代次/清organizer；旧附件票据403、新主可下载已发布原字节 | adapted-port |
| 执行、延期轮与分工停止 | model离群清理调用既有groupRounds.cancel/plans.stop；普通及访客执行、proposed/running/waiting分工验证 | adapted-port |
| 当前新owner停止/撤销共享分工，不获得伙伴工具权限 | 外部管理Actor仅可stop/dismiss，仍authorizePlan；start及guestAccess越权拒绝 | adapted-port |
| 邀请撤销与原宿主再次加入 | 角色代次变化撤销旧发行链接；新主链接以其账号正本验证；宿主重入不要求foreignOwner | adapted-port |
| 宿主离群停止接收后续群事件 | notice按当前成员过滤；离开事务仅发一次最小移除通知，其后无群变更；当前成员仍收通知 | adapted-port |
| 手机实际订阅预检与接任身份更新 | 原useChatServer完整ready函数 + 完整subscribeChatServer，真实WS，head/页cursor分离 | direct-port消费者，adapted-port补合同 |
| 旧伙伴群主客户端交接选择 | 原manage五模式包含legacy，保留原选择的代演bot身份 | direct-port函数，adapted-port最小宿主 |
| 旧伙伴群主服务端数据迁移 | 当前JSON历史从未允许bot owner，无可迁移本地记录和原私有迁移实现 | blocked，不能称已对齐 |

本批最新正式release在2026-11-03约00:35 CST再次通过官方GitHub API核验仍为v0.1.121；UI源码ChatGroupSettings.tsx:236只给非owner真人提供转让按钮，原UI测试:198–222覆盖旧伙伴群主和真人过滤。原renderer测试宿主未运行，但真实Main管理入口完整函数已在最小宿主执行。

## 关键状态与权限语义

转让只改变原/新主两人的role和accessRevision，群revision增加一次；不移动房间数据、附件、伙伴资料或其实际主人。旧群主本人降为member，失去owner专属权限；其伙伴已有的admin角色独立保留，仍可按原管理Actor选择做admin允许的事，但不能代演取得owner权或再次转让。新群主对他人伙伴仍是访客，guestAccess和主力资格不改变。

转让时原/新主此前发行的邀请因角色代次变化失效并记录revokedAt；其他当前管理员的邀请不统一清空。既有访客执行保存的成员代次不再有效时取消；仍在群内的伙伴主人执行不因其群角色降低自动丢失伙伴所有权。真人实际离群/移除/封禁时，再级联撤销其伙伴、相关普通/Thread/欢迎/延期轮和分工、相关邀请，旧执行不能交付。离开后未清空历史消息/附件/群头像引用。

转让回执特意区分“读取已提交结果”和“发起新转让”：当前成员可重放自己原operation的原始指纹，仅返回原revision，不重写任何角色；新operation仍在事务内校验当前owner及接收者有效账户。目标不再当前joined、调用者离群/会话撤销、群解散均不能借回执进入写路径。转让交回后重放第一笔也不会再次交出去。此例外不放宽其他管理/执行接口的当前角色检查。

保留数据宿主不能保留群权限：notice只有宿主本人仍joined才发其actor scope；从joined变为离开的事务发一次最小conversation.changed通知，后续消息/更新/解散不再发给旧宿主。房间/对象入口始终按当前membership校验，因此原对象所有者的旧下载票据在离群后也403。新群主通过正常授权读取旧成员已发布附件。

### 真实消费者验收发现的旧协议缺口

原手机useChatServer.ts:302–317在已声明conversationListStateVersion的服务上，订阅前读取 `/changes?scope=actor:...&after=0&limit=1` 的 `head`。旧服务只有分页cursor，原完整ready函数实际报INVALID_CHAT_CURSOR（`.codex-audit/group-ownership-ready-red.log`）。本批补充HTTP分页响应 `head: batch.cursor`，其值是该次读取时的最新持久head；页cursor仍只表示该页末尾。第一页有hasMore时二者不同。原ready与真实WS接任场景已通过，没有用自写ready绕开该合同。WS已有cursor语义不改。

## 明确保留的差异与未验证项

- **intentional-divergence（保守选择）**：公开端未透露原群主降级角色，选择member；不宣称与私有服务器相同。影响为转让后原主本人不能直接编辑群设置；如后续上游证据要求admin，应单独变更新转让策略，不能无依据提升既有成员权限。
- **intentional-divergence（依赖撤权）**：随主人离开的伙伴记left，不追加独立永久ban；其主人重新加入不会自动拉回伙伴或旧任务。外部伙伴、待接受伙伴邀请在本服务尚不存在，不能声称已移植其生命周期。
- **adapted-port**：同实例JSON事务替代不可见的私有群锁/数据库迁移；同步读取继任者账号正本后提交，无外部异步窗口。数据继续按原宿主分桶，避免改变附件/回执归属；以后迁移数据属独立工作。
- 原5种消费者含legacy只证明客户端发送身份保留；服务本批覆盖当前有效JSON的真人owner链。旧伙伴群主服务端迁移、外部伙伴、访客创建/继续分工仍未完成；groupDiscussionParity继续缺省，没有声明新整群能力。
- 原桌面最小宿主跳过本地路由/SQLite迁移，使用server UUID与真实HTTP；手机完整协议客户端、订阅器及原ready执行，但未运行React Native hook完整焦点生命周期/设备UI。真实Agent进程停止和生产账户联调未运行；执行撤权、心跳/交付拒绝是合成HTTP证据。
- macOS Node22实际HTTP/WS、JSON冷恢复、附件字节已验证；Windows/Linux未实测。新代码使用既有TS、JSON、URL与原权限调用，无新增平台路径、Shell、进程、图标或打包资源。手机原生继续按维护者要求暂缓。
- 老服务校验会拒绝转让后的“非宿主owner”数据，回退需停服恢复完整转让前备份；不能直接改role字段丢失真实授权历史。生产部署由总控执行，本分支不改根版本/宿主/密钥/生产数据。

## 命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-group-ownership.ts
pnpm exec vitest run services/companion-cloud/group-ownership.test.ts services/companion-cloud/group-ownership-interop.test.ts --maxWorkers=2
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

实施前原manage五场景通过（group-ownership-baseline.log），服务9项红灯（group-ownership-red.log）。最终专项20项BDD +9项原消费者/预检/HTTP/WS = **29项通过**（group-ownership-focused.log）；类型检查通过。全量与独立code-simplifier结果下方追加。

## CHANGELOG

- 接通当前真人群主转让、唯一角色与冷恢复、严格接收者身份和不可重做的历史回执。
- 解耦存储宿主权限，补主人离群的伙伴/执行/分工/邀请撤权及再加入路径。
- 接通新主停止共享分工并保留伙伴私有授权边界；补手机订阅真实依赖的changes.head。
- 伙伴云完整 **43文件/313项通过**，`.codex-audit/group-ownership-final.log`，未删除或修改旧测试断言。新增head为兼容的只读响应字段，所有旧消费者与原公开测试仍通过。
- code-simplifier独立复核：把成员写入口中的离群轮次/分工/邀请清理移入retireDepartedMembers，保留语句顺序、条件与所有断言；类型检查及43文件/313项再次通过（group-ownership-simplified.log）。功能提交 `2c9c418b91451f93642fc080312f3042cbb777a3`。
