# 群分工与本机自动接续整合（2026-11-03）

客户端根0.0.45、desktop0.0.29、maker-shared0.0.10。从已同步的client44 `7f87d84972a38f59f89456fcc2fb665e934e6cc5` 串行整合D候选 `5a2c8484685f3d0d560014e23cb4e465fdcc1efc` 相对 `b576f0380959b0a1b7a53279a1c8e7d1db0e718c` 的22路径净补丁；不整体合并专项分支、manifest或状态文件。

## 来源和实际入口

03:29:36 CST通过GitHub官方API复核：`makecindy/cindy v0.1.121`，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0 LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。未发布main `e1bed8973a72a7555405fccc297ecf832851a05e` 未整合；全应用基线仍为v115，不能写全量v121完成。Web读取API失败后使用官方API直连得到上述结果。七个确切源提交、完整映射和原测试见[专项第22批](../../upstream-parity/2026-11-02-client.md#第二十二批群分工恢复与自动接续候选交付)。

| 行为 | 实际源码链 | 状态 |
| --- | --- | --- |
| 群内显式安排、手写步骤解析与直接建卡 | BotGroupComposer/View → botGroupStore → 既有preload/service → chatServer.sendMessage/writtenPlanSteps/openWrittenPlan → 原群plans API | direct-port；普通未标分工消息仍走原回复条件 |
| 默认负责人、项目目录、授权和错误恢复 | botGroupDivision、chatServer决定/创建/执行/取消链，保留only-mentioned和原本人/伙伴权限 | direct-port；自有云取消兼容另行核查，尚未关闭该缺口 |
| 默认关闭的本机自动接续 | ChatGroupSettings/Plan → updateBotGroup → chatServerWorkspaces原子JSON → autoContinuePlans → expectedRevision控制的continue | direct-port主体；端点/actor/owner隔离、最近50张本人本机work卡，关闭先落盘、失败/停止/末步不继续 |
| 设置草稿、失败重试、旧Host兼容 | 原共享BotGroup类型可选字段、ChatGroupSettings reducer/CAS/awaitingSnapshot及真实新快照投影 | adapted-port；保留client42的旧快照防护 |
| 五语与组件验收 | common五语各7键、group-control fixture | 文案direct-port；fixture改为翻译键定位，无整文件覆盖 |

根逐字节核对17个实现/测试文件与D固定提交一致；另外5个locale逐键验证仅新增35键，全部既有值保持。未改新依赖、lockfile、SQLite历史或手机原生。`botGroupDivision.ts`、`chatServerWorkspaces.ts`、共享`botGroupMentions.ts`保持固定tag源码，按code-simplifier复核后无必要额外重构。

## 主线验收

主线命令显式运行于新仓，Node22/pnpm10；不启动Electron、手机或实际模型。

- 19文件 **871/871通过**：18文件870项群service/消息/成员/迁移/Thread/设置/store/渲染行为，加1项TapDB永久禁用；15.28秒。范围见专项`related-tests.txt`，实际根日志`.codex-audit/client45-related.log`。包含真实JSON恢复、临时503重试和来源落盘失败退回手动。
- desktop完整typecheck、maker-shared `exec tsc --noEmit` 均通过；`pnpm build:bundles` 29个源码目标通过，既有chunk/静态元数据警告保留。品牌术语、五语glossary、测试卫生通过（363条既有基线未扩大）；品牌脚本8项、文档合同10项通过。日志为`.codex-audit/client45-{typecheck,shared-typecheck,build,guards}.log`。
- D专项固定tag原测试445项先通过；移植红测26失败/371通过，真实JSON新增字段1失败/1通过，移植后最终870项通过。根结果与专项覆盖重叠，不相加当独立覆盖。
- 已审阅D的Chromium证据：changed474/474；五语双主题1000/600宽80/80，800宽40/40，矩阵重叠。根查看800宽中文/英文自动接续截图，开关及步骤可读。600宽小于真实窗口minWidth800，出现单字挤压；支持下限仍有6项en/ja/ko等待摘要截断提示，保留视觉缺口。未为无新增差异重复整套浏览器矩阵。
- fixture的账户/IPC为合成投影，开关真正保存与失败重试由service/jsdom覆盖；不能当成Electron、真实服务或手机端到端验收。

## 兼容、回退与剩余工作

自动接续仅由发起卡的这台电脑执行，离线时仍可手动继续；来源写入失败不撤销已创建卡。回退前关闭自动接续并等待当前请求结束，整批撤销客户端变更；旧schema忽略新增可选字段，回到手动继续。客户端回退不能撤销服务端已经启动的步骤。

当前仍沿上游将singleSpeaker服务视为不能撤销planning的兼容路径。自有cloud26实际存在`cancel-planning`，D正在单独用真实Host/合成HTTP核查；在有证据前不新增能力字段或改变所有singleSpeaker服务器行为。云实际仍26，未为本批切服务、修改任何真实账户或旧生产。

真实Electron、Windows/Linux实机、安装包、真实分工模型执行、手机原生和任意网络手机远控未验。手机原生候选继续暂缓。后续执行进度/打开原任务及其他v121增量继续单列。

## 0.0.46 群规划取消的兼容修正

固定来源仍为 v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`（Apache-2.0）；2026-11-03 03:53 再查正式版本未变，未发布 main `e1bed8973a72a7555405fccc297ecf832851a05e` 不作为整应用对齐证据。响应记录 `.codex-audit/upstream-before-client46.json`。

D `0fb976d0182acc724be4fcd8b9fe85f2129f9e39` 的 5 净路径从 `5a2c84846` 按原字节核对并整合，保留当前主线其他功能；版本由根递增为 root0.0.46/desktop0.0.30。实现为 adapted-port：原 `chatServer.ts` 的 `cancelPlanning`、register、sendMessage、settleExplicitRequest 只增加独立 `groupCancelPlanning:1` 协商，复用已有取消、操作ID、重试、owner代次链，不修改存储或手机身份。

真实缺陷为：单发言服务已实现取消路由，但客户端只看完整讨论能力，停止返回成功后仍留 deferred source，超过120秒并 claim 后重新执行。新能力仅允许取消自己的 source；旧端不声明时保持原兼容行为。显式分工无法安排仍立即回答原请求，不能把“停止”修复变成丢问题。只有客户端修复和云声明同时生效才解决线上行为；目前新云28尚未切入，不能声称当前26已修复。

主线复跑 14 文件652项回归、6项 Node+真实TLS/HTTP验收通过；前3项复现固定cloud26旧行为，后3项仅在 `/me` 加新声明，其他云路由来自不可变 `aadb8983c217b9f3194b6151efa3e4d8cd6f6d35`。停止后推进120001ms再claim无旧执行，替换后仅新source执行，真人作者200/伙伴403。未使用真实账号、生产认证或模型，不能替代原生UI和云持久恢复验收。

命令及完整映射见 [第二十三批](../../upstream-parity/2026-11-02-client.md)。根日志 `.codex-audit/client46-{related,http,typecheck,build,guards}.log`。code-simplifier复核保留一套取消管理和现有重试，不引入新框架。没有renderer变化，本批不重复组件预览或启动Electron。

根46最终检查：desktop完整类型通过；652项业务回归、6项TLS/HTTP、2项TapDB禁用、18项品牌/文档检查、363文件测试门禁及29源码构建目标通过。构建保留既有大chunk提示，没有新增依赖或UI改动。云28同SHA双平台129文件发布/冷恢复已通过，实际部署仍26。
