# 2026-11-03 外部伙伴生命周期专项

C独占服务与本报告，基于764915980222fbb8ccaa4bdc005f25f25ed54b62。固定makecindy/cindy v0.1.121，727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0；2026-11-03再次官方release API核验未变化，保留upstream/LICENSE。私有后端未取得，服务只能标adapted-port。

## 实施前映射

| 行为 | 固定上游证据 | 服务初态 |
| --- | --- | --- |
| 已加入真人带入自己的伙伴，不代演管理员 | ChatGroupSettings.tsx:244–247 ownedBots/addable；chatServer.ts完整manage:2722排除invite代演 | groups/model要求管理员，not-started |
| 添加不移除已有人类/其他主人伙伴 | chatServer.ts完整setMembers，原chatServer.test.ts:501–511 | 原完整函数最小宿主验收，not-started |
| ownerActorId/ownerName归属展示 | members投影；maker-shared/botGroupPresentation；原手机完整chatServerClient | sharedGroups只允许foreign human，not-started |
| 请求权限依据伙伴实际主人，访客chat/tools与租约 | bot-group-chat §10；原botGroupToolAuthorization完整12测试、updateExecution/validateExecutionAuthority | groupRounds/guestAccess/model claim只扫描宿主伙伴，not-started |
| 主人离群、伙伴remove/ban/disable、主力转移、当前账号正本与冷恢复 | bot-group-chat §10；protocol-compatibility群主/主人在群要求；原manage和执行消费者 | groups/state及执行生命周期需跨账户改造，not-started |

本批目标为外部伙伴普通群聊与Thread完整链。跨主人分工仍blocked，不能放开旧owner-only计划执行或自动将外部伙伴安排为owner权限。完整群能力仍partial，groupDiscussionParity继续缺省。新建依赖、原生手机/真实模型及部署均不在本批范围。

## 已实施矩阵

| 行为 | 服务与测试映射 | 状态 |
| --- | --- | --- |
| 原普通成员invite与添加不移除他人 | 原完整manage、managementActor、setMembers在verify-upstream-external-companions固定读取；原additive场景重放；groups/model按已认证账户解析自己伙伴 | direct-port消费者；adapted-port服务 |
| 外部伙伴归属、房间访问、资料投影 | sharedGroups.memberIdentity，model.members/actorRooms，state外部Actor及其真人主人验证；原手机完整groupSettings/load、原账户改名真实WS刷新 | adapted-port |
| 普通群聊/Thread领取、心跳与交付 | groupRounds依赖显式绑定同一JSON快照；claim扫描伙伴当前成员房间，通知/执行仍写原房间宿主；原手机读取及原执行授权函数 | adapted-port |
| 主人owner vs 群主chat/tools/none | guestAccess按伙伴实际owner判定，bot-access只授予该真人；原botGroupToolAuthorization及完整validateExecutionAuthority使用真实HTTP验证 | adapted-port |
| 外部主人授权证明与当前正本 | Execution.botOwnerAuthorization保存ownerId/region/generation/memberRevision；领取/重放/心跳/完成复核，公共执行响应不含证明 | adapted-port |
| 账号停用/代次变化与临时故障 | 确认撤权取消旧队列/拒绝旧结果；查询故障503并保留有效待重试租约；旧轮次不得刷新主人证明自动续圈 | adapted-port |
| 真人leave/remove/ban与伙伴退出 | groups按目标真实主人级联伙伴，retireDepartedMembers撤轮次/计划/发行邀请；再次带入重置chat，不恢复旧tools/任务 | adapted-port |
| 伙伴remove/ban/unban/disable、主力迁移、归档/解散 | 当前成员/主力与epoch守卫；Actor变更扫全部共享房间；真实JSON冷恢复 | adapted-port |
| 停止自己的伙伴不停止别人的伙伴 | 原完整stopRound:3102–3142；GroupRound.stoppedBotIds保留取消范围，旧轮不再自动续该伙伴；当前human/bot manager可全部停止，降权即时拒绝 | direct-port消费者；adapted-port服务 |
| 外部附件上传交付、离群票据与冷恢复 | 真实HTTP上传/完成/执行发布、原字节hello回读；离群旧票据403，宿主冷恢复仍可读已发布文件 | adapted-port |
| receipts/revision/容量/隐私 | 相同并发claim同一执行、payload冲突409、空poll不多领、失去成员资格旧回执拒绝；群总人数7限制，未知归属恢复拒绝；私有externalId/home/prefs不跨owner暴露 | adapted-port |
| 跨主人分工、延期与自动讨论卡 | 旧计划实现只理解宿主owner；外部伙伴不进入该路径，跨主人defer明确501且原子回滚 | blocked，未声明完成 |
| 私有后端待接受伙伴邀请/迁移 | 公开manage只有自己伙伴即时invite，无公开接受协议；不编造pending接口或迁移 | blocked |

原始后端实现不可得；本批服务实现均为公开协议的adapted-port。验证的是固定原函数/完整协议消费者，不是从同名功能推测后端，也不是整应用移植。stopRound原分工分支在最小宿主明确抛未支持；本批只执行真实普通执行分支，不用成功stub掩盖分工缺口。

## 状态、权限与恢复边界

