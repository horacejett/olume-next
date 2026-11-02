# 技能目录与兼容日志源码整合

状态：client48已通过主线类型、定向行为、源码构建和固定HTTP验收。正式云端点和实际部署保持不变；没有运行Electron/手机或读取真实技能。

## 锁定来源与范围

2026-11-03 05:02:57 CST访问官方GitHub，正式`makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`；main `e1bed8973a72a7555405fccc297ecf832851a05e`未作正式来源。响应`.codex-audit/upstream-before-client48.json`。

D固定`46689aac7cecb6f089503acc2831a4e0f9745352`，净基线`97e9d32f8c6e59f1bf300a6bb64064932dd15da3`；33路径含31实现/测试/帮助路径、一个maker-core轻量export和追加报告。根preflight核对只有bootstrap含既有主线差异，净patch可应用；共享版本由根处理，不复制专项manifest。

| 行为 | 来源与实际链路 | 状态 |
| --- | --- | --- |
| 一层namespace技能 | 固定77d7b4e3f及v121后续修正；shared/Pi/remote scanners→Desktop全局准备/Learn索引→SkillHub列表/授权/操作 | 核心和多数模块direct-port，bootstrap/Pi入口adapted-port；直接项优先，最多一层，不递归技能资源或符号链接namespace |
| 同步复用已验证内置描述 | 849315e54bc89c5e8a9dd9c06a785b7b6a82b2fd；builtInSkillDescriptors→readDisabledSkillPaths→AGENT_SKILLS_LIST | helper direct-port，原IPC hunk adapted-port；只复用同次同步列表的可信快照，执行时仍核验完整性 |
| 预期兼容错误 | 8fd7953687a1964f37f2b1118e8794ce24742b21；organizationAccountUsage→serverApiClient | adapted-port：指定404/501只降日志等级，仍抛异常；不放宽鉴权/刷新或空端点守卫 |
| 操作和帮助 | 原scanner/localSkillTarget→projection/scan grant→卸载；帮助原两段说明 | direct/adapted-port；namespace是容器，重命名/删除仅处理技能自身，保留相邻技能 |

完整源码和原测试映射见[第26批](../../upstream-parity/2026-11-02-client.md)。本批不改publisher/receipts、renderer、正式端点、owner或TapDB，不增加存储schema/迁移。Pi剩余参数类别日志及组织dailyLimit/todaySpend模型仍未移植，不把三个差异关闭说成全量v121完成。

## 专项证据与保留限制

先移入原测试复现缺口，再复用最终固定源码。D最终desktop21文件521项、core7文件51项及两包类型通过；既有内置技能测试硬编码Cindy共享目录已改用现有OLUME路径helper，原44项断言保留。增加实际discovery→projection→grant合成组合、嵌套卸载保留相邻文件用例；帮助生成一致性、test-hygiene363和文档10项通过。

独立审阅、主线最终类型/行为/构建在收尾补记。源代码框架和既有配置存储保持，code-simplifier只审查新增轻量模块与实际消费点，不另造扫描框架。未运行原生应用；Windows junction、node:path/realpath及打包路径仅静态或合成检查，不冒充Windows/Linux实机。

A正式审查`6d639fdf63b8dadbae9ed8e1d0bee584a373e5f0`已按原字节归档至[独立报告](../../upstream-parity/namespace-descriptor-review/REPORT.md)，436项、两包类型和固定来源清单均通过。初次审查夹具配置错误与丢失会话退出码后的补跑如实保留；未修改产品以迎合检查。

## 主线最终验收

31条净路径中30条与D固定候选完全同字节；bootstrap仅合入namespace块，保留主线既有接线。maker-core manifest增量只加`./skill-scan-limits`，根0.0.48/desktop0.0.32/maker-core0.0.7统一递增；专项报告只追加第26批。

主线复跑专项报告列出的21文件desktop **521项**、7文件maker-core **51项**全部通过；两包typecheck退出0。帮助生成一致性和test-hygiene363基线通过，29/29源码目标构建成功，保留原JSON import attributes和大chunk提示，不启动应用。没有renderer改动，不重复47的Chromium矩阵。

完整publisher/installer回环HTTP固定主线tree`2ebf48fa22cac49ccf31058247c77de09662a730`，运行既有`run-consumer-review.mjs`、`OLUME_SKILLHUB_RECOVERY_FIXED=1`和固定云af4c2071c，**6项通过、2项历史反向断言明确替换**。48个输入与Git tree逐项核对，验证本批目录/安装依赖变化不破坏原发布、待审、安装及持久回执恢复。源码/类型/HTTP不是正式云或真实技能验收。

A固定候选独立复跑desktop381/core51，加3个新增组合行为及原根路径1项为**436项通过、无skip**，未发现本批阻断。三项独立用例核对同名namespace物理身份/授权隔离、导入链接retarget后的旧grant失效、损坏bundle失去官方身份且普通同名技能不受误禁用。正式审查材料在固定后归档，不把D自测重复计入独立数量。

日志`.codex-audit/client48-{typecheck,core-typecheck,tests,core-tests,http,help,hygiene,bundles}.log`。05时段只读服务器核验仍为26，cloud/TURN运行正常；市场与SkillHub管理wrapper未安装，现有受限SSH不能安装sudo规则，Mac锁屏无法代执行控制台。没有修改待安装脚本、生产配置或旧业务。

补充交付门禁：2项TapDB禁用、8项品牌测试、品牌术语与端点检查均通过；帮助原有OLUME名称保留。开发文档合同随最终文件检查，没有重复实机或全应用回归。
