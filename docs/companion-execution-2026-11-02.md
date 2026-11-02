# 2026-11-02 伙伴跨设备执行合同审查

## 固定基线与候选依赖

- C 工作树 companions，分支 codex/cloud-execution-parity，基于已同步但根尚待整合的 `7c70a562ae389acca7bf996f12a18087be3c1f22` / `01ddc262e4fa88907e376aba8ef8b52eb2e052db`。总控当前0.1.9不扩本批发布；仅伙伴目录与专项记录可写。
- 2026-11-02T12:23:51Z GitHub核验 makecindy/cindy，8985 stars，Apache-2.0，pushed_at=2026-11-02T12:10:23Z，身份confirmed；星数不作为成熟度评分。latest正式版仍为v0.1.121，release和tag均为 `727afb1ad6902176e2ec55254154b900c489a998`；固定读取Git blob并核对LICENSE，不依赖客户端checkout HEAD。
- 私有cindy-server源码仍不可得。公开客户端与测试可直接运行，服务边界如实标adapted-port，不能宣称直接移植私有后端。

## 实施前完整链路与缺口

| 行为 | v121公开源码 | 已有实现与本轮审查 |
| --- | --- | --- |
| 跨设备入口/主力与同设备安装占有 | renderer/features/bots/companionCloudStore/presentation → maker-ipc/chatServer → companion-cloud/runtime/host/homes/state；shared/companionCloud、device-link/companionCloud | 上批已做主力CAS、可信目标目录、JSON preferences；本轮运行原twoDevices harness，避免重复重写 |
| 主力领取资格与按会话并行 | chatServer claimable/claimOnce/claimBesideRuns/executionLane/claim；最新请求含directRoomVersion=1 | model.claimExecution已有home/lease/planVersion/lane限制；跨房间候选目前按房间创建顺序，待核对“最老执行优先” |
| 单聊向canonical Session投递而非重复房间回复 | chatServer.runDirectExecution → directRoom.deliverDirectRoomMessage/beforeDeliver → host.deliverToCanonical → mirror/import | 既有镜像与空complete；待增加原完整双设备与投递函数证据 |
| 终态与状态回报 | twoDevices.harness原断言为succeeded/output_message_id=null；chatServer.failureSnapshot、Mobile工作态投影 | 当前对外暴露内部completed，缺output_message_id，not-started（待修合同） |
| 取消确认、丢响应重试与迟到结果 | chatServer.stopRound/cancelExecution/checkLease/deliverSettlement；chatServerParity.test STOP_REQUESTED握手 | 当前control立即cancelled/epoch失效，直接cancel动作不支持；此差异需逐项补齐，不以已有409栅栏冒充取消确认 |
| 错误与恢复 | chatServer不可重试鉴权失效、15秒心跳、冻结terminal operationId、receipt重放；2小时模型超时由宿主处理 | 既有JSON/receipt/lease测试；新增测试必须覆盖真实消费者，不调用模型 |
| 主力删除/停用 | companion-cloud/runtime.retireActor 同一PATCH发送disabled/homeDeviceId/expectedHomeDeviceId | 原双设备测试在领取适配后走到此处，发现现有服务将其误判为不支持的混合字段；原测试失败INVALID_INPUT，待修 |
| 持久化/后台/平台 | companion state原子文件、mirror/uploader/runtime定时循环、host本地DB/模型/native边界 | 云端维持JSON单实例；运行于macOS合成loopback，Windows/Linux与真实Electron/手机仍未验收 |

原双设备harness较旧的领取段没有directRoomVersion，且期待非主力领取返回null；当前v121真实chatServer.claim已显式协商directRoomVersion且claimable只发本机主力请求。若原harness因此失败，保留原断言与失败证据，不能放宽现有主力授权来刷绿测试。

## 待根整合候选说明

上一批计划候选的根接入点仍仅是 `CompanionCloudOptions.groupSingleSpeaker` 显式选项；根runtime未接，不应宣称0.1.9已开放队列。新增卡片/计划快照不能交给旧binary读取，回退须一致恢复旧快照。本轮将继续独立完成执行合同，不改这些根接线或根版本。

## 本轮实施矩阵

| 行为 → 源码 | 本服务/测试 | 状态与证据 |
| --- | --- | --- |
| 最老执行优先；chatServer.claim/claimBesideRuns按created_at、id排序 | model.claimExecution统一候选排序；execution-lifecycle跨房间先后请求 | adapted-port；修复房间创建顺序抢占旧请求 |
| 正常终态succeeded及output_message_id；twoDevices原单聊完成断言 | executionState公共投影、model GET/complete/WS状态、state输出引用校验；单聊null、群回复关联与重放 | adapted-port；旧JSON completed保留，终态旧回执也统一投影 |
| 用户停止后stopping → STOP_REQUESTED → cancel；chatServerParity原local/remote/retry三分支、checkLease/cancelExecution/deliverSettlement | executionState/groupRounds/model；execution-interop逐字提取原函数经真实HTTP运行三场景 | adapted-port；取消响应丢失只重放同operationId，不重新投递模型，不输出回复，只abort一次 |
| 停止等待重启、过期清理、后继请求；原lease/取消恢复合同 | stopRequested仅内部JSON保存，输出stopping；当前租约cancel可幂等；过期置cancelled | adapted-port；execution-lifecycle direct/group重启与失联测试 |
| 原主力停用PATCH的disabled+home CAS；runtime.retireActor | model actorRequest接纳原组合且禁止换主力同时停用；停用时撤销直接房间待投递/已领执行 | adapted-port；非主力NOT_HOME、过期CAS冲突、原两设备停用通过 |
| 同设备不同安装占有、双设备同步/接管/交回/退休；runtime/homes/uploader/mirror/materialize/state | verify-upstream-executions加载完整固定源码和原harness；宿主仅用原测试内存档案/临时文件 | 原模块/原harness直接复用；两处明确领取合同适配后2项通过，不能写成未修改原测试全绿 |
| 未修改原twoDevices harness | 相同脚本不带适配开关 | **1通过、1失败**；失败在旧非主力领取预期null，本服务403 NOT_HOME。此差异保留；不是模型/网络失败 |
| 真实Electron/手机、完整native Session、权限弹窗、跨账户、生产签名身份/模型、长期实网恢复 | 不在本轮合成执行范围；私有后端不可读 | not-started / blocked；不声称已验收 |

