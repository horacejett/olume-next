# 桌面文件与内置 Skill 品牌核验

核验日期为 2026-11-16。上游正式版 `v0.1.137` 锁定 `2bd4acad80376fd06e33b0b6fd12efe7733042bb`，许可证为 Apache-2.0，许可证文件 Git blob 为 `d645695673349e3947e8e5ae42332d0ac3164cd7`。本轮沿用正式分支的打包、导入和 Skill 激活机制。 [上游源码](https://github.com/makecindy/cindy/tree/2bd4acad80376fd06e33b0b6fd12efe7733042bb)

| 行为 | 当前源码 | 状态 |
| --- | --- | --- |
| 插件导出 `.olume`，接受旧 `.cindy` 包 | [格式](../../apps/desktop/src/shared/fileTypes.ts)、[安装目录导出](../../apps/desktop/src/main/cindy-brain/exportGhostPackage.ts)、[Forge 打包](../../apps/desktop/src/main/cindy-brain/forge.ts)、[插件投稿](../../apps/desktop/src/main/plugin-publisher/orchestrator.ts) | `intentional-divergence`，文件内容、签名及校验路径沿用现有实现 |
| 会话导出 `.olumeshare`，兼容 `.cshare` 与 `.xdtshare` | [会话导入导出 IPC](../../apps/desktop/src/main/localDb/ipc/session-share.ts)、[外层封装](../../apps/desktop/src/main/session-share/xdtshareFormat.pure.ts)、[全局拖入](../../apps/desktop/src/renderer/components/layout/GlobalDropImportListener.tsx) | `intentional-divergence`，归档结构和内容标识沿用现有实现 |
| macOS 和 Windows 识别新插件扩展名 | [macOS 构建声明](../../apps/desktop/forge.config.ts)、[Windows 文件关联](../../apps/desktop/src/main/cindy-brain/fileAssociation.ts)、[Windows 启动参数](../../apps/desktop/src/main/cindy-brain/argv.ts) | `adapted-port`，应用内可导入旧包。macOS 旧插件保留候选关联。Windows 新注册仅申请 OLUME 格式 |
| 内置创作 Skill 改名 | [Skill 名称](../../apps/desktop/src/shared/cindyBuiltInSkills.ts)、[内置包切换](../../apps/desktop/src/main/maker-host/built-in-skills.ts)、[启停键](../../apps/desktop/src/main/maker-host/built-in-skill-activation.ts)、[内置帮助](../../apps/desktop/help-knowledge/skills.md) | `intentional-divergence`，旧包先核验原指纹再升级，沿用持久化启停键，用户目录里的同名 Skill 保持可用。Claude Code 冲突时用 OLUME 前缀，已存的内置创作草稿按可信内置身份找回 |
| 文案和默认名称 | [术语检查](../../scripts/brand-terminology-guard.mjs)、[插件帮助](../../apps/desktop/help-knowledge/plugins.md)、[SSH 密钥默认名称](../../apps/desktop/src/main/remote-ssh/ssh-keys.ts) | `intentional-divergence`，术语检查覆盖运行时翻译，旧协议字段和开源署名保留 |

已登记的历史边界包括归档格式标识、签名发行者、已安装插件 ID 以及非创作 Skill 的 Claude Code 运行命名空间。模型和脚本可见的协议字段继续按实际接口说明。当前正式端点未配置 X Hook，个人版构建命令仍关闭。BOT 的外部 Skill 白名单按已选名称授权。旧名称无法证明原先选择的是内置项时，须在对应 BOT 中重新选择。兼容入口和许可证可在源码中检索到老标识。

桌面 typecheck 通过。34 个文件的 869 项 Vitest 通过，覆盖实际打包字节、签名校验、会话归档、拖放分流、旧内置包升级和启停偏好。22 项身份与许可测试通过，品牌术语与随包帮助校验通过。合成插件经仓库打包脚本实际写出 `brand-test.olume`，ZIP 内容校验通过。0.0.46 命令跟进的 324 项定向测试通过，包含同名 Skill、既有创作草稿和来源核验。

下次发布核对 macOS 的 Finder 双击和 Windows 的文件关联及打开方式，并在安装环境升级旧 Skill 包。出现关联问题时可从应用内选择插件文件。Skill 包升级失败时，现有事务保留上一次提交的版本与摘要。
