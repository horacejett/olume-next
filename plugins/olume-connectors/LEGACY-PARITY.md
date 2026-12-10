# 旧版连接器对齐记录

源码基线为 OLUME 0.13.274 的 `ac41af3ca`，其正式打包引用 OpenConnector v1.0.3，公开标签指向 `6d23b1341475df7c60984186882ff826beedd9b2`。新版连接器使用 OpenConnector v1.11.0。以下证据来自 Git 源码和合成测试环境。处理真实旧用户文件需要使用迁移界面中的来源选择。

## 旧版字段与新版位置

| 旧版位置 | 字段或能力 | 新版处理 |
| --- | --- | --- |
| `open-connector.json` | `enabled` | 新版由插件启用和安装授权控制。 |
| 同上 | `managed`、`runtimeDir`、`nodePath`、`runtimeTag`、`runtimePort` | 旧环境实现参数。新版使用随包运行时、账户私有目录与新版固定 OAuth 回调。 |
| 同上 | `command`、`args`、`mcpPath`、`healthPath` | 旧版手动启动与 MCP 健康接口。新版目录与动作经受管插件 Node 调用。旧命令与地址不能当成新授权。 |
| 同上 | `activeDataSourceId` | 声明和 preload setter 存在，当前老版源码找不到界面调用。实际任务选择见下。 |
| `agent-sessions.json` | `sessions[].dataSourceId` | 旧任务显式选择。已识别的记录在迁移回执仅保留待确认标记及本机摘要。接续任务时可从当前已授权来源手动选择，也可稍后选择。旧 ID 的外观不能证明新账户和旧账户是本人同一连接。 |
| `automations.json` | `runtime.dataSourceId` | 旧计划选择。登录账户与计划授权实行重新确认，旧计划仍由迁移现有的暂停草稿流程处理。 |
| `open-connector/data/connect.sqlite` | `connections.service`、`connection_name` | 静态名称可用于人工判断，旧数据库没有独立可直接映射的新账户身份字段。 |
| 同上 | `connections.value`、OAuth 配置及状态 | 包含旧连接及凭据数据，由旧运行时的 `runtime-key.enc` 和应用身份保护。需要在新版连接页重新授权。 |
| 同上 | runtime token 哈希、历史执行记录 | 仅旧运行时局部有效。新运行时的调试日志和管理授权须独立接入。 |
| 浏览器资料 | 站点登录、授权会话 | 通过新版正常浏览器会话重登需用的服务。旧会话与验证信息由原应用隔离。 |

旧版 `DataSourceSelector` 以 `/v1/accounts` 返回的 ID 渲染，任务以 `X-Data-Source` 传给 sidecar。在检查的 OpenConnector v1.0.3 服务及 MCP 文件中，查无该路由或该头的接收代码。因此历史任务选择的源码结构清楚，但不能拿旧存储 ID 证明实际平台账号或把它直接映射成新授权。新版任务经宿主按当前安装身份与当前连接状态校验，动作执行使用 OpenConnector 的 `x-oo-connector-app-id`。

已有旧版归档可在重新选定同一源快照时补齐待确认标记。新接续任务会在写入会话前记录待确认状态，已撤销或过期的选择仍保持待确认。连接器工具在待确认时会拒绝执行，其他任务能力按当前客户端配置继续。之前已经创建的接续任务仍按现有状态恢复，用户可在任务输入框修改数据源。

合成验收使用原 Agent 归档、真实临时 SQLite 与 React 页面，检查匹配成功、找不到相应账号、授权失效、提交回执丢失、反复打开已有任务和旧来源文件零写入。

## 旧完整控制台

旧版连接入口先展示原生数据源页。用户从原生页进入「完整控制台」，`EmbeddedConsole.tsx` 把旧 sidecar 本地页面装到独立的 `WebContentsView` 中。旧版另有打开数据目录、重启连接器、运行时设置以及浏览器登录页。新版连接插件复用了上游 API 与执行器，插件主页提供目录、授权和任务使用，没有嵌入完整控制台。

| 旧控制台 | 原操作 | 当前状态 |
| --- | --- | --- |
| 概览 | 查初始配置和运行情况，跳转其他区域 | 候选已有连接目录和状态，旧概览看板未引入。 |
| 平台 | 查提供商与说明、平台操作、配置连接和撤销 | 支持浏览、API Key、自定义凭据、OAuth 应用和连接管理。新旧 OAuth 方式、平台认证字段及授权范围应逐供应商复核。 |
| 操作 | 搜索操作，查看输入和返回定义，从控制台试运行 | 新版已有目录与工具 Schema，实际 Agent 走宿主调用。独立手动试运行和完整操作详情页未迁。 |
| 执行记录 | 按平台筛选、分页、查看执行结果 | 新版没有执行记录页。官方页面和 route 可复用，需复核当前账户范围与请求、响应内容的展示权限。 |
| 授权 | 创建运行时令牌，首次显示、复制、撤销 | 新版桌面插件使用进程私有授权令牌。若开放控制台同类管理，须有显式本机信任、当前账户隔离与撤销合同。 |
| 资源 | 查 SDK 文档与接口说明 | 完整文档入口未迁，可直接链接并复用官方文档与 OpenAPI 页。 |

上游 v1.11.0 仍提供 Web 控制台源码及原测试，独立执行 `build:web` 才有浏览器产物。当前 npm headless 包没有该构建产物。可复用原上游页面，但需同时完成受信桌面承载、鉴权代理、路由保留、窗口退出隔离和真实授权验证。上游管理 HTTP 契约需沿用当前 Host 约束。旧版 `ELECTRON_RUN_AS_NODE` 和可填启动命令不适用于新版插件入口。

源码索引：[旧版上游控制台](https://github.com/oomol-lab/open-connector/tree/v1.0.3/web/src) · [当前上游控制台](https://github.com/oomol-lab/open-connector/tree/v1.11.0/web/src) · [当前嵌入运行时](https://github.com/oomol-lab/open-connector/blob/v1.11.0/src/server/connector-runtime.ts)