- 房间、群消息、事件和写操作回执保持原宿主分桶；伙伴profile/Home/私有preferences及领取回执仍在它的真实账户分桶。外部成员仅引用已有唯一Actor，不能提交foreignOwner或任意所有者映射。state校验同区域身份hash、真实归属、唯一真人owner和每个joined伙伴对应的joined真人。
- 原成员可带入自己已登记伙伴；群管理员身份不允许带入别人的伙伴。普通成员也不需借用管理员Actor。原setMembers有管理Actor代演路径，已属于本账户的admin伙伴仍可带入同账户伙伴；真人主人必须当前joined。
- 外部伙伴主人执行仍保存requesterAuthorization，并额外保存botOwnerAuthorization；其他人调用它时分别核验请求者及伙伴主人。群主身份不会得到伙伴owner工具权限。默认chat沿现有服务策略；重新加入重置chat，属于保守权限选择，不宣称已取得私有后端默认值实现。
- 维护任务确认账号撤权后取消旧执行；账号正本临时错误不被当作撤权，实际领取/心跳/交付仍503。新消息需要使用当下有效授权；旧执行、旧队列和自动续圈不获得新授权代次。跨主人延期任务尚未实现，因此拒绝该创建写入，不留下未绑定证明的延期任务。
- 停止自身伙伴写入round.stoppedBotIds，保留历史botIds和执行证据；不停止其他人的执行。请求发起人或当前群管理员可结束其有权控制的整轮；真正执行中的伙伴仍须确认cancel，未领取的直接取消。新请求是新轮次，不受旧轮的停止列表影响。
- 外部真人每个房间事务只收到一条最小actor通知，不因自己多个伙伴重复收到；真人离群收到最后一条成员变更，其后不再接收群消息。资料默认值更新沿已交付profileProjection，当前读者看到实时归属与显示名。
- 老JSON无外部伙伴时继续可读。新外部成员/主人证明/停止范围是增量字段，但旧服务的foreignOwner校验会拒绝外部bot，旧执行器也不理解停止范围：**回退须停服恢复本批前完整服务备份，不能直接运行旧服务读新状态或只改成员字段**。房间和伙伴账户分属不同桶，冷备不可只备份其中一方。

## 保留差异、缺口与实测边界

- **intentional-divergence（权限保守）**：伙伴重入后默认chat而非恢复tools；依据公开“重新加入不继承旧授权”要求，默认chat沿已有本地规则。若将来固定上游证据要求none，独立改默认策略，不自动提升旧用户权限。
- **blocked**：外部伙伴分工/自动讨论安排卡/项目目录及访客创建或继续分工。外部伙伴的普通消息、话题和其主人主动继续普通轮已验收，不借此声明全部群能力；groupDiscussionParity保持未声明。
- **blocked**：私有后端待接受邀请和历史伙伴owner迁移无可移植公开实现。仅支持已入群真人明确带入自己的伙伴，不新增任意账户的伙伴查找、公开分享或私有伙伴接管。
- 成员限额仍为7（含真人），沿原服务已有限制；真实服务集群锁、数据库迁移采用本服务单实例JSON原子事务，不宣称私有实现一致。
- 原消费者最小宿主不运行本地SQLite/Session/引擎，只替换OS边界和实际外部依赖；手机协议客户端、订阅器完整使用固定Git代码，未启动React Native原生界面或真实Agent/模型。当前正式OLume客户端是否拥有全部入口由D/总控单独验收。
- macOS Node22的HTTP、WS、JSON重启、文件实际字节通过。Windows/Linux未实测；本批未新增依赖、Shell、平台分支、进程或打包资源，沿既有Node/JSON路径；发布包与双平台验收由总控执行。真实部署、A/B公共合同、根版本/README/AGENTS均未改。

## 验证命令与证据

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-external-companions.ts
pnpm exec vitest run services/companion-cloud/external-companions.test.ts services/companion-cloud/external-companions-interop.test.ts --maxWorkers=2
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

实施前原完整manage及setMembers两个基线通过（external-companions-baseline.log），服务原入口403红灯（external-companions-red.log）。第一次全量45文件330项通过，随后增加实际原stopRound及进一步生命周期边界；最终结果与独立简化复核见下方CHANGELOG。日志仅保存在忽略的.codex-audit，不提交合成对象或任何凭据。

## CHANGELOG

- 外部已入群真人可带入自己的伙伴，按真实主人执行、撤权、退出和冷恢复。
- 补跨账户主力切换/停用、主人授权证明和旧轮次不自动刷新授权，保留资料/私有配置边界。
- 补原stopRound所需的只停止自己的伙伴与当前管理员全部停止语义，跨主人分工保留未完成状态。
- 完整回归 **45文件350项通过**，类型检查通过（external-companions-final.log）；随后复核补admin伙伴降权后的旧invite回执守卫，专项 **28项BDD +10项原消费者 =38项通过**（external-companions-focused.log）。独立原botGroupToolAuthorization **12项通过**（external-companions-upstream-authority.log）。简化后再完整回归。
- code-simplifier独立提交：将两处重复的伙伴可用性查找收为availableBot，确保一次解析归属；清除夹具未用导入，无权限/状态语义改变。类型检查及完整 **45文件351项再次通过**（external-companions-simplified.log）。功能提交 `4c5445e02d3aa7d0d970c3f361379f734a162564`；所有旧测试断言未改。
