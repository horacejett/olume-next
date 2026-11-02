# 2026-11-02 群内昵称与头像专项

审计于11月2日开始，实施/验收于11月3日完成。分支 `codex/cloud-member-profile` 基于群解散 `ccbfcfc4b99163bfb168edf6caef64c828f3ba86`。本批仅修改C服务和本专项记录，不修改总控根版本、锁文件、README、AGENTS或宿主。

## 固定上游与实施前基线

2026-11-03 00:10 CST通过GitHub官方API再次核验：makecindy/cindy最新正式发布仍为 [v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，2026-10-30T06:31:54Z发布，tag直接指向 `727afb1ad6902176e2ec55254154b900c489a998`。许可证Apache-2.0；固定Git blob与 `services/companion-cloud/upstream/LICENSE` SHA256均为 `cfc7749b96f63bd31c3c42b5c471bf756814053e847c10f3eb003417bc523d30`。不以stars评估成熟度。

原私有cindy-server不可访问；本服务为公开合同的adapted-port，不称为私有服务代码移植。反向审计发现旧GroupMember虽然有nickname字段，但members投影始终返回null，且没有nickname POST；头像仅有全局Actor引用。实施前服务BDD10项失败、1项通过，证明未把现存类型当完成证据。

已覆盖桌面设置入口/IPC管理/图片验证/上传/账号切换、手机只读展示、身份/成员权限、JSON事务与恢复、对象回收和事件订阅。没有新增渲染状态、数据库或移动端编辑入口。

## 源码与行为矩阵

所有上游路径均相对于上述固定Git tree。

| 行为 | 上游源码/测试 | OLUME实现/测试 | 状态 |
| --- | --- | --- | --- |
| 本人/伙伴主人编辑，账号资料、群昵称、群角色、归属分离 | docs/product-rules/bot-group-chat.md:567；ChatGroupSettings；apps/desktop/src/main/maker-ipc/chatServer.ts:2646–2740 | groupMemberProfile.authorizeMemberProfile；member-profile.test权限/设备/区域/撤销 | adapted-port |
| POST nickname同时接受可选nickname/avatar、至少一项，未传保持 | docs/dev-rules/protocol-compatibility.md:361–376；原manage nickname/avatar | updateMemberProfile与model路由/once；空白、null、40 UTF-16码元边界、原子拒绝 | adapted-port |
| 图片文件头、尺寸、真实HDR转换、set/reset/keep与账号切换 | apps/desktop/src/main/profileEdit.ts、hdrAvatarToSdr.ts、ossPublicUpload.ts与原__tests__ | verify-upstream-member-profile.ts完整原34+9项；原函数体不改 | direct-port测试运行 |
| 原manage的7种头像场景 | maker-ipc/__tests__/chatServer.test.ts:408–451 | member-profile-interop.test复现参数矩阵；完整原manage/validateAvatarUpload，注入网络/解码边界 | direct-port函数，adapted-port宿主与场景 |
| 独立groupMemberAvatar能力、有效头像与昵称投影 | chatServer.ts:848–851/1613；packages/maker-shared/src/botGroupPresentation.ts | model.members、/me；对象服务可用才声明1；默认/群覆盖与手机展示 | adapted-port服务 |
| 原公开上传到业务提交与失败恢复 | ossPublicUpload；原manage上传前后current检查 | 完整原uploadPublicAsset经真实HTTP；丢ACK、上传503、切账号、JSON冷恢复 | direct-port消费者 |
| 资料通知与手机重取投影 | apps/mobile/src/chat/chatServerClient.ts、chatServerSubscription.ts | 完整原手机模块与真实WS；3scope持久变化检查 | direct-port消费者，adapted-port事件服务 |
| 群引用保护、最后重置回收、历史成员保留 | 原上传/提交生命周期；本服务既有avatarLifecycle策略 | referencedAvatars含所有群成员；域名迁移/移除/解散/冷恢复/孤儿回收 | adapted-port |
| 完整Electron窗口、原生手机/实际账号联调 | 原renderer/navigation/系统图片选择和解码 | 未运行，维护者仍暂停手机原生工作 | blocked（运行条件/授权范围） |

## 行为与边界

`POST /conversations/:id/nickname`接受 `{operationId,actorId,nickname?,avatar?}`。nickname为null或trim后至多40码元的字符串，空白归一化null；avatar为null或当前账号已经密封的本对象服务公开头像URL。拒绝其他字段。目标必须当前joined、未停用，归属于调用账户；群主/管理员不能代改其他人的资料。同账户设备或已归属该账户的代演身份不改变账户所有权判定。身份与目标资格在once前检查，移除/停用/解散后的旧回执不能恢复写权。

只有值实际变化才增加群revision并发membership.changed；账号全局name/avatar、accessRevision、既有消息作者/入群来源快照、执行授权和房间活动时间均不变。新增JSON groupAvatar可缺省，旧昵称读取生效；groupAvatar null回退当前Actor.avatar，name使用群昵称，displayName保留账号名。原手机chatGroupMemberName自动将伙伴显示为“群助手 (群主昵称)”。

组内成员变更通知沿既有房间scope、宿主本人actor scope及外部成员本人actor scope；外部成员收到conversation.changed后重取。资料与事件/回执同一JSON事务。普通重复操作返回首次结果，后续新值不会被旧回执覆盖；旧头像被重置且回收后仍可读取原回执，但不重新建立引用或发事件。

头像更新复用原对象归属/密封校验与引用宽限期。所有群成员记录（含移除、离群、解散后的历史记录）的覆盖头像都算引用；跨账户群的访客头像由访客拥有。最后引用清除后才启动回收宽限期。默认retain策略不改；只有显式companion-only策略回收已密封孤儿。公开上传失败留下pending项按既有15分钟期限回收；切账号后的已上传未提交对象按孤儿宽限期回收。测试推进16分钟并检查对象JSON条目确已删除，未仅用公开404推断回收。

## 差异、恢复与未完成项

- **intentional-divergence**：avatar写入限定当前对象服务、同账户、已密封URL，不开放任意外部HTTPS URL。理由沿用既有对象安全与回收边界；官方原上传消费者可用。域名迁移后已有引用读取/回收保护保留；新写入须重新上传当前域名。后续需外部OSS时应注入明确归属验证，不可直接取消校验。
- **adapted-port**：私有服务数据/并发实现不可见，使用现有单实例JSON事务、严格字段验证、幂等回执、只在实际变化时递增revision。请求没有expectedRevision，不添加新CAS要求。不把本地存储实现称为上游数据库迁移复用。
- 账户默认资料刷新仍沿原refreshProfile通道；群快照读取最新默认头像。跨账户默认资料变动的主动推送未在本批新实现，仅本批群资料变动三scope通知已验证。
- 完整Electron宿主/SQLite迁移/renderer编辑器/系统图片选择未运行。真实HTTP消费者使用原完整manage、原validateAvatarUpload及原uploadPublicAsset；nativeImage解码注入1×1测试边界，与原manage测试相同。完整profileEdit测试另外使用实际sharp 0.35.3进行HDR转换，依赖来自已安装只读上游环境，没有新增或安装依赖。
- macOS Node22、loopback HTTP/WS、PNG原字节和重启实际验证；Windows/Linux未实测。新生产模块只有TS/URL/JSON，无新增Shell、平台进程、图标或打包资源分支；生成器通过Node/path/Git且Sharp保留外部原生解析。跨平台原生解码环境仍未验证。
- 回退需停服恢复前一完整数据备份或显式清理本批群字段；旧版本忽略群引用后启用companion-only回收可能删除仍被群使用的头像，不能直接降级后继续回收。
- **群功能整体仍部分完成**：群主转让、外部伙伴、访客分工等仍为not-started；groupDiscussionParity保持缺省。不得把本批资料链交付等同全群能力对齐。

## 验证命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-member-profile.ts
pnpm exec vitest run --config .codex-audit/member-profile-upstream.config.mjs --maxWorkers=2
pnpm exec vitest run services/companion-cloud/member-profile.test.ts services/companion-cloud/member-profile-interop.test.ts --maxWorkers=2
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 上游完整测试 **43项通过**（34 profileEdit +9 ossPublicUpload），`.codex-audit/member-profile-upstream.log`。最初打包Sharp失败；后改为上游已安装Sharp绝对路径external，并从固定Git blob提取原测试使用的icon.png/bgicon.jpg/PQ图片夹具，保留全部原断言。产物仅在ignored audit目录。
- 原manage实施前7种场景通过，`.codex-audit/member-profile-manage-baseline.log`；服务初始10红1绿见member-profile-red.log。
- 本批 **12项BDD +12项消费者 =24项通过**，`.codex-audit/member-profile-focused.log`。包括原7场景、真实上传/手机显示、3种失败/恢复、真实WS及旧回执/角色/对象生命周期。
- 根服务TypeScript检查通过；伙伴云完整 **39文件/271项通过**，`.codex-audit/member-profile-final.log`。旧断言没有因功能实现被删除，跨对象归属错误按既有防枚举404校准测试。
- 原生应用、真实模型/ASR/IM、生产账户/密钥/云配置均未操作。总控负责根版本与部署。

## CHANGELOG

- 接通群内昵称/头像入口、独立能力与有效成员投影。
- 群引用纳入头像回收保护，支持旧JSON、冷恢复及严格当前资格的幂等回执。
- 保存原公开图片/上传完整测试，验证原桌面入口、完整手机消费者与WS。
- code-simplifier独立提交：将多层flatMap头像收集改为显式账号/群/成员遍历，保留引用顺序、去重、历史保护和所有断言；类型检查及39文件/271项再次通过，`.codex-audit/member-profile-simplified.log`。功能提交为 `232c8ed8329102eb9967027dc5032e58388452f6`。
