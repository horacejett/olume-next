# 2026-11-02 个人会话列表状态专项

## 实施前基线

分支 `codex/cloud-conversation-list` 基于入群事件 `02301e4397dedfb40b9b603c52eb5e3fa265da66`。2026-11-02 经 GitHub API 再核验 makecindy/cindy 最新正式 v0.1.121，tag直指 `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；仓库身份 confirmed，stars 8994、pushed_at 2026-11-02T14:49:10Z，仅作日期快照，不用于成熟度评分。私有 cindy-server #921 不可访问，服务端按公开合同 adapted-port，不声称原后端直接移植。

## 行为与源码映射

| 行为 | 固定上游 | 本服务落点 / 初始状态 |
| --- | --- | --- |
| 隐藏仅本人跨设备列表，不退出/删历史/影响他人任务 | bot-group-chat.md:10–20；protocol-compatibility.md:623–651 | Owner JSON个人状态；not-started |
| GET分页与POST CAS、成功回包/actor事件才改列表，失败重试 | chatConversationList.ts 完整源与6项原测试 | conversationList.ts/model，原消费者直接复制；not-started |
| 离群后隐藏不读snapshot；账号/区域隔离，代演不改账号订阅 | RemoveChatFromListButton.tsx；chatServer.manage:2702、Membership原测试 | 独立历史成员校验，不放宽roomOwner；not-started |
| 桌面原IPC管理入口、手机直连hide及list过滤 | chatServer.ts:2646–2706/3010–3040；mobile/chatServerClient.ts:306–384；useChatServer.ts:350–370 | 原完整manage函数与手机消费者HTTP互操作；not-started |
| 启动/重连、较新事件胜过旧页面、reset后新扫描 | chatConversationList.ts、chatServer.ts:1064/1080、useChatServer.ts:165–210 | actor scope/原投影/WS与重启测试；not-started |

已阅读上述入口、UI确认与导航、IPC、共享投影、HTTP写读、actor WS重连/错误、手机缓存清理与未读镜像。协议注明无新增channel、SQLite或原生依赖；本服务采用JSON，不复制客户端数据库。先运行完整6项原测试，再以服务红灯推进。

## 初始边界与风险

- 仅声明独立的 conversationListStateVersion:1，不打开 groupLifecycleVersion 或 groupDiscussionParity。
- 上游公开共享协议接受 hidden:false，但当前桌面/手机公开动作只有hide；未找到独立恢复按钮，不新增或声称此UI。不自行设定新消息/重入自动恢复规则。
- 个人列表资格基于当前账号真人的历史成员记录，既有历史/媒体/执行入口仍按当前成员权限校验。隐藏或恢复不恢复已退出成员资格。
- 原服务无列表数据的JSON作为空投影；新状态与幂等回执、个人事件同一事务。新增字段回退应使用旧完整备份，避免旧进程忽略新状态。
- 仅C服务与本专项文档。根版本、锁文件、README/AGENTS及生产不改；手机原生按维护者要求暂缓。完成前各项保持not-started。

## 实施与验收矩阵

| 行为 | 实现与证据 | 状态 |
| --- | --- | --- |
| 本人跨设备列表状态、独立修订，旧JSON默认空 | Owner.conversationList、conversationListPage/setConversationListState；两设备读写/重启/旧JSON测试 | adapted-port |
| CAS、幂等回执、同值不重复事件，旧回执不能覆盖新状态 | model独立路由与once；冲突、同operation换body、重启原回执、原消费者丢ACK重试 | adapted-port |
| 历史真人成员资格独立于当前访问权限 | hasListMembership；离群后可隐藏/恢复，snapshot和发送仍403；跨账号/区域/伪造Actor拒绝 | adapted-port |
| 只发本人human actor事件，不改变房间/执行 | 原事务event路径；访客/主人互不改变个人状态，运行中任务继续完成，房间存储严格一致 | adapted-port |
| 100条UUID分页、恢复记录与非法输入 | 102条真实HTTP状态；稳定分页，非法字段/修订/游标与持久借用条目拒绝 | adapted-port |
| 只接受成功回包或较新事件，重连与reset扫描 | upstream/chatConversationList.ts及完整6项原测试；实际WS延迟旧页、断线及RESET_REQUIRED | direct-port消费者，adapted-port服务 |
| 桌面manage及手机hide/list真实HTTP | 固定完整manage属性、完整chatServerClient/subscribeChatServer；离群无需snapshot，capability独立，旧能力拒绝 | direct-port原入口，adapted-port最小宿主 |

个人写入以账号真人为归属；使用本账号合法伙伴代演也不产生伙伴私有列表或替换human事件订阅。既有身份与区域验证在HTTP写入前完成，历史资格在同一JSON事务中重新校验；未改变roomOwner或媒体/消息/执行入口的当前权限要求。条目只保存UUID、hidden和revision，无消息副本。初次显式hidden:false也会产生revision1，已有同值维持原版本；这一JSON落盘细节为适配，私有服务未核验。

桌面最小宿主提供已是server UUID的路由、结果封装与事件回调占位，未执行原resolveGroup的本地SQLite迁移/注册链；完整manage原代码保持。手机完整原消费者与订阅器运行，WS只把TLS传输替换为loopback `ws`；原鉴权帧、事件、ack、断线重连及reset逻辑实际执行。没有把这些测试称为Electron、手机UI、TLS部署或真实模型验收。

## 命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
pnpm exec vitest run services/companion-cloud/upstream/chatConversationList.test.ts --maxWorkers=2
node --experimental-strip-types services/companion-cloud/verify-upstream-conversation-list.ts
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 完整6项原投影测试先通过，`.codex-audit/conversation-list-baseline.log`。
- 新增8项服务BDD先红灯，`.codex-audit/conversation-list-red.log`；实现后8项通过。
- 新增4项原消费者实际HTTP/WS链通过，`.codex-audit/conversation-list-interop.log`。
- 类型检查通过；完整 **35文件/233项通过**，`.codex-audit/conversation-list-final.log`。
- 两个早期测试预期已按既有服务边界修正：异区域请求返回REGION_MISMATCH而非空列表；个人事件推进账号共用head/cursor，业务房间/成员/消息及执行仍严格不变。未削弱权限和任务隔离断言。
- 无安装依赖、生产操作或根宿主/版本/锁文件/README/AGENTS修改；原代码版权与来源见upstream/SOURCE.md和LICENSE。

## 保留差异与未验证项

本批个人列表公开消费者链已落地；**完整群生命周期仍部分完成**。群主转让/解散、外部伙伴、访客分工、跨区域身份仍未完成；groupLifecycleVersion和groupDiscussionParity保持缺省。个人显式恢复只验证共享协议，未发现现有恢复按钮，不声称UI入口已存在；新消息/重新入群的自动恢复策略没有公开证据，本服务不自动变更列表状态。

当前room.head/snapshot.cursor沿已有账号全局事件序号，个人列表事件会推进该序号；房间消息、revision、成员与任务不变，其他账号无列表事件或内容泄露。这延续Thread已读专项已记录的游标局限，不声称room独立head。若后续调整游标，需独立迁移与重连审计。

未运行完整Desktop Membership宿主、renderer导航与手机React hooks/离线缓存/经电脑远程资源完整集成；这些已读源码并保留路径。macOS Node22 loopback已实测；Windows/Linux及原生应用未实测。新增生产代码仅TS/JSON，无新Shell、进程、路径拼接、图标或打包资源；原生成脚本沿用Node/path/Git。原生手机按维护者要求继续暂缓。回退需停服恢复旧完整备份，不能依赖旧进程认识新字段。

## CHANGELOG

- 新增账号个人会话列表状态、CAS与幂等回执，接通conversationListStateVersion:1。
- 历史成员离群后可移除列表；隐藏/恢复不授予群历史或改变成员资格和任务。
- 新增本人actor事件、稳定分页及旧JSON恢复校验，复用完整原投影测试和真实消费者。
- code-simplifier独立复核：以ListStateInput标记已通过边界校验的输入，写入函数直接接收确定类型，移除boolean强转；不改运行时逻辑或任何断言。类型检查及35文件/233项再次通过，`.codex-audit/conversation-list-simplified.log`。
