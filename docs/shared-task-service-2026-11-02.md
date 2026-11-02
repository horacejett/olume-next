# SharedTask 独立云服务候选与代码级证据

本批完成公开服务合同的独立候选，**整体SharedTask仍为部分完成**：原生Desktop/Mobile任务操作、真正网页唤起、混合版本、Linux/Windows和新格式灾备尚未实测；生产未启用。它独立于companion group，不修改根/A工作树、版本、共享合同或生产配置。根接线只以八文件精确patch交付，默认 `CloudRuntimeOptions.sharedTasks` 为关闭；不依赖keyring，不自动借名片上线开放新capability。

## 固定基线与来源

2026-11-02 23:05（Asia/Shanghai）GitHub API核验：`makecindy/cindy`最新正式tag为 **v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998**，Apache-2.0。100个相关文本源码逐一核对该commit的Git blob摘要；两张上游UI验收图未下载、不作为本次验收。证据 `.codex-audit/shared-task/upstream-source-checks.json`。本批不引入依赖；现有原协议/客户端/MediaStore及LICENSE/NOTICE保留。私有cindy-server源码没有公开，以下云端权限库是按公开消费者适配，不能称为私有服务实现的直接移植。

集成固定根为 **0.1.16 / 277fbd9ed94ffa35faf866123f6cca3351db6308**，已经包含普通中继的双端会话修补。总控只需取本批独立模块并应用shared-task patch，不重放旧会话补丁。八个接线/集成测试文件的before/after、七个新模块/测试文件及共存夹具的SHA均在 `docs/patches/shared-task-service-2026-11-02.json` 中；验证器逐一核验，不从根脏工作树取源码。共存夹具的独立配套修正 `b5427020348665f3d3ff831c8ab5786b5c87acfd` 必须一并带入（或只取其中 `packages/device-link-relay/olume/coexistence.test.ts`）；它不改变运行时，验证器也会核对该文件摘要。

## 行为与完整链路映射

上游路径均相对固定commit。WebSocket不把任务操作解释成云端执行；房主客户端的invoke、文件、队列及审批门禁仍是完整产品必需部分。

