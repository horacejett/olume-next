## 0.1.24 投稿身份与受限组织发证整合

02:02:16再核验v0.1.121/727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0。根真实入口发现discovery缺失及内部sub与公开membership不一致，保留原登录签名/sub并增加显式协商；映射见[membership报告](upstream-parity/membership-discovery-2026-11-03.md)。A e7d77654bd3e49ec7b32652e87da2396a469ae12的11文件及route按散列串行接入，原消费者字节保持，交接patch规范为零上下文并保存原散列。

`pnpm typecheck`全部通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`89文件999通过/1失败。唯一头像测试在身份类型变更后仍复用旧令牌；保留旧token401，并重新登录测org头像写入403。随后`pnpm exec vitest run apps/account-service/src/__tests__/{avatar-presets,cloud-authenticate,connection-tokens}.test.ts apps/account-service/acceptance/connection-tokens-http.test.ts services/runtime.test.ts --maxWorkers=2`5文件91项通过；账户最终typecheck通过。原Connection provider4项包含在前述完整轮内，不重复计数。

发布smoke新增每次启动GET/HEAD discovery、每次PKCE新登录claims及缺authority默认503/未认证401断言。没有更改既有状态文件格式、配置或生产密钥；816bd6b49同SHA99文件macOS/Ubuntu全部发布/冷恢复通过，02:19新机切换并公网复验；详细manifest/备份见部署台账。code-simplifier保持现有会话函数与Connection分层，没有新依赖/框架。完整组织目录、授权管理、独立keyring与接收服务仍缺，个人投稿UI和市场持久服务正在独立专项完成，不把本批接口当产品已可用。

## 0.1.23 共享讨论与分工整合

01:32:05官方GitHub API核验正式release/tag仍v0.1.121/727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0；未发布main e1bed8973a72a7555405fccc297ecf832851a05e不引入。C5b47da951e7e830f045572a1ad8e13fa3af6e930与6376e4c80顺序整合bd617eb43/e29d56dca，仅伙伴模块与专项文档；现有readAccountAuthorization/groupSingleSpeaker宿主接线足够，无新依赖/框架。完整映射与保守差异见[共享计划](companion-shared-plans-2026-11-03.md)。

`pnpm typecheck`全部通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` **86文件963项全部通过**。包括上批设备计时fixture和新增两组共享计划/原消费者回归；专项固定工具授权12项已通过不重复跑。服务为adapted-port，原计划入口/状态机与工具/lane消费者验证不冒充私有后端源码或完整桌面引擎。

根新增`deployment-shared-plan-smoke.mjs`，通过真正编译宿主创建两个独立合成伙伴，外部真人发起两步计划，完整冷恢复后重新登录，按chat→owner领取/交付/继续并验最终done和内部证明不外露。无实际模型调用；67b6ea09e同SHA99文件clean包macOS/Ubuntu全部通过，01:38已部署并公网复验。code-simplifier复核保留独立授权小模块、现有状态机与测试host，不额外重构。旧binary不能读取新增外部创建者与授权快照，回退须核对完整恢复目标及快照后撤权，不直接降级或只删字段。

## 0.1.22 个人账户安全整合

固定v121/727afb1ad6902176e2ec55254154b900c489a998与原auth-client源码链见 [账户安全映射](upstream-parity/account-password-sessions-2026-11-03.md)。A89c436be5整合9f075aea9；service与operations两个补丁内容及修改前后SHA全部验证，保留当前根20/21接线，账户0.0.23。公开上游没有独立密码修改合同，本批是intentional-divergence的OLUME扩展。

`pnpm typecheck`全部通过，新增integration目录纳入标准root tsconfig；最后 `pnpm exec tsc --noEmit -p tsconfig.json`通过。全服务首轮84文件 **932通过/1失败**；服务策略未改，失败来自已有TTL70ms与idle80ms在25ms维护tick竞争，可能先得4408。单独使用正常idle窗口的到期fixture后 `pnpm exec vitest run services/device-link/service.test.ts --maxWorkers=2` **29/29通过**，原关闭码断言都保持。`pnpm exec vitest run --config apps/account-service/integration/account-security.config.ts` **10/10通过**，含真实PKCE/HTTP/WS、原地恢复拒绝回退、同版全冷恢复两项。29项与932有重叠，不能相加声称971条不同测试。A的固定原auth-client131项未改，不重复运行。

根发布smoke新增第三个独立合成账户：改密后两个设备access/refresh拒绝、旧密码失败、新密码可登录；全部退出后仍用新密码重登；同版完整冷恢复保留新密码/身份且旧会话不复活。最终81a8d61c3828c6317f3de5de09dc679954da73b5的99文件干净包在macOS/Ubuntu全部通过，同时覆盖外部伙伴真实归属/权限的全冷恢复；01:24已部署。21只完成本机clean包，合入22统一验收和切换。

