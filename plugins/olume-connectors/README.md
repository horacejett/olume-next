# OLUME 连接器插件

首批开发候选 0.1.0，基线客户端 `de9e89bcb20e922c521806ead2e71ec8d5670cfc`。本目录独立维护插件内容、依赖锁与构建，未改桌面宿主、根依赖、云服务或旧版用户环境。

## 当前能力

- 插件主页面列出 Hacker News、无需账号的认证方式及 14 项只读操作。
- Agent 先用 `list_providers`、`describe_action` 发现真实目录和 JSON Schema，再用 `run_action` 调用。工具链沿既有 `tool-call → cindy.node.request → GhostNodeRuntimeBroker → Node Worker → tool-result`。
- 原 OpenConnector v1.11.0 provider 的定义、Actions、handlers、输入校验和请求基础代码按原字节复用；固定提交为 `3d673b103d5c14b4ade6b8fc4802fcbdafe62091`。来源及文件摘要见 `vendor/open-connector/SOURCE.json`，构建前逐一验证。
- 只接受该 provider 已声明的只读 Action。请求不可指定 provider URL、owner、账号、凭据或命令；正式 Worker 只访问固定 HTTPS 目标。每次查询 15 秒、最多 8 条并发、结果最多 512 KiB。宿主继续掌握调用编号、取消、启停和账号代次。

本批未接通 API Key/OAuth、多账号、旧 SQLite 或凭据迁移，也没有完整 OpenConnector 平台目录。H5 沿既有远程任务与插件工具路由，不运行本机 Node，不新增移动配置。

## 准备与复跑

在独立客户端工作树按 `docs/dev-rules/environment-setup.md` 用固定 pnpm 10.33.2 安装根依赖。本插件另执行 `npm ci --prefix plugins/olume-connectors`；不链接其他 checkout 的依赖。

在本目录运行：

```sh
node scripts/package.mjs
node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts
```

构建将已固定源码打入 JavaScript Worker，不在安装或首次使用时安装依赖/下载代码，不要求终端用户自备 Node。生成的 `node/upstream.cjs`、`node/worker.cjs` 不纳入 Git；测试配置会自动从已校验源码构建候选包，打包同样先构建。包位于 `dist/olume-connectors-0.1.0.olume`，只含运行内容、许可和来源，不包含依赖目录、测试或开发服务器。

## 2026-12-03 验收

- 本插件严格 typecheck 通过。51 项定向测试通过：42 项原上游 JSON Schema/cast 测试、7 项工具与授权链、1 项原安装器候选包落盘/重载/重复安装保护，以及实际市场 API 和最低版本合同。
- 工具测试执行真实 `main.js` 处理器、原 `GhostNodeRuntimeBroker`、真实 Node 子进程、原上游 handler 和回环 HTTP。插件沙箱容器/cindy 全局与账户、设备事实为测试驱动，DNS/HTTP 的最终目标是合成站点；没有启动 Electron，也没有真实模型驱动的 Agent 调用。
- 合成行为包括发现/Schema、请求实际路径及返回、未知 Action/URL/owner 覆写拒绝、原 Schema 拒绝、无效 callId、取消、停用、换号后迟到结果丢弃及新代次重启。原安装器只操作 `os.tmpdir()` 新目录，不接触已安装插件。
- 同一生产 Worker 另直接向真实 Hacker News 查询公开 item 42 成功；此项仅证明本机该时刻的公开 HTTP 读链，不证明签名桌面包、账号授权或 API Key/OAuth 可用。
- Chromium 组件预览检查浅色、深色及 390px 窄屏，读取实际目录投影；主题和插件管道为显式预览替身。截图位于工作树 `output/playwright/olume-connectors-{light,dark,narrow-dark}.png`。未声称实机安装或 H5 运行通过。
- 初次自测发现使用了不存在的 `plug` 系统图标及错误的上游 `item_id` 参数，均按真实宿主/原 Schema 修正；没有放宽合同。重复安装原包按原安装器拒绝，不当成升级成功。
- 按 code-simplifier 复核：一个 provider 服务、一个薄 RPC Worker、既有插件工具协议；未添加账户库、sidecar 管理框架或平行授权状态机。

最低声明使用已实际验证的 OLUME `0.0.55`，不将宿主兼容级别误写成 OLUME 发行版本。实际 `PluginMarketApi` 在目录、详情、下载三个请求都发送 `x-olume-version: 0.1.121`；协议 `supportsCindyVersion` 对本包允许、对更高最低版本拒绝。云市场实际在 `services/plugin-market/index.ts` 的目录选择和下载分支使用同一协议函数。手动安装的 `GhostManager` 目前只校验最低版本语法和 schema，并不执行该语义版本过滤；安装成功不能冒充最低版本拦截证据。本包已从真实安装器落盘后重载，签名桌面实际运行仍待验。

## 后续与发布门槛

1. 原上游 headless 对 Node 的最低补丁为 `^22.23.4 || ^24.22.1 || >=26.12.1`，说明涉及 Brotli 安全修复。本机验证为 Node 26.0.0 / pnpm 10.33.2。引入 provider 切片不自动解除正式产品运行时补丁核验；发布前须检查签名包 utilityProcess 的实际 Node 版本并由总控处理，不在本专项改 runtime pin 或放宽 fuse。
2. 在真实签名桌面包安装、启用插件，再从 Agent/BOT 发现并调用，验证退出、停用及远程任务路由。当前包只是开发候选，没有上架或写入真实用户插件库。
3. 下一切片接一个原上游 API Key provider，经现有保险库按请求注入；先做合成密钥及跨账号/方法/调用生命周期验收。真实账号授权和最小只读 API 验证需要获准测试凭据，不得从个人或旧版目录读取。
4. OAuth 用原宿主声明式合同；托管 broker 只限现有飞书/Jira，真实 app、redirect、scope、准入及端点需分别就绪。不会把服务代码存在当成已授权，也不启用生产 broker。

## 许可

OLUME 集成代码采用 Apache-2.0。固定 OpenConnector 部分遵循附加条款的 Apache-2.0，完整原文与 NOTICE 随包保留；它嵌入本地 OLUME 产品，没有提供独立托管连接器网关。`@cfworker/json-schema` 4.1.1 采用 MIT，原文及版权见 `CFWORKER-LICENSE`。详见 `NOTICE`。