| 公开行为与上游源码/测试 | OLume实现与验证 | 实施状态 |
| --- | --- | --- |
| Desktop `SharedTaskDialog.tsx` → `sharedTaskIpc.ts` → `sharedTaskCommands.ts` → `sharedTaskApi.ts`；Mobile `SharedTaskAdmissionDialog.tsx`、`SharedTaskScreen.tsx`、`useSharedTaskApi.ts`、`useSharedTasks.ts` | 原 `createSharedTaskApi` 消费真实HTTP创建/目录/详情/邀请/加入/移除/退出/关闭；`shared-task/service.ts`与集成patch `index.ts` | adapted-port（云合同）；原生入口实测blocked |
| `authManager.ts:mapMembershipToAuthUser/getCurrentUserId`、Mobile authOwnerGeneration：公开accountId使用membership.id | 私有ownerId负责鉴权和路由，公开ownerAccountId/guest.accountId由 `readIdentityCardProfile().subject` 获取；真实PKCE验证二者不混用 | adapted-port |
| `docs/product-rules/shared-task-mode.md`、`sharedTask.ts`：5发起/5加入、新任务2访客、旧3访客兼容、多设备不重复占位 | `store.ts`、`persistence.ts`；跨设备/跨房主配额、64设备、老3成员、旧邀请不得恢复被移除成员、重启用新memberId | adapted-port |
| `sharedTaskRuntime.ts`、`sharedTaskHost.ts`、`sharedTaskAccountBoundary.ts`、localDb sharedTasks journal：房主离线60秒宽限/30秒扫描，终态不可复活 | 断线时持久offlineSince，接管旧socket不算离线；30秒补偿扫描；超宽限后重连也关闭；显式关闭、host session失效及account generation变化立即拒绝 | adapted-port；本机journal/归档事务由客户端负责，未在云端伪造 |
| 协议`sharedTask.ts`、`sharedTaskEnvelope.ts`、`sharedTaskPeer.ts`及原37+14+23项测试 | 原scope parser/peer编解码；只路由登记物理设备，server重写source；禁止scope混用/降级；最终await后复核双方session、socket、路由和成员代次 | adapted-port |
| `dispatch.ts:handleSubscriptionFrame` 与 `sharedTaskDispatch.ts` 的任务/历史/队列/设置/审批门禁；`sharedTaskFileAccess.ts`、`sharedTaskMediaAccess.ts`、`sharedTaskFileReferences.ts` | 共享scope独立于整机远控开关；服务只授予单任务成员路由；原DeviceLinkClient可靠分片、ACK及移除后调用拒绝实测 | adapted-port（运输合同）；房主真实文件/Agent/审批操作blocked |
| `mediaTransfer.ts`、`sharedTask.ts:isSharedTaskAttachment`、原relay MediaStore | 专用 `cindy/device-link/shared-task/<task>/<membership>/<uuid.ext>`；复用原上传/Range/HEAD/预算/回收；task/uploader独立桶，不回退普通账户对象 | adapted-port |
| 附件当前成员、取消及迟到完成 | `shared-task/media.ts`＋`AccountMedia.isCurrent`＋原MediaStore可选同步检查：预签名提交、下载metadata读取后、每个传输块、PUT成功前及DELETE真正删除前复核；退出/关闭/会话注销拒绝旧票据；取消上传清理临时对象 | adapted-port；已经交付的字节不可追回 |
| `sharedTaskInvitation.ts`及12项原测试：fragment携带邀请、固定服务比较 | `page.ts`、4项VM脚本测试和真实HTTP头测试；无账户请求、无外部网络、CSP脚本摘要、no-referrer | adapted-port；OLume scheme/手动打开按钮为intentional-divergence，浏览器/原生唤起blocked |
| 文件迁移、后台维护、错误、取消与恢复 | 版本1 JSON权威库、0700目录/0600文件、临时文件fsync+rename/POSIX目录fsync、锁失效/损坏/保存失败明确关闭；重启成员和对象保留，内存票据重新签发 | adapted-port（自有文件边界）；私有服务迁移未知 |

HTTP的创建等成功结构由未改写的v121消费者解析；API写入先读有界正文，再重新认证原owner/device/session，最后同步检查账户事实并提交。任何客户端自报owner不参与授权。裸媒体URL中的ticket只是当前登录的短期能力；token和内部上下文只在进程内，邀请仅保存SHA-256摘要，均不进入URL或日志。

关闭/成员撤权提交先于返回，维护事实也在拒绝业务请求之前单独落盘。临时无法读取账户/session事实时返回SERVICE_UNAVAILABLE，不返回误导客户端移除成员的成功空目录；不把未知状态当已撤权后强行清空；明确账户停用/代次变化才持久关闭或移除。来源和目的的同步核验复用前置普通中继修补，与分享密钥是否存在无关。

## 明确保留的差异与风险

