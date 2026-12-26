# 桌面命令行工具与无界面配置

本批从 `v0.1.198`（`23943ceee2a`）对照到 `v0.1.206`（`ac1bb38cef9`）。在 OLUME `b9c38b6fb72` 上复用三份固定版本清单，对应上游 `#22490`、`#23388`、`#23799`、`#24330`、`#24907`。该区间未更改三套下载脚本。保留 OLUME 已有的下载来源、安装校验、用户选择和数据隔离规则。

| 桌面工具 | 原版本 | 当前版本 | macOS Apple 芯片发行资产 SHA-256 |
| --- | --- | --- | --- |
| Claude Code | 2.1.352 | [2.1.358](https://downloads.claude.ai/claude-code-releases/2.1.358/manifest.json) | `82c0947e258f28cc8531d6d37fb367f06f2731c9bc06368a54038250c34b8d89` |
| Codex 目录包 | 0.179.0 | [0.180.0](https://github.com/openai/codex/releases/tag/rust-v0.180.0) | `5f97f7d00c22de7823bfd2da5561a0f76c444749b7b0917fd6ffaa33831934b1` |
| Pi | 1.10.0 | [1.11.0](https://github.com/earendil-works/pi/releases/tag/v1.11.0) | `44628583b354ea6ed3652befc8fbedffdea637086cd845d2e10e8347f2436621` |

## 核验结果

- 三份 `tools/{claude,codex-package,pi}/latest.json` 均与本批上游逐字节一致。分别对照原厂正式发行元数据，六个平台共 18 份资产的地址、大小、SHA-256 一致。实际下载仅覆盖 `darwin-arm64`。三套 `update.mjs` 的 `readPinnedVersion`、`ensurePlatform` 均通过，从工具原厂取得文件并核对摘要，未走产品 CDN。
- 桌面从 `forge.config.ts` 调用 `stageAgentRuntimes` 和 `verifyPackagedAgentRuntimes`。用独立工作树执行这两个函数，复制到隔离资源目录，按 `findBundledRuntime` 读取入口。核验 Claude 主程序、Codex 清单 44 项及启动脚本、Pi 清单 212 项（含 Photon 和主题），检查主程序与 Codex 辅助程序的 arm64 架构。在禁网、独立用户目录的 macOS 沙盒中，三个实际程序和 Codex 路径启动器的 `--version` 均与清单一致。此项尚未覆盖最终签名应用。
- 首次仅更换清单时，`production-profile-parity.test.ts` 检出旧版配置。已将 12 个示例和冒烟配置的 `agentBinaryVersion` 同步，使用 `profiles:freeze` 校验两份冻结配置。独立的无界面 Codex 继续按 `tools/codex/latest.json` 使用 0.174.0。保留 OLUME 现有提示词、授权及数据边界。
- `pnpm --filter cindy-headless verify` 类型检查、18 套 144 项和构建均通过。桌面 `src/main/agent-binaries` 16 套 208 项通过，另行启用隔离的 Pi 原厂安装测试后该文件 31 项全部通过，合并去重为 209 项。准备、下载校验、目录结构及打包检查脚本 64 项通过，Windows 专属 tar 解压测试在 macOS 跳过。

## 后续依赖

上游 `fd83a16b494`（`#23995`）同时调整 28 个文件，涉及 Codex MCP 工具发现、桌面桥接、权限审核、Host 插件、共享消息解析及无界面提示词。引入时须一并核验工具列表、参数嵌套、调用与授权，再同步桌面和无界面提示词及摘要。本批不提前更换这段指令。未测试在线模型、其他平台实机、Linux 完整发行包或用户已有安装的自动升级。
