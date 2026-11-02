# 2026-11-03 默认资料共享投影专项

基于群成员资料 `3a9691cd79b323b7dbe39df3a7448ba7d818f9af`；C服务与本报告独立批次。固定上游makecindy/cindy v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`，2026-11-03 00:10 CST GitHub正式release/tag再核验，Apache-2.0沿upstream/LICENSE。私有服务不可访问，后端仅按公开消费者合同adapted-port。

## 实施前源码映射

| 行为 | 上游源码 | OLUME目标/初态 |
| --- | --- | --- |
| 可信账号资料刷新，不从设备缓存覆写 | chatServer.ts:824–887 register；2642 refreshProfile；profileEdit.updateProfile | model.refreshProfile + index可信readAccountProfile；已有，反向审计 |
| 伙伴名/头像仅主力发布 | chatServer.publishActorProfile +原头像生命周期消费者 | actors/:id/profile及PATCH；已有，反向审计 |
| 名称/头像影响所有投影与缓存 | chatServer.ts register registryKey注释、changed:583、WS:1000–1080 | 默认资料当前仅actor.changed通知自己；not-started |
| 远端成员重新读取有效资料 | mobile useChatServer.ts:156–202/276–326、chatServerSubscription与chatServerClient | 相关room及当前成员事件；not-started |
| 群覆盖优先、null回退最新默认 | protocol-compatibility.md:361–376；botGroupPresentation.chatGroupMemberName；原手机chatGroupView | 上批groupMemberProfile/成员投影；待真实事件链验证 |

当前GET快照已可读到最新默认资料，但其他账户没有资料变化推送，可能长期显示旧名/头像。此次只补派生投影失效通知，不修改账户服务正本、授权、组内覆盖、历史消息或群设置revision。先复现原refreshProfile入口及旧服务通知红灯，再实施；不开放新capability，groupDiscussionParity不变。

## 实施结果

| 已实施行为 | 实现/证据 | 状态 |
| --- | --- | --- |
| 默认名字或头像变化使既有房间投影失效 | profileProjection.changedProfileRooms比较本次事务前后Actor，model.write内通知；8项服务BDD | adapted-port |
| 同账户/跨账户/一对一/群有效展示 | 所有包含该Actor的既有房间，包含历史成员；无关房间无事件；member覆盖优先 | adapted-port |
| 对房间和本人actor通知，其他当前成员只收群ID通知 | conversation.updated（room及宿主actor）与既有notifySharedMembers（外部actor）；无资料、令牌或权限字段进入事件 | adapted-port |
| 原桌面刷新及伙伴头像发布 | 固定原完整refreshProfile、publishActorProfile与uploadPublicAsset；基线入口和真实HTTP | direct-port函数，adapted-port宿主 |
| 原手机缓存/展示随两种scope更新 | 完整原chatServerClient/chatServerSubscription，refreshHistory/load/chatGroupView；真人/伙伴 × actor/room四种真实WS场景 | direct-port消费者 |
| 冷恢复/重复刷新/错误不覆写/离群后隔离 | 持久事件回放；同值不产生新房间通知；正本失败/错误owner/离群、解散历史 | adapted-port |

所有新事件与资料写入在同一个JSON事务内保存，提交后才唤醒WS。房间事件使用conversation.updated及房间ID，原桌面actor scope也能按房间ID失效缓存。外部账号只得到conversation.changed及conversationId，重取仍走当前成员权限。通知接收者沿用已有sharedGroups/realtime，不因资料更新扩大读写范围。

仅比较既有Actor的name/avatar；初次创建、同值刷新、avatarSource变化、主力元数据不产生额外资料房间通知。nickname/groupAvatar、身份代次、历史作者、成员角色/授权、群revision及活动时间不变。默认资料属于账号/伙伴，解散或历史成员的群投影仍可显示最新默认信息，但不重新激活群、执行或邀请。既有owner全局seq设计使room.head随事件前进，这是游标变化，不是群设置revision变化。

## 验证

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-profile-projection.ts
pnpm exec vitest run services/companion-cloud/profile-projection.test.ts services/companion-cloud/profile-projection-interop.test.ts --maxWorkers=2
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

实施前原refreshProfile入口1项通过（profile-projection-baseline.log），服务6红1绿（profile-projection-red.log）。实施后8项BDD与5项消费者合计13项通过（profile-projection-focused.log），类型检查通过。全量结果及code-simplifier记录在交付时追加。

实际证据为macOS Node22、合成身份、loopback HTTP/WS、原公开上传字节与JSON重启；没有运行Electron窗口、SQLite/移动原生hook生命周期、真实图片选择/模型/IM或生产。测试只注入宿主网络/回调与本地读图；完整原函数及公开手机消费者来自固定Git tree，无新增依赖。Windows/Linux未运行，新生产代码仅纯TS/JSON比较与现有通知调用，不引入平台进程/路径/打包资源。原手机号鉴权等全服务联调由总控继续负责。

## 差异与缺口

- 私有后端不可见，通知类型与收件范围为公开客户端已有消费能力的adapted-port；不声称移植服务端广播实现。不存在新增capability或协议字段。
- 本批补完上批记录的跨账户默认资料通知缺口；未改变客户端每分钟/每五分钟注册或账号刷新频率。源账号尚未执行refresh或伙伴主力尚未publish时，服务不会猜测外部正本变更，也未新增后台账户轮询。
- 群主转让的公开入口和目标校验已发现，但原群主降级角色等私有行为未找到；未据此创作群主迁移。外部伙伴、访客分工及群全能力仍未完成，groupDiscussionParity保持缺省。
- 本批不增持久字段，旧服务可读取相同数据；回退只会失去后续资料广播，客户端仍可重新GET。既有账户/对象/群资料本身保持。

## CHANGELOG

- 将默认资料变化通知纳入同一事务，使相关房间及跨账户成员及时重取有效名称和头像。
- 复用原桌面刷新/发布与手机HTTP/WS消费者，验证覆盖优先、无关房间隔离和冷恢复事件回放。
- 完整伙伴云 **41文件/284项通过**，`.codex-audit/profile-projection-final.log`；之前所有群资料/对象/执行/邀请断言保持。报告所列13项专项全部包含在此全量结果中。
- code-simplifier独立复核：changedProfileRooms在没有姓名/头像变化时提前返回，避免心跳、已读等事务无意义扫描房间；所有原断言保持，类型检查及41文件/284项再次通过（profile-projection-simplified.log）。功能提交 `9cf517891bca2651154f4e7981e7c81a7654bd1d`。