## 测试复现与修复经过

```sh
# 在C工作树，使用既有Node 22 / pnpm，无依赖安装
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-transform-types services/companion-cloud/verify-upstream-executions.ts
node --experimental-transform-types services/companion-cloud/verify-upstream-executions.ts --current-claim-contract
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 第一个命令保留原测试，预期会显式报告 **1失败/1通过**，不得作为通过的发布门禁。`--current-claim-contract` 仅改测试夹具两处：把当前v121真实claim的 `directRoomVersion:1` 带入旧harness；将非主力领取断言改为明确的403/NOT_HOME（仍没有允许领取）。完整原runtime、同步/镜像/主力切换及其他断言未改。
- 初次适配运行一路完成注册、同步、单聊领取投递、接管、回交，直到原retireActor请求被旧服务拒绝INVALID_INPUT。修复组合PATCH后，适配运行 **1文件2项全部通过**；原同设备双安装测试也继续通过。它使用原内存宿主和独立临时状态文件，不是真实电脑/模型/凭据。
- 新增BDD先复现4项失败（领取顺序、direct/group停止状态、成功终态），修复后通过；新增停用CAS与待投递取消共 **6项**。原函数互操作 **1项** 覆盖local/remote/lost-response三场景。
- 当前类型检查通过，伙伴目录 **14文件86项通过**，包括上一批79项。旧group-interop的停止错误预期从STALE_EXECUTOR调整为本次公开握手的STOP_REQUESTED，并增加原cancel确认后仍拒绝迟到complete的断言；这是功能合同更新，不是简化代码时更改测试。
- macOS上实际运行loopback HTTP及现有WS回归；日志 `.codex-audit/execution-original.log`、`execution-current-claims.log`、`execution-regression.log`。完整消费者逐字从固定Git tree构建，临时产物不提交。运行脚本用Node transform-types是因为本服务已有TypeScript参数属性；未安装运行器或新增生产依赖。

## 保留差异与回退

1. **intentional-divergence：非主力领取为403 NOT_HOME。** 原旧harness期望null，当前真实chatServer.claimable先过滤非主力，且direct领取显式协商能力。本服务保留已验收授权边界，不为旧夹具放宽权限；相应适配逐字列于脚本，未隐去原失败。
2. **intentional-divergence：内部JSON沿用completed与stopRequested标记。** 对外succeeded/stopping；completed旧数据与成功终态回执可继续读取。运行中stop不再立即作最终cancelled，直到宿主确认或租约过期；queued立即取消。计划整体停止、成员失权、归档/停用继续立即栅栏旧租约，不能借取消握手恢复已撤销授权。
3. **intentional-divergence：请求驱动的维护仍保留。** 停止后失联在后续claim/相关写入维护时收束cancelled；无人领取时GET可能继续看到stopping，未增加服务timer。真实模型2小时超时与权限等待扣时由原客户端checkLease负责，本轮未调用真实模型。
4. 原直接房间执行只代表向canonical Session投递；空complete不制造助手回复，实际回复仍通过镜像/import送回。成功投递后的主任务控制仍属于原宿主，不能用这个执行状态伪装整个模型任务已完成。
5. 本批改变停止握手与终态投影，旧binary不理解待停止标记；回退应停止执行并恢复发布前一致快照。不要在有活动租约时只换旧程序。owner隔离、JSON配额、头像retain、loopback白名单、根runtime及capabilities均未放宽或改写。
6. Windows/Linux只静态核对Node crypto/path/fs/HTTP和既有打包导入，无新增平台路径/Shell/图标/二进制；未运行对应系统CI/安装包。真实桌面/手机与生产部署由总控后续组织，不能拿这次合成2设备测试称实机完成。

## CHANGELOG / 交付边界

2026-11-02：修复跨房间领取顺序、公开成功/停止状态、输出消息引用、原取消确认与幂等重试、主力停用CAS组合及直接房间状态撤销；增加固定原双设备harness可复现工具。仅C专项目录和本报告，根版本/公共文档由总控集成时处理。完整伙伴云仍部分完成。

code-simplifier：功能DCO提交 `7a3561ce86908cc0c86b19865630dbe3316daeb5` 后独立整理，抽出停用时的执行清理，状态投影只传所需字段，修正函数注释位置；未改测试断言或行为。整理后TypeScript通过，同一 **14文件86项** 回归以及明确适配领取合同的原双设备 **2项** 再次通过，记录于 `.codex-audit/execution-simplifier.log` / `execution-current-claims.log`。原版1失败/1通过的边界保持不变。
