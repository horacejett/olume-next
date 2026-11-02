# 2026-11-02 群附件成功水位专项

## 实施前基线

C分支 `codex/cloud-attachment-watermark` 基于引用候选 `c275ef7b4140f34fae249379813a388be53a61d5`；不改根宿主/contract/版本/README/AGENTS。手机原生仍暂缓。

2026-11-02T14:14:59Z GitHub核验 makecindy/cindy：8990 stars、Apache-2.0、pushed_at=14:02:29Z、identity confirmed。最新正式release/tag仍为v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`；固定LICENSE沿用前批完整副本。星数不评分，私有后端不可读，服务持久化属于公开消费者合同适配。

## 行为与源码映射

| 行为 | 固定上游源码 | 本批路径 |
| --- | --- | --- |
| 领取执行接收attachment_after_seq | desktop main/maker-ipc/chatServer.ts Execution:97、claim与run:2193 | Execution新增可选字段，群claim按当前成功历史冻结；direct不改 |
| 旧服务无字段不向前无限翻页 | chatServerParity.test.ts:401原测试 | 原消费者与原断言复现，旧JSON已完成记录缺标记不会伪造成功水位 |
| 有字段时向前寻找文本窗口外附件 | run:2184–2235完整附件收集段；chatServerParity.test.ts:410 | 原算法与真实HTTP页查询验收，文件下载/额度分开 |
| 按伙伴、群、授权代次、分工步骤隔离，成功才推进 | run注释2184；bot-group-chat.md §10 Thread上下文624–627；claim/complete/cancel租约合同 | 使用现有持久completed执行记录求最大context_seq，不新增重复索引/数据库；当前claim保存水位快照 |
| 主力迁移、取消、失败、超时与重放 | 原checkLease/updateExecution；既有服务执行租约/epoch/current home校验 | 不以下载、心跳或claim推进；旧主力/epoch不能成功complete，旧claim回执保持原水位 |
| Thread/队列文件范围与逐文件投递结果 | run thread/talkIds/focus排序、40文件/4并发/缺失文件；ThreadContext原测试 | 保留原消费者；服务Thread未开放，不把主群水位改造成已实现Thread功能 |

实施选择：服务本来持久保存所有执行记录，成功水位直接从同scope的已完成、具有本批领取字段的执行求最大context_seq。无需维护第二份容易与执行状态错位的JSON索引。旧记录缺字段按未建立水位处理，首次新claim为0；失败/取消/运行中的记录不计。若将来裁剪执行历史，必须先保留聚合水位，不能直接删成功证据。

## 实施与验证

| 行为 | 实现/证据 | 状态 |
| --- | --- | --- |
| 群领取时冻结成功水位，按群/伙伴/授权代次/plan_id/plan_step隔离 | `attachmentWatermark.ts`、model.ts claim；8项服务BDD | adapted-port |
| 只把成功提交的执行当推进证据，空回复成功同样有效 | 复用完成事务；无下载/心跳/领取侧推进；失败、取消、超时、旧epoch/主力和无效内容覆盖 | adapted-port |
| JSON重启/旧字段兼容/损坏拒绝 | state.ts可选字段，8项BDD中的重启、旧JSON、私聊排除与7种损坏值 | adapted-port |
| 原附件收集算法及原两项回归断言 | `verify-upstream-watermarks.ts`按固定Git blob提取完整附件收集段和settleBounded；不改函数体与原断言，外层调度/lane为合成依赖 | direct-port（验证消费者） |
| 真实HTTP跨页、文件字节、失败再试、成功后重启跳过旧文件 | `watermark-interop.test.ts` prepare/PUT/seal/群消息/claim/分页/下载/complete完整链 | adapted-port（服务合同） |
| 原40文件/4并发/缺失标记、Thread文件不受水位限制 | 原算法合成输入测试；Thread仅验证消费者分支，服务Thread尚未开放 | direct-port（消费者），服务Thread not-started |

执行完成与取消入口已读 `chatServer.ts:1813–1840,1900–2020`：terminal固定operationId及结果正文；STOP_REQUESTED转cancel，临时错误保留结果重试，最终拒绝不重新执行Agent。成功但无回复仍发complete，因此服务水位不依赖output_message_id。当前权限/租约校验先于完成事务；非法完成事务回滚，不能伪造成功证明。

8项服务BDD包含首次0、heartbeat/claim不推进、fail/cancel不推进、成功推进、恶意自报水位不生效、claim回执冻结、伙伴/群/授权代次隔离、同一步补充继承与失败重试、下一步骤重置、JSON恢复、旧记录忽略、私聊无字段、损坏拒绝。主力迁移先提供原合同要求的companion.profile.v1；迁移后旧主力不能完成，未成功记录不贡献水位。

真实HTTP链写入105条中间文本，原消费者保留100条正文窗口但继续翻页找到旧附件；实际下载并逐字节核对合成文件。一次下载失败留下missingAttachments/not-included；执行失败后下一轮重试全部未成功范围；成功完成、重启后只下载新增文件。撤销会话后旧附件元数据仍拒绝读取，水位不扩大权限。另验证下载并发峰值4、成功文件上限40、失败腾出名额、当前请求优先和已删/其他Thread排除。

## 命令与结果

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
export OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next
node --experimental-strip-types services/companion-cloud/verify-upstream-watermarks.ts
pnpm exec vitest run --config .codex-audit/watermark-upstream.config.mjs --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

- 实施前服务5项全部红灯，`.codex-audit/watermark-red.log`；原两项断言先于服务实现通过。
- 类型检查通过；伙伴全套24文件/141项通过（原130 + 本批8项BDD/3项原消费者互操作），`.codex-audit/watermark-full.log`。
- 原测试两项独立通过：旧服务缺字段时只读有界一页；有字段时向前找窗口外附件并跳过水位之前文件。
- 无依赖安装，无根宿主/contract/版本/lockfile/README/AGENTS修改；保持本地JSON，不新增数据库或重复水位索引。

## 差异、恢复与未验证项

- 私有后端不可读取，成功记录索引是适配公开合同的本服务实现，不声称直接移植服务端。新领取记录才建立水位证明；旧completed记录缺字段时忽略，影响是首次新轮可能重新下载历史文件。不能假定旧执行已扫描过全部附件。后续若裁剪执行历史，必须先迁移聚合水位；当前没有裁剪路径。
- 当前快照的水位最多为context_seq；同scope历史成功取最大context_seq，不因较早记录完成而回退。只有群执行返回字段；旧客户端可忽略新字段，私聊原协议保持原样。移除本功能时先停服、备份完整JSON；旧服务会退回有界附件扫描，功能回退不等于完整投递语义不变。
- 原算法只对Thread focus放行水位以前的文件；主群文件仍按实际seq过滤。产品文档§10存在较泛的“当前请求不受影响”表述，本批以固定源码/原测试为依据，不另外创作主群例外。未增加按Thread分隔的水位，后续Thread成功将按上游已知限制影响同伙伴/grant的主群水位。
- Thread服务、Thread并发/lane、话题编辑/删除/贴回、跨区域联合身份、外部伙伴chat/tools分档仍未完成。groupDiscussionParity继续不开放。手机原生按维护者要求暂缓；未启动Electron、真实模型/ASR/IM。
- macOS Node22、实际loopback HTTP及原消费者算法已运行；Windows/Linux未实跑。新增生产逻辑仅TS/JSON/BigInt，不变更平台分支、Shell、进程终止、图标或打包资源；验证脚本从环境变量绝对路径读固定Git对象，产物只写忽略目录。桌面完整生命周期、UI截图、系统文件缓存没有在本批实跑；media完整原消费者已在前批验证，本批下载边界是实际HTTP字节适配器。
- 邀请账户门禁在独立候选 `e7c2cc625` / `ec059c0d3`，本分支从引用候选继续，仅串行cherry-pick本批增量，避免覆盖总控集成。

## CHANGELOG

- 群执行增加可选attachment_after_seq，成功记录按现有授权与步骤范围推导，领取回执冻结。
- 增加原附件算法与原断言复现、8项服务BDD和3项消费者验证；保留缺失文件与旧数据的真实语义。
- code-simplifier复核独立于功能提交：删除测试中重复声明水位字段的Run接口与多余类型断言，直接复用正式Execution；生产水位函数保持单一职责，不增加抽象。简化后类型检查与24文件/141项再次通过，`.codex-audit/watermark-simplified.log`；原算法/原断言未改。
