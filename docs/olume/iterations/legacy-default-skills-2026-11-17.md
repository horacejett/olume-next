# 旧版默认 Skill 迁移

核验 2026-11-17。旧版固定为 `horacejett/OLume@26227bf615c7ec290e6e65731e0e91adb3d358db` 的 `apps/electron/default-skills`，共 17 个。旧版源码和用户资料保持只读。新版基础路径核验为上游正式版 `v0.1.137@2bd4acad80376fd06e33b0b6fd12efe7733042bb`，Apache-2.0；现有系统 Skill 走指纹校验、受管目录与原子切换。[固定上游](https://github.com/makecindy/cindy/tree/2bd4acad80376fd06e33b0b6fd12efe7733042bb)

| 旧版 Skill | 本轮结果 |
| --- | --- |
| `prompt-clarifier` | 任务澄清，保留旧版正文，以 Apache-2.0 的 1.0.1 同时随包和上架。 [系统资源](../../../apps/desktop/resources/system-skills/prompt-clarifier/SKILL.md) |
| `guizang-ppt-skill` | 网页演示文稿，两套 HTML 模板、截图背景及瑞士版式校验。旧副本中多项文件与最后的 MIT 上游快照不同，采用固定 MIT 版 `6bfa520b86ed5a3dffdac0a3323155e2b6f516b6`，全部来源文件逐一校对 Git blob，保留附带依赖许可证。1.0.1 同时随包和上架。 [固定 MIT 许可](https://github.com/op7418/guizang-ppt-skill/blob/6bfa520b86ed5a3dffdac0a3323155e2b6f516b6/LICENSE) · [上游改许可记录](https://github.com/op7418/guizang-ppt-skill/commit/014c572454065e905477a7432ae331dfc0fe6070) |
| `skill-creator` | 新版的 `olume-skill-creator` 提供创建、校验与 SkillHub，`learn` 提供复用工作流；旧包专有目录结构及性能评估流程另核对，当前不重复上架同类能力。 |
| `docx`、`pdf`、`pptx`、`xlsx` | 各包自带专有许可。旧版仓库根许可未覆盖这些独立条款，待取得可再分发版本或采用许可明确的替代实现。 |
| `agent-collaboration`、`automation`、`tool-builder`、`wecom-official-cli` | 旧分派、任务、Chat 自定义工具或企业微信授权为宿主特定。先核对新版真实工具和相同权限，再迁移正文和验证路径。 |
| `olume-coach`、`olume-tutor`、`find-skills` | 旧操作路径和命令需校准。新版已有内置帮助与 SkillHub，待以真实入口把仍有价值的指导带回来。 |
| `brainstorming`、`writing-plans`、`executing-plans` | 原内容含配套工作流、固定路径或其他运行时的技能名。先核验上游版权来源及三项能否独立运行，再决定随包或市场组合发布。 |

## 验收与证据

- 桌面系统 Skill 包由 18 升到 19。旧活跃包继续按该版本原有 Skill 指纹核验，新构建启动后原子加入两项；沿用既有技能开关和受管目录。[物化入口](../../../apps/desktop/src/main/maker-host/built-in-skills.ts)
- 桌面 typecheck 与 8 个文件 239 项回归通过。实际随包资产查到两个 Skill 的原文、许可证和 NOTICE；网页模板引用检查通过，瑞士模板替换样例后测试合法和非法版式。
- 两项已在正式 `c.olume.cn` 完成投稿、待审隔离、审核及上架；第二个独立会话的空白配置运行原安装器并逐文件验对，两个会话使用同一专用账号且均已退出。 [公开操作记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/skillhub-legacy-catalog-2026-11-17.md)
- 随包候选已通过资源与合成升级验证，正式签名安装包在本批尚未重打。已安装的桌面可先从正式 SkillHub 搜索和安装。
