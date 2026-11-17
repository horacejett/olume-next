# 旧版默认 Skill 迁移

核验 2026-11-17。旧版固定为 `horacejett/OLume@26227bf615c7ec290e6e65731e0e91adb3d358db` 的 `apps/electron/default-skills`，共 17 个。旧版源码和用户资料保持只读。新版基础路径核验为上游正式版 `v0.1.137@2bd4acad80376fd06e33b0b6fd12efe7733042bb`，Apache-2.0；现有系统 Skill 走指纹校验、受管目录与原子切换。[固定上游](https://github.com/makecindy/cindy/tree/2bd4acad80376fd06e33b0b6fd12efe7733042bb)

| 旧版 Skill | 本轮结果 |
| --- | --- |
| `prompt-clarifier` | 任务澄清，保留旧版正文，以 Apache-2.0 的 1.0.1 同时随包和上架。 [系统资源](../../../apps/desktop/resources/system-skills/prompt-clarifier/SKILL.md) |
| `guizang-ppt-skill` | 网页演示文稿，两套 HTML 模板、截图背景及瑞士版式校验。旧副本中多项文件与最后的 MIT 上游快照不同，采用固定 MIT 版 `6bfa520b86ed5a3dffdac0a3323155e2b6f516b6`，全部来源文件逐一校对 Git blob，保留附带依赖许可证。1.0.1 同时随包和上架。 [固定 MIT 许可](https://github.com/op7418/guizang-ppt-skill/blob/6bfa520b86ed5a3dffdac0a3323155e2b6f516b6/LICENSE) · [上游改许可记录](https://github.com/op7418/guizang-ppt-skill/commit/014c572454065e905477a7432ae331dfc0fe6070) |
| `skill-creator` | 新版的 `olume-skill-creator` 提供创建、校验与 SkillHub，`learn` 提供复用工作流；旧包专有目录结构及性能评估流程另核对，当前不重复上架同类能力。 |
| `docx`、`pdf`、`pptx`、`xlsx` | 旧版各包为专有条款。现已用 Anthropic 官方 Apache-2.0 快照替代，进入 Desktop 0.0.49 默认技能库。 [上游改许可](https://github.com/anthropics/skills/commit/2c5958ecac7cee2b583967a2c4981d0f4a75c579) |
| `agent-collaboration`、`automation`、`tool-builder`、`wecom-official-cli` | 旧分派、任务、Chat 自定义工具或企业微信授权为宿主特定。先核对新版真实工具和相同权限，再迁移正文和验证路径。 |
| `olume-coach`、`olume-tutor`、`find-skills` | 旧操作路径和命令需校准。新版已有内置帮助与 SkillHub，待以真实入口把仍有价值的指导带回来。 |
| `brainstorming`、`writing-plans`、`executing-plans` | 原内容含配套工作流、固定路径或其他运行时的技能名。先核验上游版权来源及三项能否独立运行，再决定随包或市场组合发布。 |

## 验收与证据

- 桌面系统 Skill 包由 18 升到 19。旧活跃包继续按该版本原有 Skill 指纹核验，新构建启动后原子加入两项；沿用既有技能开关和受管目录。[物化入口](../../../apps/desktop/src/main/maker-host/built-in-skills.ts)
- 桌面 typecheck 与 8 个文件 239 项回归通过。实际随包资产查到两个 Skill 的原文、许可证和 NOTICE；网页模板引用检查通过，瑞士模板替换样例后测试合法和非法版式。
- 两项已在正式 `c.olume.cn` 完成投稿、待审隔离、审核及上架；第二个独立会话的空白配置运行原安装器并逐文件验对，两个会话使用同一专用账号且均已退出。 [公开操作记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/skillhub-legacy-catalog-2026-11-17.md)
- 随包候选已通过资源与合成升级验证，正式签名安装包在本批尚未重打。已安装的桌面可先从正式 SkillHub 搜索和安装。

## Word、PDF、PowerPoint、Excel 随包复用

来源固定为 `anthropics/skills@e4bb5d960d87126ff3b3a8af1a104b7db67560ba`，四份许可证均为 Apache-2.0。上游共 184 个文件，其中 180 个脚本、参考、模式和许可文件的 Git blob 与权限保持一致。四个 `SKILL.md` 标注 OLUME 的本地依赖说明，使用工作区已有依赖，避免假定官方托管环境的预装工具。每项另附来源与修改说明 `NOTICE`。 [固定上游](https://github.com/anthropics/skills/tree/e4bb5d960d87126ff3b3a8af1a104b7db67560ba/skills)

Desktop 0.0.49 将系统 Skill 包增至 20。旧版本 18、19 通过受管资源升级，原有 Skill 继续按已保存指纹核验。桌面类型检查、8 个文件 240 项回归、51 个 Python 文件语法检查通过。用合成文档执行 DOCX 合并文本片段、PDF 检查表单、PPTX 提取幻灯片标题和 XLSX 重算公式，四条路径均通过。验证使用本机既有 Python 与 LibreOffice。实际工作流的 Python、npm 依赖与外部命令由任务运行环境提供。

本轮交付为桌面随包源码，正式安装包与 SkillHub 上架仍按各自发布流程验收。
