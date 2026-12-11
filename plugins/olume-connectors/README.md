# OLUME 连接器插件

开发候选 0.2.2。连接目录、动作执行和账号管理由独立桌面插件提供，市场发布与签名桌面版本由整合流程验收。

## 连接工作台

- 在插件主页面搜索 1735 个 OpenConnector 平台，按分类或已连接平台筛选，并查看动作。平台为允许匿名访问的操作可直接使用。
- 在平台详情配置 API Key、自定义凭据或自建 OAuth 应用，可通过连接名称配置多个账号。OAuth 由系统浏览器完成，按平台要求把 `http://127.0.0.1:44973/oauth/callback` 登记为回调地址。移除本机连接后，如果需要在供应商侧撤销授权，须到供应商设置处理。
- 任务侧使用宿主选定的连接，先调用 `list_providers`、`describe_action`，再执行 `run_action`。选中项失效、需要授权或属于其他平台时，动作会失败并提示检查当前连接。旧 Hacker News 与 Abstract 保留兼容入口。
- 平台凭据与授权数据进入当前账户和安装实例的加密 SQLite。临时输入和存储保护密钥经宿主保险库按方法注入，不写入工具参数或任务可选来源列表。H5 只通过当前桌面任务调用已接入的连接。
- 旧版本独立浏览器会话、旧 sidecar 管理控制台与插件的账号存储仍是独立功能。旧 SQLite 和保存的凭据需另行确认受支持的迁移路径。

## 手动执行和记录

可从「操作」页签跨平台搜索，也可在平台详情展开「平台操作」。选择「查看并试运行」后，可查看上游的必填参数、返回格式和 OLUME 任务调用示例，再填入 JSON 参数并选定连接账号。菜单内提供固定版本的上游 SDK 文档，以 OLUME 任务和插件作为运行入口。公开接口需要明确选择。非读取操作会提示可能修改平台数据。断开的账号不会被替换为其他账号发起请求。

「执行记录」显示当前插件安装的真实操作、时间、耗时和结果状态，运行时保留最近 500 项。参数和实际返回只在试运行窗口里查看，关闭窗口即清除。官方历史存储继续管理游标和保留期，写入前只保留执行事实，读取存量记录时采用相同投影。历史界面也会收录当前安装中的任务调用。

0.2.2 已在 Node 24.23.0 通过插件 typecheck 和 67 项测试。解包后的 Chromium 和 Worker 验证上游搜索、必填字段、任务示例和此前遗漏的多段操作 ID `googledrive.changes.getStartPageToken`。只读探索未生成执行记录。固定目录的 1735 家平台、22,382 个操作 ID 已全量校验，其中 402 个 ID 在上一个版本会被过窄的检查拒绝。候选包 1797 个文件，SHA-256 `38b07073680ff437af24e7a5f4244570f55d67e3a543157a20180578361650f5`。

0.2.1 已在 Node 24.23.0 通过插件 typecheck、65 项定向测试及候选包安装和重载。Chromium 实际预览使用解包页面、主脚本和 Worker，使用合成 HTTP 数据核验查看 Schema 时无调用、无效 JSON 拒绝、公开接口明确选择、结果展示及关窗清除，并直接读取临时 SQLite 确认只有执行事实。候选包 1797 个文件，SHA-256 `1b3bc50618eab7324f64a570a013f219d14f2d4f9dc612ee93ac6a41c2899669`。正式桌面、外部站点授权和市场待验收。

## 准备与复跑

在独立客户端工作树按 `docs/dev-rules/environment-setup.md` 使用固定 pnpm 10.33.2 安装根依赖，再执行 `npm ci --prefix plugins/olume-connectors`。插件运行时固定 `@oomol-lab/open-connector@1.11.0` 及 registry 完整性。源码提交为 `3d673b103d5c14b4ade6b8fc4802fcbdafe62091`。另行嵌入的兼容文件精确摘要见 `vendor/open-connector/SOURCE.json`。

在插件目录运行：

```sh
node scripts/package.mjs
node ../../node_modules/typescript/bin/tsc --noEmit -p tsconfig.json
node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts
```

构建将固定运行时打入 Worker，候选包位于 `dist/olume-connectors-0.2.2.olume`。安装时使用包内代码和资源。原 OpenConnector 要求 Node `^22.23.4 || ^24.22.1 || >=26.12.1`，完整工作台还需要相同发行版的桌面宿主接入。签名 0.0.63 的 Electron 42 内部 Node 为 24.19.0，在其上只能使用旧兼容操作。

## 2026-12-10 验收

- Node 22.23.4 下插件 typecheck 及 63 项通过，包含原安装器安装和重载、两条现有兼容操作、同平台不同连接按 ID 路由，以及受信存储与授权输入收单。
- 在隔离进程运行解包后的 Worker，Node 22.23.4 和 Node 24.23.0 均验证实际 1735 个服务商、Hacker News 动作、临时 SQLite 跨启动配置、OAuth 回调拒绝与重复使用拒绝、失效任务连接拒绝。
- Chromium 载入候选包中的真实页面、主脚本和 Node 24.23.0 Worker，使用本机 Host 替身与合成凭据，走通搜索、OAuth 应用保存、连接名称校验、系统浏览器授权链接生成和临时凭据清除。外部 OAuth 页面未提交授权。
- 候选包 1796 个文件，SHA-256 `61c1b573055bb65ebda448789d091ef869f4b90726dad72743ec53af81df6451`。正式桌面运行、真实供应商同意回跳及 API Key、市场发布仍需整合验收。

## 2026-12-03 验收

