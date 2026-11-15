# Cindy v0.1.136 内置伙伴技能追评

2026-11-15（北京时间）通过 GitHub API 再核对 `makecindy/cindy` 最新正式版为 `v0.1.136`，标签指向 `7227e8311a2d782f399323b21483c072fb1353b8`。固定版本的 Apache-2.0 LICENSE blob 为 `d645695673349e3947e8e5ae42332d0ac3164cd7`。保留仓库 LICENSE、NOTICE 和既有头像归属。 [发行记录](https://github.com/makecindy/cindy/releases/tag/v0.1.136) · [固定 LICENSE](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/LICENSE) · [上游伙伴资源](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop/resources/bot-packages)

| 行为 | 上游源码与 OLUME 入口 | 状态与证据 |
| --- | --- | --- |
| 十个已有伙伴的首次会话先选任务，再发现用户现有工具 | 上游 `resources/bot-packages/*/0.5.2/skills/*-getting-started/SKILL.md`。同路径资源由 Forge 随包，`main/bot-import/nativePackage.ts` 校验文件，`host.ts` 通过既有入口邀请，`main/maker-ipc/teammateGuide.ts` 按实际宿主能力处理发现、安装和连接。 | `direct-port`。10 份文本逐字节相同。工具为可选示例，按用户已有工具和授权处理。邀请及载入测试通过。 |
| 伙伴工作规程根据实际工具或用户提供材料开展 | 上游 `resources/bot-packages/*/0.5.2/skills/*-ops/SKILL.md`。同一原生导入入口将其交给现有技能存储。 | 8 份 `direct-port`；美术伙伴为 `adapted-port`，将正文中的对话产品名改成 OLUME 并附修改说明。Search Ads 工作规程及十个取证技能与本地原版字节相同。 |
| 随包版本及文件完整性，保持 OLUME 所用品牌和权限 | `resources/bot-packages/*/0.5.2/manifest.json`、`main/bot-import/nativePackage.ts`、`main/bot-import/host.ts`，配套 `nativePackage.test.ts`、`host.test.ts`。 | `adapted-port`。以原 OLUME manifest 更新目录版本和 19 份文本的 SHA-256。既有头像、脚本、工具声明、语言、权限及自动化定义逐字段/字节核对；过期的 `0.5.1` 邀请选择在创建伙伴前返回 `SELECTION_CHANGED`。新增外部工具示例按现有宿主权限处理。 |
| 可选插件依赖、全语言和上游新肖像 | 上游各 `manifest.json`、`main/bot-import/nativePackage.ts` 与 `shared/botMarket.ts`。 | `not-started`。独立跟进新增可选插件、五种额外语言的解析及 UI。上游肖像权利字段仍写为 `PENDING`，本批保留原 OLUME 已核对的头像。 |
| 主题制作器及 V2 主题 | 上游 `resources/system-skills/cindy-theme-creator/`、`main/local-themes` 和 `import_theme_package` helper。 | `blocked`。本地正式产品的 `.cindy` V2 清单、素材校验/准备、helper 安装与选择、设置覆盖和恢复需要成套对照验证；技能说明和 Python 校验不能代替这些运行链路。 |
| 插件制作器升级 | 上游 `resources/system-skills/cindy-plugin-creator/`、`packages/plugin-protocol/src/hostUi.ts`、`main/mcp-apps/viewState*`。 | `blocked`。交互页、offscreen 生命周期、Host UI、控制点和 MCP App 状态须分别接通协议和 UI 后再对照新说明。`cindy-skill-creator` 与 `learn` 在该基线无源文件差异。 |

本批用固定上游资源校验草稿复算 `integrity.files`，并用 OLUME 现有原生包载入和邀请入口进行用户隔离下的合成测试。`pnpm --filter desktop exec vitest run src/main/bot-import/__tests__/nativePackage.test.ts src/main/bot-import/__tests__/host.test.ts` 共 157 项通过，`pnpm --filter desktop typecheck` 通过。测试覆盖 30 个技能、10 个取证脚本、18 个暂停的自动化和过期选择拒绝。本轮的运行证据限于原生入口合成验证，真实桌面模型对话、安装包及外部工具授权留待后续验收。使用独立发布版本回退可恢复此前资源目录和 manifest，已导入的个人伙伴仍走既有数据路径。