| 项目 | 当前选择、影响与回退 |
| --- | --- |
| 私有邀请TTL/轮换策略未知 | 当前每任务只保留一个邀请摘要，新邀请使之前的链接失效；无独立TTL，关闭任务使全部邀请失效。移除/退出后原邀请不可恢复该成员，重新邀请才允许。属于intentional-divergence；若取得不同公开合同，新增版本迁移及测试，不放宽旧链接墓碑。 |
| 私有容量/速率/持久化未知 | 单实例、宿主实例锁、无数据库；最多10000条任务记录（含关闭记录）、每任务1024条历史访客、32MiB状态文件、每账户120次API/分钟。媒体最多128个task/uploader桶；媒体预算按独立shared-task存储实例计算，普通媒体预算另算。触限明确拒绝；调整须以明确容量依据和验证为前提。 |
| 媒体删除授权未知 | 房主或原上传membership可删除；其他当前成员可读，不能替别人删除。离开成员的历史附件仍可由当前成员在该任务内读取。属于intentional-divergence；不改变对象路径，后续可收紧授权。 |
| 多设备成员登记 | 已加入账户通过join或get登记当前认证设备并递增version；最多64台。重新登录不因普通session到期丢失成员资格，但host原始session失效关闭任务。与账户安全代次分开处理。 |
| 网页与客户端scheme | 采用已有OLUME桌面scheme `olume-next://shared-task/join`，由用户点击打开；保留上游cindy/cn/dev邀请提示的解析，不把hint作为任意URL。网页不提供未核验的下载入口。未验真实唤起，默认capability关闭可回退。 |
| 回滚/备份 | 根冷备脚本静态确认递归收集 `device-link/shared-task/`；本批已验任务/对象进程重启，未验新增状态的完整冷备恢复。禁用显式选项可停止开放，保留新文件；不能宣称旧binary理解新权限状态或把旧备份之后的撤权恢复出来。 |
| 跨平台 | macOS Node22真实进程HTTP/WS测试通过；Windows/Linux未运行。无新增Shell/原生包/图标资源；路径使用path，Windows明确跳过目录fsync。未知平台原子替换及实际发布需总控验证。 |

以上私有服务细节没有上游源码可供直接移植，属于明确保留的实现差异。全设备远控、companion group、真实模型/ASR/IM均不在本候选中扩权。公开任务内容、工作目录和Agent权限仍由原客户端实现，本服务不会声称可单独提供完整产品路径。

## 可复现验收

```sh
node services/device-link/verify-shared-task-service.mjs /absolute/path/to/OLume-cloud
```

验证器只读归档固定根，在临时仓依次核对独立模块和集成patch摘要，使用既有依赖运行三项TypeScript检查（services、account、relay）。服务及runtime17文件309项全部通过，独立relay原包4文件45项、原SharedTask消费者7文件118项全部通过；最终结果以 `.codex-audit/shared-task/patch-verification.json` 和本次命令结果为准。

新BDD共46项：权威库23、真实HTTP/WS/媒体17、邀请脚本4、真实PKCE runtime2。包含正常路径、配额边界、持久恢复、错误、撤权、取消及重新签发；原客户端实际分片往返1,140,000字节UTF-8输入，断言内容摘要一致且只执行一次。房主和访客最终鉴权等待期间注销、移除成员均使用受控Promise屏障，不靠维护定时器碰巧完成。没有调用真实模型或把合成echo记为Agent执行。

code-simplifier复核：权威存储、持久化、媒体、公开页和HTTP限流分成独立模块；创建/加入提取为明确方法；共享媒体复用原字节内核，只加可选同步授权边界；既有普通媒体未配置检查时保留原合同。没有新增框架、数据库、依赖或一套任务执行引擎。根README/AGENTS/版本由总控在整合后更新，本专项没有直接修改。

宿主补丁已去除无关格式改动：runtime只改12行，index改81行；TypeScript AST核对确认去除格式噪声没有改变实现行为。最后基于干净0.1.16重建patch，保留根已有调整，没有整体复制或覆盖根文件。


## 总控实际入口与冷恢复接续（2026-11-03）

B入口后续在00:06因usage limit失败，工作树没有未提交变更；总控接续root17。库的显式sharedTasks选项保持，统一server.ts传true，沿新机完整云部署授权，不添加宽sudo或环境旁路。发布smoke使用新临时账户和原CLI，通过搬离仓库的start.mjs验证公开member身份、邀请/加入与实际附件字节；全冷备恢复后所有会话被撤销，任务关闭且旧成员/邀请码/媒体拒绝，身份保持。检查逻辑独立在deployment-shared-task-smoke.mjs，复用原bounded登录/HTTP/进程清理。新共享状态文件确实随全冷备恢复，不以静态递归推断替代执行。

root全部类型/781项及原relay45项通过，最终server接线后根类型与开发产物完整发布演练通过；clean与实际新机证据见部署记录。运行入口已有可验路径，真实Desktop/Mobile任务invoke/文件/审批及网页唤起仍未实测，不能称全部原生SharedTask已验收。
