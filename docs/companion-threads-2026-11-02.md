# 2026-11-02 Thread专项

## 实施前基线

C分支`codex/cloud-threads`基于附件水位`b20201f8f3044c3bf2ee95fdd6d00095d92853a1`。2026-11-02重新核验makecindy/cindy正式release/tag v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`；8991 stars、Apache-2.0、pushed_at 14:27:24Z，identity confirmed，星数不评分。固定LICENSE沿用upstream/LICENSE；私有后端不可读。

本批只改C服务和专项证据，不改根宿主/contract/版本/README/AGENTS，不启动Electron、手机或真实模型。手机原生暂缓，groupDiscussionParity继续关闭。

## 行为与源码映射

| 行为 | 固定源码/原测试 | 本服务落点/实施前状态 |
| --- | --- | --- |
| Thread面板、分页/失败保留、引用/贴回入口 | renderer/features/bots/ChatThreadPanel.tsx、BotGroupThreadViews.tsx；register.ts:13792–13817可信IPC | UI只读；服务GET/POST threadRootId当前501，not-started |
| 主时间线/混合snapshot/Thread分开，root单独读取 | mobile chatServerClient.ts load/older/markRead/send；desktop threadDetail:1468、chatServerThreads完整投影及原测试 | model.page/snapshot/publicMessage，not-started |
| 真实源消息、独立Thread lane/上下文、同Thread输出 | chatServer.ts:2050–2295；chatServerThreadContext.test.ts完整合成服务/断言 | source.threadRootId贯通append/groupRounds/完成；not-started |
| 每伙伴每lane串行，不同主群/Thread/plan并行，精确executionId领取 | chatServer.ts executionLane/claimBesideRuns:2372–2470；ThreadContext原并发测试:330–375 | claim findQueued；旧实现按room+plan锁且新消息取消全群，需要反向修正 |
| 独立已读与主动关注，不自动关注 | chatServer markThreadRead/threadFollowing/writeReadState；mobile markRead；bot-group-chat.md:780–795 | group.reads兼容主时间线，新增可选threadReads；not-started |
| 贴回卡只保存来源ID，作者/正文/附件按权限读当前源，不唤醒伙伴 | botGroupChat.ts:215–262，botGroupThreadShare原测试，chatServer.shareToMain | 复用原parser/builder，服务校验来源、主时间线与接收人；not-started |
| 引用只能同话题或主时间线；不得引用另一Thread | mobile send:581，desktop quoteSnapshot；现有quote适配 | quotes.ts/state.ts需携带目标Thread；not-started |
| 重启/重连/撤权/停止/历史兼容 | chatHistory、Thread投影重试/reset与原测试；现有服务JSON/WS/lease | 保留当前权限入口，新增结构校验/BDD；not-started |

反向审计发现旧groups.test“插话自动取消”与v121同lane排队要求冲突。不能把旧测试当新基线：以固定executionLane/claimBesideRuns及产品规则§10为依据，新的普通请求不应取消正在运行的轮次；显式停止/撤权/归档仍取消。分工补充仍按已有singleSpeaker计划路径处理，Thread不进入主群计划。

先运行完整原Thread投影/贴回卡测试，再用原手机消费者与合成HTTP建立红灯。私有服务实现为adapted-port；公开纯函数/消费者尽量direct-port。编辑/删除等相关但未实施行为保留独立缺口，不把Thread部分接线称总能力完成。

## 实施与验证

| 已实施行为 | 实现/测试 | 采用方式 |
| --- | --- | --- |
| 群Thread写入、主/混合/单Thread分页、根回复数 | model.ts、threads.ts；threads.test.ts根/嵌套/跨群/私聊/分页边界 | adapted-port |
| 主群和各Thread按伙伴排队、不同lane并行、停止不串话题 | model.claim、groupRounds、完成append；10项BDD中的并发/顺序/精确claim/取消/重启 | adapted-port |
| Thread当前请求/根/回复附件、成功水位共享 | 原完整附件算法、真实HTTP prepare/PUT/seal/claim/complete；thread-interop.test.ts | direct-port消费者，adapted-port服务 |
| 个人话题已读和主动关注 | 可选threadReads，threadReadStates/writeThreadRead；不自动关注、只进不退、跨设备、访客与重启 | adapted-port |
| 原贴回卡parser/builder/operationId与完整11项原测试 | upstream/threadShare.ts、threadShare.test.ts、SOURCE.md、LICENSE | direct-port（只改测试导入路径） |
| 当前房间贴回来源校验、每人每条来源去重、不唤醒伙伴 | threadShares.ts、model；原desktop shareToMain实际HTTP | adapted-port |
| 原手机Thread发送/读取/引用/markRead、丢响应重启 | 完整mobile client；durable body实际HTTP保持threadRootId/content/mentions，只一条回复 | direct-port消费者，adapted-port服务 |
| 原旧话题预览与混合/主/Thread缓存页隔离 | 完整chatServerThreads、完整chatHistory，105条主群历史后按需6条补页；增量/重连/新实例恢复 | direct-port消费者 |
| JSON旧字段兼容与损坏拒绝 | state.ts；更早根、同话题输出、单lane运行、个人游标与根关系；旧无threadReads不迁移 | adapted-port |

群发言沿既有writeRoom/当前成员鉴权进入；threadRootId不能指向另一房间、Thread回复自身或计划/贴回控制卡，也不能用于私聊。Thread引用可引用同Thread或主群来源，跨Thread被原手机和服务双方拒绝。Thread不会进入主群的分工补充/自动讨论安排，显式Thread分工源被拒绝。

同伙伴的lane由plan_id、源消息threadRootId或主时间线派生；精确executionId领取也不能越过同lane的更早排队记录。创建时间相同时，同群沿JSON执行数组追加顺序，跨群以源上下文序号补充排序；因此同毫秒创建或重启不会随机跳过任务。完成回复从可信执行源继承Thread，客户端不能把它挪到主群。Thread成功水位仍按伙伴/grant/plan步骤共享，沿用上游已知限制；原算法会再次带上当前Thread文件，不据水位宣称已送达。

新普通消息不再取消原普通轮次。唯一旧断言变更为 `groups.test.ts` 的“插话自动取消”：先断言新任务不能抢领，再让旧运行任务正常完成，然后继续验证成员移除/显式停止拒绝晚到交付。另有独立主群重启排队BDD，验证先完成运行任务，再按顺序领取两个排队请求；没有删除撤权或取消覆盖。此前因新消息取消旧round导致的旧源PLAN_CLOSED也不再由这条路径产生；计划自身的状态/权限校验保持。

个人read.changed仅写当前账户的actor scope，不向房间或其他成员广播关注/已读内容；跨owner访客写入不会推进宿主房间游标。保留服务既有“同owner共享递增序号”的存储合同，所以宿主本人写actor事件仍会增加该owner的全局序号，不能把它说成已实现私有后端的独立物理游标。客户端通过scope过滤与个人元数据刷新恢复。

贴回fallback仍是低信任显示文本；实际作者/正文/附件由原投影按当前权限读来源，不把fallback里的名字/@当接收人或工具授权。只接受单份主时间线贴回卡与发帖人自己的mention，同一作者同一来源复用原帖，即使调用者换了operationId也不复制。原固定operationId重放仍保持冻结回执；内容冲突由原desktop入口报告alreadyShared。伙伴执行不能提交贴回控制卡，分工补充也不接受它。

## 命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-threads.ts
pnpm exec vitest run --config .codex-audit/thread-upstream.config.mjs --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 实施前5项服务红灯，`.codex-audit/threads-red.log`；完整原Thread投影35项和原贴回卡11项先于服务实现运行通过。
- 类型检查通过；27文件/165项通过（原141 + 10项服务BDD + 11项原卡片测试 + 3项实际HTTP消费者链），`.codex-audit/threads-full.log`。
- 原46项独立测试再次通过。原35项投影涵盖后台填充、去重/并发、失败退避、reset/旧在途结果、删除/编辑缓存失效等消费者语义；不等于本服务已经提供删除/编辑接口。
- 3项HTTP链：真实Thread附件与成功水位；完整手机Thread+原桌面shareToMain+完整预览；完整历史缓存混合快照/分页覆盖/增量/重连。桌面share入口的API/groupRoom/result/附件名称是合成边界，原动作体保持；手机消费者与Thread投影完整打包。
- Thread附件验证产物隔离到`.codex-audit/thread-attachments/`，避免与附件专项同时跑测试时覆写同一个模块；隔离后两文件6项互操作并行复验通过。
- 无依赖安装；源码/原断言许可证可追溯。根版本、宿主、lockfile、README/AGENTS未改。

## 保留差异与未验证项

- **部分完成**：本批完成Thread发送/读取/执行/已读关注/贴回/引用/附件/恢复链；消息编辑、删除与其服务端tombstone/历史增量尚未实施。原投影对编辑/删除的测试仅验证消费者，不可宣称服务端已支持。群入会事件、外部伙伴chat/tools授权分档、跨区域联合身份也仍未完成，groupDiscussionParity不开。
- 私有Chat Server不可读，Thread/执行/个人状态的JSON持久实现均为公开客户端合同适配。未新增本地数据库，不冒充移植私有后端迁移。旧无threadReads继续读取；新Thread记录不兼容不认识threadRootId的旧二进制，回退需停服并恢复同一份完整旧备份，不能直接删除字段。
- 上游完整`chatServerThreadContext.test.ts`已按固定源码阅读与映射，未运行其桌面生命周期宿主；并发/当前源/根与回复/主群排除场景以服务BDD和原附件算法实际HTTP复现。没有把假lane或合成完成请求称作真实Agent模型运行。
- macOS Node22与loopback实际HTTP已实跑；Electron/真实手机/UI截图/系统媒体缓存未实跑，手机原生按维护者要求暂缓。Windows/Linux未实跑；本批生产代码为TS/JSON/BigInt，无平台分支、shell、进程终止、图标或打包资源变更。Git审计工具跨平台路径使用path，生成配置转换为斜杠。
- 生产没有改动；邀请账户门禁仍来自总控已整合的独立候选，本分支只提交本批增量，不覆盖它。

## CHANGELOG

- 接通群Thread、每lane排队和同话题输出；修复新主群消息取消旧执行的历史差异。
- 新增个人话题已读/主动关注、原贴回卡与幂等、同Thread引用；重启和当前授权继续约束读取与重放。
- 移植11项原贴回测试，运行35项原Thread投影测试，增加10项BDD/3项真实HTTP原消费者链。
- code-simplifier独立复核：完成路径只解析一次可信源Thread；候选创建时计算lane，队列筛选复用它，避免每次比较重复扫描消息。没有改取消、授权、顺序、回执或原断言。简化后类型检查与27文件/165项再次通过，`.codex-audit/threads-simplified.log`。
