# 桌面助手身份、授权页面与正式分支 CI

2026-11-10。输入 `adec405be01fd910eab3712ba7113b6ba9c1fa66`。客户端 root 0.0.52 / desktop 0.0.35。GitHub API 核验最新正式 [v0.1.128](https://github.com/makecindy/cindy/releases/tag/v0.1.128) 为 `9d62b213c960c63daa46996de8a606965f2f2299`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。另核 main `b858e10d3e568ec1d853a8c078e9ec6fd055607e`，未使用未发布 main。完整上游基线维持原记录。

| 行为 | 上游及 OLUME 入口 | 采用与验收 |
| --- | --- | --- |
| 桌面宿主身份、更新交互和 AI 辅助提交归属 | v128 的 `apps/desktop/src/main/maker-host/host-system-prompt.md`，经 `runtime-configs.ts` 和 `pi-host.ts` 导入，另外 `index.ts` 的运行时能力说明引用更新操作 | `adapted-port`。直接采用 v128 新增辅助提交规则，替换产品归属和网站，保留用户或仓库覆盖、作者和 DCO。宿主确认及更新工具名沿原逻辑。Pi 和 Claude/Codex 真实组装测试旧文案先红再绿。必要来源保留在 About、LICENSE、NOTICE 和源码证据。 |
| Skill 来源优先级 | 同目录 `skill-source-precedence-prompt.md` 输入与 v128 同 blob `7541509637d6dffe8d9b534dcf08e412f262dc6d`，Claude 和 Codex 组装测试 | `adapted-port`。仅替换来源显示，保留有标注与无标注回退，Pi 仍使用其原独立 Skill 行为。 |
| 伙伴、群聊与分工 | `maker-ipc/{botProfileRuntime,teammateGuide,botGroupChatService,botGroupDivision}.ts`，Bot 和群提示词测试 | `adapted-port`。只改宿主标签及提示词中的产品描述。用户 SOUL、伙伴名、授权、任务和不可信内容边界沿原路径。 |
| 远端插件授权失败页 | `plugin-oauth/loopbackListener.ts` 使用现有 `oauthResultPage.ts` 渲染和共享品牌名 | `adapted-port`。真实回环 HTTP 400 回显 OLUME、无回调值、未交付回调。请求校验及内部 HTML data 属性保留。 |
| 正式分支 CI | 上游 `.github/workflows/ci.yml` 原验证、分片和汇总门禁，OLUME 保持该链并增加正式分支触发 | `adapted-port`。push 包含 `codex/olume-foundation`，手动触发使用实际默认分支做测试卫生与 SQLite 基线。4 个 YAML 通过 actionlint，模拟两个事件的卫生检查各 363 文件通过，SQLite 6 项通过。 [既有零作业失败记录](https://github.com/horacejett/olume-next/actions/runs/42676828119) |

最新上游还有独立的业务归属提示、启动工具和 Windows 数据库专项校验。它们保留在后续上游对齐，当前补丁不混入尚未验收的运行时及发行链变更。主机更新工具、包 ID、数据库和协议未因品牌修改改变。code-simplifier 复核保留单一文本入口与共享品牌常量，未引入新的运行时映射或依赖。

Node 22.22.3、pnpm 10.33.2。桌面 typecheck、9 文件 123 项（包括 TapDB 两入口）、23 项品牌/文档/端点、生产源码构建及 diff 检查通过。测试入口按上表对应 `piSystemPrompt`、`runtimeConfigs`、`agentCapabilityCatalog`、`runtimePrompt`、`botProfileRuntime`、`botGroupChatService`、`loopbackListener`、`olumeAnalyticsDisabled`、`olumeTapdbDisabled`。执行 `pnpm --filter desktop typecheck`、`pnpm build:bundles`，以现有 Node 脚本跑三份定向契约。HTML 内部标记的历史命名与测试旧断言已分开核对。源码构建有既有 chunk 大小提示。

正式提交 `028792319d4ec83d648aa6f871d895482f38ff2b` 已核验在 GitHub。远端 `client-ci` 已由未登记变为 active（ID `412828370`）。同 SHA 的 push 和手动 dispatch 均为 `startup_failure`，作业数 0，手动 run 的检查也为 0。CLI 只报告可能与 workflow 文件有关，未给出具体诊断。下一步在 GitHub 运行页或仓库支持渠道核对启动原因，恢复后验证各作业实际入队及完成。 [Push](https://github.com/horacejett/olume-next/actions/runs/42746396085) · [手动运行](https://github.com/horacejett/olume-next/actions/runs/42746449328)真实 Electron、签名安装、更新切换和旧服务无运行操作。
