# 2026-11-02 群解散终态专项

## 实施前基线

分支codex/cloud-group-dissolution基于个人列表 `f687c2f289adbe3504fc1e1ab0fc629962e9c2dd`。2026-11-02再次核验最新正式release仍为makecindy/cindy v0.1.121，固定 `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。原私有cindy-server #921源码/迁移不可访问，服务端适配公开合同，不声称直接移植原后端。

| 行为 | 固定源码/原测试 | OLUME落点 / 实施前状态 |
| --- | --- | --- |
| 当前joined owner、group、expectedRevision、独立能力协商 | chatServer.manage:2708、chatServerMembership.test、mobile chatServerClient.dissolve | model/groups/JSON；not-started |
| 永久终态/归档兼容、保留当前成员历史，已离群不恢复权限 | bot-group-chat.md:10–20；protocol-compatibility.md:623–651；ChatGroupSettings.tsx:39–41/249–258 | dissolved_at/by、requireRoomAccess；not-started |
| 取消普通/Thread/欢迎/延期轮与分工、邀请失效、拒绝旧结果 | 原manage retirePlanning/checkLease；原ChatResponseError及终态回执；服务已有维护函数 | groupRounds/plans/invitations/执行入口；not-started |
| conversation.updated带dissolvedAt停止规划、外部成员actor scope可见 | chatServer WS:1030/1065、snapshot:1125 | notice/notifySharedMembers；not-started |
| 已接受旧心跳之后合并排队重查并只中止一次 | chatServer.test.ts:2673–2700；完整checkLease/updateExecution/cancelExecution | 固定函数最小宿主+实际HTTP；not-started |
| 主人确认/手机直连dissolve/历史投影无未读 | Desktop ChatGroupSettings、mobile chatServerClient.dissolve/chatGroupView/chatUnread；远程资源转发 | 原消费者HTTP；not-started |

已阅读UI确认、管理入口、API、状态/权限、JSON、执行/分工维护、邀请/媒体权限、错误/回执/重连链。公开UI在解散后禁止继续成员管理或离群，保留隐藏入口与历史；本批不另造解散后退出流程，也不借此实现所有权转移。当前服务只有真人群主，不补造旧伙伴群主迁移。

先复现原心跳竞态，再记录服务红灯；任何未运行的原Electron/React/手机宿主与私有迁移不得记为通过。仅C服务与本专项文档，根版本/锁文件/README/AGENTS/生产不改。groupDiscussionParity继续关闭。

## 实施矩阵

| 已实施行为 | 本服务实现与证据 | 采用方式 |
| --- | --- | --- |
| joined owner、group、正整数revision与幂等事务 | groupDissolution.ts/model独立路由；角色/越权/错版本/字段/直接房间拒绝；丢回包与重启重试 | adapted-port |
| 永久解散身份/时间、archived兼容，不删历史 | GroupRoom.dissolved_at/by；snapshot/成员/消息保留，当前成员读历史；已离群仍403 | adapted-port |
| 取消普通/Thread/欢迎/延期执行与分工 | 同事务groupRounds.cancel、plans.maintain；proposed/running/waiting分工分别实测 | adapted-port |
| 邀请失效与旧结果/回执不能继续使用 | 邀请统一revokedAt；执行POST、旧claim回执、写入口在once之前校验终态 | adapted-port |
| 禁止取消归档/发言/反应/续轮/成员/授权，保留个人已读/隐藏 | requireNotDissolved；冻结业务状态，沿列表和已读独立权限 | adapted-port |
| 房间、主人与外部成员本人actor事件 | conversation.updated + dissolvedAt/dissolvedBy/revision；真实HTTP changes三scope验证 | adapted-port |
| 已接受旧心跳与解散竞态 | 完整原manage/updateExecution/claim/checkLease/cancelExecution；原测试场景最小复现及真实HTTP重现，后续只查一次/中止一次 | direct-port原函数，adapted-port宿主 |
| 原手机解散/历史/未读/个人隐藏 | 完整chatServerClient、chatGroupView、chatRoomRow；HTTP丢回包重启、版本只增一次、历史可读/未读归零 | direct-port消费者 |
| 附件历史与进行中上传 | 原对象授权链复用：已发布附件真实字节可读，prepare/旧PUT/seal拒绝 | adapted-port |
| 终态损坏拒绝与重启不续任务 | validateState拒绝未归档/非法时间或解散身份/活执行/未取消轮/未撤销邀请；保存后重启推进时钟仍无新执行 | adapted-port |

`groupLifecycleVersion:1`对应公开客户端dissolve能力探测，现已声明；groupDiscussionParity仍缺省。当前服务只允许真人群主，未创造旧伙伴群主数据或声称完成其迁移。`dissolved_by`是新增JSON字段，原有效旧数据为未解散群，缺失该字段仍可读；非空解散时间必须有匹配真人群主的身份及一致终态。

首次解散比对房间revision，保存时间、执行者、归档与revision；同operation回执在当前成员/owner角色再校验后返回，换operation不能绕过CAS或恢复群。进入解散终态后的所有执行写入、旧claim回执、普通业务写入均在读取旧幂等结果前拒绝，避免重放旧成功使客户端误认为仍获授权。已经进入历史的回复保留，不再接受旧执行交付。

外部成员原先只得到通用conversation.changed；本批在真正由未解散变为解散的事务中，给仍joined的外部真人本人actor发原客户端识别的conversation.updated。没有给非成员发送群详情，也未改变普通房间事件路由；历史/附件仍按当前成员权限判断。

## 命令与实际结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-group-dissolution.ts
pnpm exec vitest run services/companion-cloud/group-dissolution-interop.test.ts --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 实施前原心跳竞态最小消费者复现1项通过，`.codex-audit/group-dissolution-baseline.log`；原完整Electron测试宿主未运行。
- 实施前服务9项红灯，`.codex-audit/group-dissolution-red.log`；新增回执/附件边界后为11项服务BDD。
- 3项原消费者验证包含上述最小复现、实际HTTP心跳竞态和完整手机丢ACK/重启/终态投影，`.codex-audit/group-dissolution-focused.log`合计14项通过。
- 类型检查与完整 **37文件/247项通过**，`.codex-audit/group-dissolution-final.log`。
- 之前个人列表的两条能力断言随本批实际提供groupLifecycleVersion更新为支持解散；没有移除旧服务能力缺失时拒绝hide的断言，也没有改动原消费者断言来规避失败。
- 原函数通过固定Git tree生成，版权与Apache-2.0沿upstream/LICENSE；没有安装依赖、修改根版本/锁文件/README/AGENTS、启动原生应用或操作生产。

## 差异与未验证项

**群能力仍部分完成**：本批只完成当前服务真人owner的解散终态链；群主转让、外部伙伴与旧伙伴群主交接、访客分工、跨区域身份尚未完成。groupDiscussionParity继续缺省。不把归档冒充解散，也不把支持解散宣称为所有群能力已对齐。

JSON事务替代原私有后端迁移/数据库锁；停止分工沿已有stopped/当前运行step failed的模型，不声称其逐字段等同不可访问的私有服务。所有成员记录保持，解散后当前成员可以读历史/记已读/个人隐藏，原UI关闭其他管理与离群动作；不额外创造解散后的成员变更流程。

原桌面最小宿主用server UUID路由、真实snapshot HTTP和合成abortLane/retirePlanning回调；本地SQLite迁移、真实Agent/文件/规划器取消与完整renderer导航未运行。原心跳函数完整运行，迟到旧heartbeat之后重新检查真实服务的GROUP_DISSOLVED，确认只中止一次且不补发cancel-planning。原手机消费者完整运行，原生UI/系统权限/离线hook与经电脑远程资源端到端未运行，手机按维护者要求继续暂缓。

macOS Node22实际HTTP/对象字节/持久重启已验证；Windows/Linux未实测。新增生产代码仅TS/JSON，无新增平台Shell/进程/路径/图标/打包分支；生成器沿Node/path/Git。恢复旧版本须停服恢复完整旧备份，不能只删终态字段来让任务或邀请复活。

## CHANGELOG

- 接通真人owner解散、独立能力声明、永久身份/时间和归档兼容。
- 同事务停止所有执行、延期轮和分工、撤销邀请；拒绝旧回执与后续业务写入。
- 向房间与成员本人发送原客户端识别的终态事件；保留合法历史与个人列表操作。
- code-simplifier独立复核：群设置与解散写入共用requireNotDissolved，去掉重复终态判断，保持原错误码、检查顺序和全部断言；类型检查及37文件/247项再次通过，`.codex-audit/group-dissolution-simplified.log`。