公网PKCE/WSS/媒体/名片/公共目录及changes.head复验通过；两个账户安全接口收到空正文均400，随后原会话仍200。未在实际服务器执行用户改密或全设备退出操作；这些写行为证据来自同SHA隔离发布包。实际目录、manifest、冷备和边界见[部署记录](alicloud-deployment-2026-11-02.md#0122-实际部署2026-11-03-0124)。01:22:35再次核验正式release/tag仍v121/727afb1ad；没有引入未发布main。

code-simplifier保留A证明/提交及纯恢复守卫小模块，无新依赖/框架。原地恢复不静默拼接凭据，空目录灾备边界如实保留；密码UI尚由A独立接续，不能把API部署当完整产品路径。

## 0.1.21 外部伙伴普通执行整合

2026-11-03 01:01官方GitHub API核验正式版仍v0.1.121/727afb1ad6902176e2ec55254154b900c489a998、Apache-2.0；未发布main e1bed8973a72a7555405fccc297ecf832851a05e不引入。C功能4c5445e02与独立简化db04f50c0整合为8ccf9475d/2f41c4cf8，仅消除invitationAccount重复import的文本冲突，保留当前根接线。

`pnpm typecheck`全通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` **82文件912项通过**。C原工具授权12项及全消费者证据见[外部伙伴映射](companion-external-companions-2026-11-03.md)。本批服务是公开合同adapted-port，消费者使用固定原函数；不是复制私有后端。

根发布smoke新增第二账户自有伙伴入群、正确ownerActorId、群主越权授予tools拒绝、实际主人授权、原宿主转让/离群后外部伙伴仍joined及全冷恢复保持归属/授权。本机clean 5fda59613053294998c5328593d59e06d540ee1d发布/全恢复通过；未单独跑Linux或部署21，将随22最终同SHA包统一验收。外部讨论/分工继续501，groupDiscussionParity未开启；旧binary不能安全读取新foreignOwner/停止范围，不直接降级。

## 0.1.17集中验收（2026-11-03）

## 0.1.20 群主转让与默认资料投影

固定v121/727afb1ad6902176e2ec55254154b900c489a998、Apache-2.0，C在11月3日00:35再次核验最新正式release。默认投影9cf517891/6a607c8f2→6a67d5212/4c22617d6；转让2c9c418b9/764915980→1aa3dc030/f389cdd9d。映射及来源分歧见 [投影](companion-profile-projection-2026-11-03.md) 和 [转让](companion-group-ownership-2026-11-03.md)。

总控 `pnpm typecheck` 全通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` **80文件874项通过**，含完整原消费者/HTTP/WS预检、跨成员事件、冷恢复及回执/撤权。未重复前批未改的1616模型原包。code-simplifier保留独立角色目标检查和离群清理helper，无新框架/依赖。

实际发布smoke新增第二合成账户入群→转让→原数据宿主离群→旧邀请失效/手机head→全冷恢复后新主仍owner/原主与伙伴left→新主解散；干净同SHA0138012502f8d3477e9253ef4f393f2b5d414efb的99文件发布包在macOS/Ubuntu全部通过，00:58已启用。公网PKCE/WSS/媒体/名片/目录及changes.head/分页cursor复验通过；临时设备清理，未在公网创建演练群。私人伙伴工具权不随群角色转移，公开资料通知只给合法当前成员，已离群宿主不再收到后续群事件。旧binary不能加载新owner状态，不能直接回退。外部伙伴/访客分工和原生UI仍未完成。

## 0.1.19 公共目录整合

A交付0c8bb0d0c整合为b3021a526；runtime补丁按0e9c713b7基点前后SHA验证，model-providers版本0.0.1由总控应用。固定v121/727afb1ad6902176e2ec55254154b900c489a998的114文件散列一致，旧V4公开快照散列一致；来源/缺口详见 [公共目录映射](upstream-parity/model-catalog-2026-11-03.md)。

`pnpm typecheck`全通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`76文件832项；`pnpm exec vitest run --config services/model-catalog/upstream-tests.config.ts`61文件1643项通过。两组含相同27项公共服务测试，不重复累计。原账户V5测试仍通过，真实发布smoke增加匿名V6/V5和账户未认证401；同SHA clean双平台/全恢复通过，00:47部署并用公网当前客户端parser/source验V6/V5、ETag/HEAD和LKG恢复，账户接口仍401。

code-simplifier审阅静态快照准备与HTTP模块，保留原parser/projection/source预算/LKG，没有自创模型路由或新依赖。服务私有冻结V1–V4仍缺，手机/真实推理均未验；当前client38群昵称可达、群头像UI缺失已登记D，不混用固定v121消费者与主线实际入口。

## 0.1.18 群内资料与TURN验收

- 上游再核验：2026-11-03 00:10 CST，正式v0.1.121/727afb1ad6902176e2ec55254154b900c489a998、Apache-2.0不变，C完整来源链见 [群资料映射](companion-member-profile-2026-11-02.md)。群资料232c8ed83/3a9691cd7串行整合为6d2f7b324/6b90b1d08；TLS探针1b0acdb5e整合为f0a574234。
- 群nickname/avatar、当前本人资格、原幂等回执、群与账户资料隔离、对象归属及所有历史群引用，沿原消费者和现有JSON事务适配。服务私有实现不可见，不称直接复制私有云；原profileEdit/ossPublicUpload43项、完整桌面manage/手机模块消费者保持。
- 总控 `pnpm typecheck` 全通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` **74文件805项通过**；原头像/上传 **2文件43项通过**。日志 `.codex-audit/{typecheck,test,member-profile-upstream}-0.1.18.log`。真实发布入口/完整冷恢复新增群昵称、头像URL与原字节断言，99文件干净发布包同SHA在macOS/Ubuntu通过全恢复，00:29新机已启用并公网复验。
- code-simplifier仅复核新模块/引用遍历，无额外架构改造。旧binary不理解群头像引用，回滚不能直接启动旧回收逻辑；须兼容修复版或完整隔离恢复。Electron/手机/真实图片选择仍未验。
- TURN公网严格三传输已通过并正式启用ICE，具体来源、配额、工具散列及回退边界见部署台账。通过不等于任意NAT/手机远控完成。0.1.17已实际部署，不再记为待接入口；B额度中止后由总控完成入口/完整冷恢复。

23:58官方GitHub核验最新正式release/tag仍v121/727afb1ad6902176e2ec55254154b900c489a998、Apache-2.0；未发布main5b12f32cffb4b43fd7df2a9af1ce8f164b1d0fd0不合入。C 36d/023/15b9/f687/5843/ccb按依赖串行整合，B5856与b542共存夹具整合；SharedTask八文件patch逐一核对before/after SHA后应用，未重放会话补丁。A external/mapped/independent四层来源与实际二进制指纹可复现，根脱敏诊断保持。

- `pnpm typecheck`全部通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`72文件781项通过；`pnpm --filter @cindy/device-link-relay test`4文件45项通过。
- `python3 -I -B deploy/alicloud/test_turn_independent_public.py --tools-dir .../synthetic-coturn/bin --openssl /opt/homebrew/opt/openssl@3/bin/openssl --output ...`13项通过，93.966秒。真实公网结果另见部署记录，TLS没有通过。
- C原函数/完整手机HTTP消费者、解散心跳竞态与恢复证据在三个专项报告。B独立patch验证包含原SharedTask118项；根781项覆盖实际统一宿主PKCE、最终会话核验、真实分片/媒体撤权。没有运行Electron/手机或付费模型。
- root发布smoke新增个人隐藏与解散终态完整冷恢复。首轮因验收脚本将snapshot的dissolved_at误写为事件的dissolvedAt而失败；按实际公开合同修正断言，没有修改产品响应来迎合脚本。最终结果另记。
- code-simplifier复核保持事件/个人列表/解散/任务权限/媒体模块职责，业务沿单一JSON事务和原队列；原MediaStore只加可选同步授权边界，无新增依赖/第二执行引擎。SharedTask默认关闭且不能只凭module存在标上线；实际入口/冷恢复继续补。

总控补记：B在00:06因usage limit中断，后续入口工作未落代码，总控接管。沿既有createCloudRuntime布尔选项，在统一server.ts显式sharedTasks:true；不新增环境开关/运维权限或借keyring自动开启。库默认false仍保留，回退可构建同格式关闭入口的修正版，不允许用旧binary解释新群终态。

最终根typecheck通过；dirty开发发布fc8125a3b/sourceDirty=true再次完整smoke通过，增加独立mjs辅助模块验证真实start.mjs的双账户创建/邀请/加入/会员身份、跨账户真实媒体字节、完整冷备携带shared-tasks.json，以及恢复撤销所有会话后任务closed、旧guest/invitation/media票据拒绝。个人列表/解散断言修正后同轮通过。干净同SHA/macOS/Ubuntu结果另记，当前尚未将这些源码证据写成实际部署。

## 0.1.16集中验收

固定v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998 / Apache-2.0基线延续23:18核验。C 81ac82a77/2f557c6f0串行合入0b6b7bf3b/e27a8237b；只解决model.ts重复invitationAccount import，保留根旧账户proof并新增ReadAccountAuthorization。B f9aad3f05元数据合入b35b5b8b7，按精确patch应用普通投递核验器/根runtime及真实合成会话fixture。映射见companion-guest-access与session-delivery-fence报告，服务仍为公开合同adapted-port。

- `pnpm typecheck` 全部通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` 61文件661项通过，此结果在最后普通路由patch前。补丁后 `pnpm exec tsc -p tsconfig.json`、账户typecheck以及 `pnpm exec vitest run services/device-link services/runtime.test.ts --maxWorkers=2` 13文件263项通过。
- 固定 `verify-upstream-guest.ts` 及生成vitest配置，12项原授权断言通过，服务套件含完整原manage/current-authority消费者HTTP互操作；未运行完整Electron私密文件隔离链。
- `python3 -I -B deploy/alicloud/test_turn_public_smoke.py` 16项通过；错误仅输出限定STUN数字/阶段/系统枚举，测试验证远端自由文本/用户名/地址不泄漏。真实公网486分配配额拒绝已经记录，重启仍重现；完整矩阵未通过，没有变更配额。
- code-simplifier复核保留现有状态机与名义字段：访客proof只来自持久成员/可信账户hook，公开响应剥离；临时账户读故障保留租约但拒绝执行，确定代次撤权不可复活。最终投递共用一个同步函数，真实宿主无条件接sessions事实，不依赖RSA/keyring，未新增缓存/存储/依赖。
- 新群默认chat，旧JSON缺字段保持none为有记录的保守迁移分歧。外部伙伴加入、跨owner执行、访客分工、入群事件、跨区域、完整群讨论及真实模型/客户端仍缺；新chat/tools状态不自动交旧binary解释。clean双平台演练/发布与真实运行结果另记。

## 0.1.15受限管理工具验收

23:18再次查询官方GitHub release/tag/LICENSE，仍v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998 / Apache-2.0（LICENSE blob d645695673349e3947e8e5ae42332d0ac3164cd7）。

A ec399b817/2f58581b7/c3b6bb388已依序整合4af5b84cd/7ca917de4/8259ccbab。root固定安装脚本锁定实际current14，先复制root私有副本并验SHA，sudoers最后生效；回退只撤销本次委派。代码映射和显式运维分歧见account-key-admin报告。macOS及Ubuntu各26/26合成检查，sudoers与sh语法通过，根TypeScript通过；实际安装及真实密钥初始化仍待管理员入口。测试失败/修正证据不隐藏。

0.1.14 clean08ec661e4已双平台发布恢复演练通过并部署，公网HTTPS/WSS/媒体复验通过；详见部署记录。普通非scoped路由目的注销竞态已另外派B修复，旧WebRTC离线链也不承诺即时撤销。

## 0.1.14 集中验收

2026-11-02T14:46:26Z再核验正式基线v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998 / Apache-2.0。B分享、委派、账户接线、keyring及会话投递补丁按顺序串行整合；C水位及Thread四提交整合为68964da25、2e342b706、494bea323、f55dba313。私有后端仍是公开合同适配，原协议/纯函数/原测试直接复用。

关键映射与状态：`provider-account-integration-2026-11-02.md`、`identity-key-lifecycle-2026-11-02.md`、`provider-session-fence-2026-11-02.md`及Thread专项报告。B补丁依次应用原账户→keyring→会话复核；会话fixture仅整理缩进。根另外在真实编译产物smoke加入主群排除Thread回复、线程回复历史/读水位/关注和冷恢复断言。

- `pnpm typecheck` 全部通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` 59文件642项通过（最后会话竞态补丁前的全量结果）。
- `node services/device-link/verify-share-upstream.mjs` 固定原分享134项通过；`node --experimental-strip-types services/companion-cloud/verify-upstream-threads.ts` 及生成配置46项原Thread断言通过。
- `pnpm smoke:deployment` 开发产物通过，包含独立密钥init/rotate/冷备/恢复和Thread队列；该结果的metadata为dirty source 62c278e9d，不能冒称干净0.1.14发布。
- 最后G→O/O→G迟到帧补丁先受控复现失败再修复；来源FIFO屏障复核同步双方会话，不依赖定时器碰巧关闭socket。根最终 `pnpm typecheck` 通过，`pnpm exec vitest run --maxWorkers=2 services/device-link/provider-account-integration.test.ts services/device-link/provider-sharing.test.ts services/device-link/provider-delegations.test.ts services/device-link/provider-direct.test.ts services/runtime.test.ts` 5文件117项通过。
- code-simplifier复核沿用既有账户实例锁、keyring小模块、统一生命周期和队列通道计算，不新增存储框架/依赖。签名与登录密钥用途隔离，普通启动不生成密钥；无密钥/故障时动态关闭分享，不能用路由存在宣称启用。
- 保留差异：O/M委派重启失效，已离线WebRTC不承诺即时撤销；跨区域、shared-task完整服务、guest Bot/完整群讨论、实际模型及手机均未完成。keyring旧快照空目录恢复须核对之后轮换/撤销，不宣称required标记可以抵御整个数据目录回退。Linux干净发布、实际部署和固定管理入口另记。

## 0.1.13 集中验收

2026-11-02T14:27:09Z重新核验最新正式版本v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998、Apache-2.0。C反应b0fec0202/3c528d1e7与引用b26fd126e/c275ef7b4分别串行合入aa0ffac29/ea8532982/e2ac4229f/b5aff9cc7，未覆盖上一批账户邀请钩子。完整源码映射、采用状态与限制见反应/引用专项报告。

- `pnpm typecheck`根及全部相关包通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` **46文件465项通过**，包括15项移植原引用测试、真实原消费者HTTP及历史缓存互操作。
- 固定源码生成的原反应断言3/3、原手机引用发送断言2/2额外通过；仅合成API/设备依赖，没有启动Electron/手机。
- 账户恢复新增“先遗漏已重新启用的身份、再从旧快照带回UUID/代次”的红灯。现要求当前V5账户都仍存在且代次不倒退；账户全回归随465项通过。隔离空目录恢复仍需核对快照后安全决策。
- 发布smoke验证反应count/me、引用内容与分工卡经全冷备恢复不变，同时保留邀请签名/代次链。首轮在旧来源消息建立plan失败：新引用已取消旧轮次；本批改用最新引用消息验证卡片与恢复后通过；这不证明旧轮次取消符合v121，普通群消息按主群/Thread排队仍是已登记差异，由C继续修复。clean同SHA macOS/Ubuntu完整演练均通过，实际部署见部署记录。
- code-simplifier：反应聚合、引用校验保留小模块；当前身份和一次性回执仍先验证。引用保留原函数体与许可证，仅适配边界类型；JSON及既有事件恢复模型不重写。
- 未完成Thread、附件投递水位、跨区域及guest Bot、完整群讨论；不开放groupDiscussionParity。旧服务不能无损读取所有新增卡片/状态，回退继续要求停服与一致快照，不能直接降级binary。

## 0.1.12 集中验收

固定上游v121与账户/邀请映射见 [本批集成说明](account-invitation-integration-2026-11-02.md)。C邀请及账户守卫4提交串行为6240d845f、46652393e、cd2c2a664、935ee3423；A公网验收工具b16540f55串行为5eb4918e4。

- `pnpm typecheck` 根及全部相关包通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` **41文件434项通过**，包含真实原桌面/手机邀请消费者合同。
- 新账户视图/代次/旧快照限制先红后绿，21项定向通过；真实PKCE/JWT两账户邀请停用与恢复、明确重新签发及冷恢复共20文件146项通过。
- `pnpm smoke:deployment` 增加真实编译产物邀请创建、全冷备、恢复后同token回执及预览，开发包通过；clean同SHA d7e39c414的macOS/Ubuntu与部署已通过，详见部署记录。
- `python3 -I -B deploy/alicloud/test_turn_public_smoke.py` 12项通过，后续脱敏诊断扩展15项与根typecheck也通过。实际公网首轮本地打包错误已修复，重测明确INCOMPLETE_TRANSFER，均自动关闭ICE；不隐去失败、不以401或本机20/20替代公网数据转发。
- code-simplifier保持原事务、模块和构建器；V5状态视图仅返回active/generation，未暴露会话或凭据。旧版本自动回退及旧生产切流未执行。

## 0.1.11 集中验收

固定正式上游v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998（13:15Z再次核验）、Apache-2.0；账户私有后端没有公开源码，本项为有映射的intentional-divergence。A合同22c424b44与实现42366fed9分别串行为0ab51b727/eca091f8b。详细入口映射与旧loader证据见 [V5合同](account-status-v5-2026-11-02.md)。

- 根full-backup的账户check仅接受schemaVersion=5且无待迁移；没有放宽旧格式创建或让旧工具理解新状态。新增完整宿主BDD验证停用状态/密码/身份冷恢复、旧会话撤销和显式enable；V4拒绝创建后原密文/锁状态不变，显式启动迁移才生成V5及原密文备份。
- `pnpm typecheck` 根及全部包通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` 37文件410项全部通过。新增两项先因旧schema门禁失败，修正当前版本约束后全绿。
- `pnpm smoke:deployment`通过，真实编译CLI创建第二个合成身份→停用→重启401→完整冷恢复仍401→明确enable→同密码/同身份重新登录且旧token401。日志无合成秘密，子进程清理；执行为dirty开发包，不当成正式部署证据。
- code-simplifier复核：沿用既有login/launch/stop及四动作CLI，冷备仅改变准确schema门禁；状态与restore约束保持小模块，未加新存储、依赖、旁路身份库或通用运维框架。无需无关重构。
- 固定运维管理入口未因源码升级自动增加权限。旧V4全备必须由旧发布包在隔离目录恢复再迁移；V5启用后禁止自动旧binary回退，新目录恢复还须核对快照之后的停用记录。clean包、Ubuntu和实际部署证据另记。

# 云能力整合验收（2026-11-02）

## 0.1.10 集中验收

20:41再次核验正式上游v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998、Apache-2.0未变。C计划7c70a562a/01ddc262e、执行7a3561ce8/3c3795d1b，B推送018e53a99，A会话60cad4c12/账户CLI8ce5d2d17已串行引入。私有后端不可读，服务行为仍为公开消费者合同适配，不能称直接移植私有服务。

- 关键映射见 [讨论与分工](companion-plans-2026-11-02.md)、[账户生命周期](account-lifecycle-2026-11-02.md)及设备推送/执行专项报告。runtime启用groupSingleSpeaker；/me能力、真实PKCE/JWT两伙伴顺序claim/complete、重启后剩余步骤均验证。完整groupDiscussionParity仍未声明。
- 可选OLUME_PUSH_CONFIG_FILE只由宿主显式读取，注入原账户加密密钥及只读会话hook；无配置不开启notify。真实注册持久化/重启/注销链走临时HTTP2与合成P8，未访问Apple。推送配置与秘密纳入加密冷备，恢复为私有权限的新路径；原TURN和模型目录行为保留。
- `pnpm typecheck`：根及全部相关包通过。`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`：35文件399项通过，无跳过。
- `OLUME_CLIENT_DEPENDENCIES=/Users/horacejett/Documents/OLume-next node services/device-link/verify-push-upstream.mjs`：固定原推送注册与桌面通知48项通过。
- `OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next node --experimental-transform-types services/companion-cloud/verify-upstream-executions.ts --current-claim-contract`：2项通过。未经修改twoDevices夹具1通过1失败（旧非主力领取预期与directRoomVersion缺失），适配明确记录，不写成全部原测试通过。
- 账户新增离线create/revoke CLI源码及行为测试已集成；实际新机受限helper尚未暴露它们，不能称管理操作已可用。
- code-simplifier复核：宿主只读显式配置并注入原会话函数；推送、执行投影与计划保持模块边界；外置配置冷备复用同一列表/验证。无新增依赖、并行身份库或无关重构。
- dirty发布smoke通过，新增proposed计划/卡片完整冷备恢复验证；clean产物、Linux及实际部署证据追加部署记录。计划新数据不能让旧binary直接读取；回退需先停机并审查一致快照，不自动降级。


## 0.1.8 运维增量

19:49再次核验正式上游仍为v121/727afb1ad6902176e2ec55254154b900c489a998。A helper `ba52c93cd`、`587f67338`、`a010dd596` 串行合入；根补官方coturn部署、防火墙/证书及构建权限规范化。`python3 -m unittest discover -s deploy/alicloud -p test_olume_admin.py` 30项通过，`pnpm typecheck`通过。完整发布smoke在本批代码上通过（执行时版本元数据尚为0.1.7），后续clean产物另记；不将旧版本号的结果伪写成已部署0.1.8。

首轮helper真实构建合同因根工作树既有664/775权限失败；构建器统一权限后转绿，未放宽helper检查。Ubuntu实际helper又拒绝macOS tar携带的76个AppleDouble元数据文件，全部56个业务散列仍正确；以禁用元数据重新传输的同SHA目录验证并激活，原目录保留。固定服务重启、Nginx检查与reload通过。源码/服务运行身份与失败停机策略已复核，尚未撤销bootstrap宽sudo。

code-simplifier复核：固定命令/路径与root所有权边界集中管理；发布清单继续原构建器，目录模式在现有递归中规范，不另加构建框架。TURN仅影响专用UID；Nginx公用代理指令提升至server，两个location继承，只有blob路由扩大正文上限。实际Nginx语法、HTTPS健康与helper验收通过。

## 0.1.7 当前增量验收

上游2026-11-02 19:14再核验：正式v121 `727afb1ad6902176e2ec55254154b900c489a998` 未变；main快照93510e028不是已集成基线。B TURN `9d780bc10` → `57bcedd05`、A full backup `b416b681e` → `454b5388c` 串行整合，来源见 `upstream-turn-2026-11-02.md`、`full-backup-2026-11-02.md`。

- runtime在获取状态锁前读取显式 `OLUME_TURN_CONFIG_FILE`；配置失败不留下新锁。缺省空ICE；启用后按已认证会话寿命签发。宿主覆盖默认/开启/退出撤销。已建立coturn分配不因账户退出立即撤销，保留TTL边界。
- `pnpm typecheck` 通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test` 23文件277项通过，包括固定v121消费者。
- 发布冷备CLI首轮因macOS /var与/private规范路径不同静默退出，JSON解析失败；已规范入口路径、补软链接CLI回归，子进程等待close排空并分离stdout。修复后备份/宿主31项通过，严格JS类型检查与根TypeScript再次通过。
- `pnpm smoke:deployment` 最终通过：真实发布子进程停止后create/verify/restore，恢复新目录后重新启动、登录身份不变、快照令牌401、额外文件字节一致，日志不含合成秘密。
- code-simplifier复核：宿主仅注入现有配置，备份保持单独Node命令，沿用原账户校验/撤销，无新依赖或第二套账户schema。
- clean Linux产物、实际冷备和TURN网络结果另记；管理sudo收窄、群聊候选及手机入口继续推进。无Electron/手机/付费模型验收。

## 历史批次

> 以下0.1.4章节保留当时证据。0.1.5已于同日实际部署；0.1.6增量和独立检查见文末，不以历史 preparing 状态替代当前部署记录。

2026-11-02，Node 22.22.3 / pnpm 10.33.2。当前结论：**本地服务链路部分完成，阿里云基础环境已准备，业务尚未上线**。新能力不代表全部云对齐，也不代表手机 UI 已验收。

## 0.1.9 集中验收（服务端）

基线仍为公开 `makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`（Apache-2.0）。账户媒体 B `25d499888` → `12ed5f9b2`，群聊 C `679b256f4` → `bc101b53f` / `1e1697b8f` → `306f873cb`，媒体关闭修复 B `2803b34ee` → `ed61e4718`。关键源码链与差异分别见 [账户媒体](upstream-account-media-2026-11-02.md)、[关闭竞态](device-media-shutdown-2026-11-02.md)、[群聊](companion-groups-2026-11-02.md)。

- `runtime.ts`真实账户鉴权注入媒体，原字节入口在JSON正文收集前分派；普通接收30秒，只有PUT字节入口五分钟。新增真实HTTP慢正文/完整正文长响应验证，不全局取消超时。
- 群聊按固定公共模型适配，同owner角色、成员、旧轮次、归档和租约；talk/work、跨owner及完整手机交互仍不属于本批完成范围。
- `pnpm typecheck`全部通过；`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`：26文件330项通过，无跳过。原65MiB消费者流式上传、Range、完整性与删除通过。
- `pnpm smoke:deployment`通过，独立编译产物含真实PKCE、HTTP/WS/SSE、取消、会话撤销、完整冷备恢复后的群消息与中继附件。此处为dirty候选验收，clean SHA/Linux证据另记。
- 冷备BDD首轮失败定位到200后异步账户复核与停机清理的竞态；已修复成功边界，未加sleep或削弱断言。恢复测试继续逐字节核对媒体目录及重新签名读取。
- code-simplifier复核：宿主只组合原服务；接收计时与响应流分离；媒体最终确认复用标准ServerResponse而不改原流式内核；没有新数据库、依赖或第二套账户状态。
- 管理helper43项、固定备份14项通过。实际新机收权与冷备证据见 [部署记录](alicloud-deployment-2026-11-02.md)；TURN公网、Electron/手机、付费模型/ASR/IM均未由本批测试证明可用。

## 0.1.4 来源和入口（历史）

锁定公开上游 `makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。设备协议与自建 relay 直接复用；私有账户/伙伴后端没有取得公开实现，按固定客户端消费合同适配。许可证和来源未去除。

| 行为 | 来源/实现 | 入口与实际证据 |
| --- | --- | --- |
| 手机 PKCE、回跳/错误码、当前账户公开资料 | A `0cd0e8e32` → `5049f4c05`；[源码映射](mobile-auth-2026-11-02.md) | `createCloudReadAccountProfile(sessions)` 接入伙伴；mobile 服务支持固定区域 scheme，原生入口另由客户端接线 |
| 独立证书中转 | B `da6b5f354` → `281f50484`；[映射](upstream-relay-2026-11-02.md) | 23 个原文件字节不变；独立进程、端口、数据与凭证，不把 Bearer 当作设备证书 |
| 附件、头像、资料与远程主力接口 | C `43b26c7fa` → `3b48322cb`；[映射](companion-media-2026-11-02.md) | `runtime.ts` 注入账户资料、可信设备资格、固定配置 origin；对象路径在账户 JSON 读取前分派 |
| 远程主力资格 | v121 `docs/product-rules/cloud-companions.md §3.1`、桌面 runtime、手机 chatServerClient | 复用现有中继认证路由；同 owner/region、在线桌面、启用远控，并重验目标当前会话。目标实时状态是资格检查时快照，后续变化由执行/重连链路处理 |
| 原合法本地配置 | 账户 `config.ts` 原允许三种 loopback | 对象显式本地模式同步允许 localhost、127.0.0.1、[::1]；公网 HTTP 仍拒绝 |
| 新域名/非 root 用户/证书 | 用户提供的全新服务器 | [部署执行记录](alicloud-deployment-2026-11-02.md)。TLS 真实可达，但返回 preparing/503；业务 systemd 仍 inactive |

`canUseHomeDevice` 接收内部可信 CloudPrincipal，不能从请求 JSON 直接调用；伙伴服务在读取资料/设备资格后再次验证调用方身份，并在事务内执行 expectedHomeDeviceId 比较。自建证书 relay 的设备不被偷偷登记成账户中继设备，二者需要分别验收。

## 检查与结果

- `pnpm typecheck`：根服务、账户、共享包、自建 relay 及并存测试通过。
- `OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`：17 文件 / **202 项通过**。两个伙伴互操作测试从固定 Git commit 读取 v121 完整消费者，避免当前 checkout 混版；没有跳过消费者项。
- 新宿主闭环验证真实 PKCE/JWT/账户资料 → 远端主力资格 → 20 KiB 上传/完成/消息引用/下载 → 跨 owner 拒绝 → 退出后已有签名链接失效。20 KiB 字节穿过统一路由，不被账户正文限额截断；不是合成 authenticate 代替实际账户。
- `pnpm --filter @cindy/device-link-relay test`：45/45（44 原测试 + 并存）；`verify-interop.mjs`：固定原端到端签名/重连测试 1/1；`verify-upstream.mjs`：23/23 原文件一致。
- 共享设备完整原测试 1114 项已于 0.1.3 通过，本次未修改那些源码，不重复运行凑数量。
- 新 workspace importer 仅复用现有锁解析版本；原 package.json 不改。干净临时源码目录 `pnpm install --offline --frozen-lockfile` 通过，无新依赖版本。
- `pnpm smoke:deployment`：独立产物子进程、PKCE、WS、SSE、取消、停机、重启/refresh、账户备份恢复通过。此执行为 dirty 开发产物；clean 发布与 Linux 运行证据后续独立记录。
- code-simplifier：宿主只组合已有模块/合同；设备资格沿用 current/route 检查；无第二套身份库、客户端替身或新的部署框架。

新增 `deployment-smoke.mjs --cloud --release /absolute/release` 只跳过重复构建，校验已构建 manifest 后执行相同原断言，供目标 Linux 复用。该入口的运行结果须另记，不用上面默认构建模式的通过冒充。

## 未完成与回退

- 空库独立身份初始化、无网关配置正在 A 专项处理；新服务不能靠旧生产凭据或假网关启动并声称可用。
- 手机/桌面新入口、自建 relay 主人初始化和系统权限未验；TURN、推送、跨账户分享、群聊、Registry/市场、托管语音、支付/账单、OAuth/IM 桥、移动 OTA 等持续矩阵项尚未全部实现。
- 私有媒体 Range/断点续传、公开头像引用回收、账户删除、完整数据备份、崩溃锁恢复、容量和公网限流仍有缺口。当前后台回收和账户 backup 不能替代这些。
- 媒体消息新增读取结构。回退前停新服务并保留完整账户/伙伴/对象目录；不能用旧文本-only 校验器打开含 media 的快照，不能只恢复账户密文。
- 没有启动 Electron/手机或调用真实模型/ASR/IM。旧版生产、用户数据和更新源保持隔离。

## 0.1.6 增量检查

A 可信代理 `ca83a7dbc` → `48be2cc69`、B 8443模板 `9a8d0863d` → `dd0a2e667`、C Range/头像发布 `09b170e2` → `860f986eb` 已串行合入。统一runtime显式传入trustLoopbackProxy，真实HTTP授权桶回归防止“单模块通过而宿主漏接”；同一来源429不影响第二来源。配置默认false，实际启用必须与受信Nginx覆盖X-Real-IP配套，不从请求中推断可信代理。

- `pnpm typecheck`：根与全部相关包通过。
- `OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test`：21文件、232项全部通过，包括固定v121头像发布/媒体消费者。首次未设消费者变量为217通过/2跳过，后续新媒体合入后按完整命令重新执行，无跳过。
- code-simplifier复核：来源解析保持独立小函数，宿主只转交配置；Range解析与对象流生命周期分开，原存储/鉴权不另建一套。头像retention保持retain，不能将保守保留称为全业务回收完成。
- 干净发布包与实际部署另记；当前0.1.5已有Linux/HTTPS证据不计作0.1.6实测。群聊、TURN、完整备份和管理sudo收窄继续推进。