- 0.1.0 基线严格 typecheck 及 51 项定向测试通过：42 项原上游 JSON Schema/cast 测试、7 项工具与授权链、1 项原安装器候选包落盘/重载/重复安装保护，以及实际市场 API 和最低版本合同。
- 工具测试执行真实 `main.js` 处理器、原 `GhostNodeRuntimeBroker`、真实 Node 子进程、原上游 handler 和回环 HTTP。插件沙箱容器/cindy 全局与账户、设备事实为测试驱动，DNS/HTTP 的最终目标是合成站点；没有启动 Electron，也没有真实模型驱动的 Agent 调用。
- 合成行为包括发现/Schema、请求实际路径及返回、未知 Action/URL/owner 覆写拒绝、原 Schema 拒绝、无效 callId、取消、停用、换号后迟到结果丢弃及新代次重启。原安装器只操作 `os.tmpdir()` 新目录，不接触已安装插件。
- 同一生产 Worker 另直接向真实 Hacker News 查询公开 item 42 成功；此项仅证明本机该时刻的公开 HTTP 读链，不证明签名桌面包、账号授权或 API Key/OAuth 可用。
- Chromium 组件预览检查浅色、深色及 390px 窄屏，读取实际目录投影；主题和插件管道为显式预览替身。截图位于工作树 `output/playwright/olume-connectors-{light,dark,narrow-dark}.png`。未声称实机安装或 H5 运行通过。
- 初次自测发现使用了不存在的 `plug` 系统图标及错误的上游 `item_id` 参数，均按真实宿主/原 Schema 修正；没有放宽合同。重复安装原包按原安装器拒绝，不当成升级成功。
- 按 code-simplifier 复核：一个 provider 服务、一个薄 RPC Worker、既有插件工具协议；未添加账户库、sidecar 管理框架或平行授权状态机。

### 0.1.1 API Key 接线

在 0.1.0 的 51 项证据之上，0.1.1 共 59 项通过。新增实际原 Host `/secrets` 收单、Node 方法凭据绑定、原 Abstract handler 的回环 HTTP、缺失/移除 Key、账号更换、伪造保留字段、服务商回显、错误及响应字节上限、同尾号替换和删除中的迟到结果。

保存凭据时产生 UUID，与 Key 一起写入保险库；非秘密 `/kv` 保存同一代次及 `changing/ready/disconnected`。复用知识库插件的同源锁状态方案（仅改插件锁名），设置以独占锁先标 changing 再改保险库，失败不恢复旧 ready。Main 在调用前和交卷前分别读当前 ready 代次；Node 同时核对当次保险库 UUID，原 Host 继续核对账号、工具调用、方法和取消。替换或删除期间，旧请求的返回值不会借新连接交付，不按尾号猜连接。已发给外部平台的请求不能追回；失败不自动重放。

设置页显示“已保存”，不将本地存储成功写成平台连接成功。旧版凭据不自动导入；每个当前 OLUME 账号仅一个 Abstract 绑定。现有 Node binding 最多四项，完整多平台/多账号目录需另行明确 Host 合同，不通过业务参数传 Token 绕过。

设置页另在 Chromium 组件预览实际填写合成 Key、点击保存，检查密码框清空与“已保存”状态，并执行移除。预览不保存输入，也不提供真实保险库；原 Host 收单路径由上面的独立测试覆盖。截图 `output/playwright/olume-connectors-settings-dark.png`。0.1.1 候选包 16 文件、49,988 字节，SHA-256 `97947ca2e484d6e95d15cb75f4217b085c2dc1bb5459211464a17141bc1d8fef`。

最低声明使用已实际验证的 OLUME `0.0.55`，不将宿主兼容级别误写成 OLUME 发行版本。实际 `PluginMarketApi` 在目录、详情、下载三个请求都发送 `x-olume-version: 0.1.121`；协议 `supportsCindyVersion` 对本包允许、对更高最低版本拒绝。云市场实际在 `services/plugin-market/index.ts` 的目录选择和下载分支使用同一协议函数。手动安装的 `GhostManager` 目前只校验最低版本语法和 schema，并不执行该语义版本过滤；安装成功不能冒充最低版本拦截证据。本包已从真实安装器落盘后重载，签名桌面实际运行仍待验。

## 后续与发布门槛

1. 原上游 headless 对 Node 的最低补丁为 `^22.23.4 || ^24.22.1 || >=26.12.1`，说明涉及 Brotli 安全修复。本机验证为 Node 26.0.0 / pnpm 10.33.2。引入 provider 切片不自动解除正式产品运行时补丁核验；发布前须检查签名包 utilityProcess 的实际 Node 版本并由总控处理，不在本专项改 runtime pin 或放宽 fuse。
2. 在真实签名桌面包安装、启用插件，再从 Agent/BOT 发现并调用，验证退出、停用及远程任务路由。当前包只是开发候选，没有上架或写入真实用户插件库。
3. API Key 合成接线已完成。真实账号授权和最小只读 API 验证仍需要获准的 Abstract 测试凭据，不从个人或旧版目录读取。还需在正式桌面检查设置页、保存、平台查询、替换和撤销。
4. OAuth 用原宿主声明式合同；托管 broker 只限现有飞书/Jira，真实 app、redirect、scope、准入及端点需分别就绪。不会把服务代码存在当成已授权，也不启用生产 broker。

## 许可

OLUME 集成代码采用 Apache-2.0。固定 OpenConnector 部分遵循附加条款的 Apache-2.0，完整原文与 NOTICE 随包保留；它嵌入本地 OLUME 产品，没有提供独立托管连接器网关。`@cfworker/json-schema` 4.1.1 采用 MIT，原文及版权见 `CFWORKER-LICENSE`。详见 `NOTICE`。
