# 桌面外部工具的自定义 MCP 初始化提示

2026-12-26 核验。设置 → 工具 → 外部工具会在对应服务下显示最近一次初始化失败的原因。401 且含 Bearer 质询时提示检查 OAuth 令牌，其他 401 提示检查凭据，5xx 提示稍后重试，网络失败提示检查网络和地址。成功后清除。没有新增后台探测、授权登录、自动重试或凭据存储。桌面路径完成，独立 Host 仍缺入口，整项部分完成。

## 版本和前置复现

- OLUME 分支 `codex/v206-mcp-initialize` 基于 `e1a945a5a2d1339d63df84cd01c915b084d9c399`。使用本树的 [主线记录](mainline.md) 与[交接正本](../../olume/HANDOVER.md)，汇总由集成分支串行维护。
- [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 锁定 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，对应 [#24900](https://github.com/makecindy/cindy/commit/aca8e55d36949a7e3a92d322f43845a930a0c0c2) 和前置 [#24542](https://github.com/makecindy/cindy/commit/862867188698c069eabdc0a6122343d8a1de240a)。#24900 到标签的改动文件中只有五语资源后来变化，本次所用各五个值与标签一致。版权为 Copyright 2026 XD Inc.，Apache-2.0，根 LICENSE 和 NOTICE 与上游对象一致，保留现有声明和 OLUME 标识。
- 隔离目录 `.codex-audit/v206-mcp-initialize/` 保存临时导出、夹具、测试日志与截图。macOS arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。原工作树忽略目录的 SDK 链接仍为 1.29.0，单独切桌面链接会产生两套 SDK 类型。按已有清单和锁文件将本树忽略目录的 SDK 与 ext-apps 链接统一到已安装的 1.32.2（MIT）与 1.7.5，未改锁文件、清单或其他工作树。
- 先在隔离目录导出标签源码。在 `runtime/up` 跑上游原始 `serverProxy.test.ts -t 'remote MCP initialize failure diagnostics'`，选中 35/35，另 44 项未选。使用上游连接、Host、代理、注册和 HTTP/SSE 测试服务，无关插件、日志及视图用隔离适配。旧桌面同测 33 失败、2 通过。标签 `McpServersSection.ownerSwitch.test.tsx` 配上游组件、数据读取、账号与缓存模块及本地基础 UI，在 jsdom 8/8 通过，旧分支 8/8 失败。
- `ipc-base` 使用上游完整列表处理函数体和原测试 `only attaches temporary initialization issues to the settings list`，上下文校验、内存 SQLite 与 IpcHarness 接本树。1/1 通过，旧分支同测缺失字段，其余 22 条通过。仅复现列表分支，未运行上游整套应用。

## 行为与代码映射

桌面路径相对 `apps/desktop/src/`，同名测试在相应模块的 `__tests__/`。状态限于表中列出的行为。

| 行为 | 上游源码与测试 | OLUME 实际入口与验证 | 状态 |
| --- | --- | --- | --- |
| HTTP 与 SSE 握手只记录状态、分类和质询是否存在。正确区分重定向、网络中断、Basic 参数中的 Bearer 和真实 Bearer 方案 | `main/mcp-apps/connection.ts`、`serverProxy.ts`、`serverProxy.test.ts` | 同路径移植前置 15 条及 #24900 的 20 条原测。SDK 失败消息固定为 `MCP_APP_INITIALIZE_FAILED`，不转发原文。其他 4xx 与重定向不会冒充设置页的四类提示 | adapted-port |
| 自定义服务注册、最近一次初始化、成功清除与变更通知 | `main/mcp-apps/runtimeCore.ts`、`runtime.ts`、`serverProxy.desktop.ts`、`serverProxy.ts` | 本树 `main/maker-host/index.ts` 挂接三个引擎数组，`main/mcp-integrations/custom-mcp-registry.ts` 创建 `CustomMcpProvider`，通过 `custom-mcp-provider.ts` 的 SDK 实例进入单文件代理。`main/mcp-apps/ipc.ts` 提供数据库快照，`host.ts` 计算现有进程内配置修订值，`runtime.ts` 与 `serverProxy.ts` 按注册对象隔离。验证切号、重建、凭据变化、读取失败和重连 | adapted-port |
| 设置列表可选字段 `initializeIssue`，配置和 BOT 目录不变 | `shared/customMcp.ts`、`main/maker-ipc/{register,mcpHandlers}.ts`、`mcpHandlers.test.ts` | 同路径，沿用 `preload/preload.ts` 的 `maker:mcp:custom:list` 与 `maker:mcp:changed`。广播仅空对象，设置列表只追加四类枚举和可选整数 HTTP 状态码，内存库验证不落表。自定义服务的创建与更新仍走原链路 | adapted-port |
| 工具页展示及恢复，首次读取失败后重试，按账号清除 | `renderer/components/settings/McpServersSection.tsx`、`McpServersSection.ownerSwitch.test.tsx`、`renderer/lib/customMcpServers.ts` | 同路径经 `SettingsView.tsx` 的 `builtin-tools` 进入。复用现有 ErrorNotice、确认框、编辑器、账号世代及缓存。原测和补充测试覆盖异步乱序、切号、恢复 | adapted-port |
| 简繁中、英、日、韩提示 | 五个 `renderer/i18n/locales/*/common.json` 中 `settings.mcp.initialize.*` 与 `bots.capabilities.mcpLoadFailed` | 逐键核对上游，Chromium 五语双主题检查 | direct-port |
| 防止旧响应、异常广播或缓存造成错误提示 | 上游代理按注册过滤，设置组件后续读取失败可保留之前的整行 | 本树额外区分同一回调的每次注册和同一注册内的握手先后，通知异常不改变握手结果。IPC 每次异步读取后复核数据库快照和切号状态。组件仅缓存配置，失败回退不恢复临时提示，切号取消删除确认。列表隐藏地址中的用户名、密码、查询串和片段，保留路径 | intentional-divergence |
| 独立 Host 及共享协议 | `apps/host/src/ipc-bindings/maker-mcp.ts`、`packages/maker-shared/src/hostIpcEntries/makerMcp.ts`、`__tests__/fingerprints/maker-mcp.json` | 本地 `hostIpcRegistry.ts`、`hostChannelContract.ts` 与桌面 `main/host-delegation.ts` 无此路由。未改共享指纹或注册空通道，实际桌面走 Electron handler | not-started |
| 上游中英文排障页 | `apps/docs/src/content/docs/{en,zh-cn}/troubleshooting/overview.md` | 本树无对应文档站入口，未另建站点。本记录保留提示、恢复和范围说明 | not-started |

## 实测与复查

本树两个不重叠的桌面测试集共 29 文件、583/583 通过。第一组 27 文件 534 条，含代理 85 条、IPC 28 条、组件与编辑器 20 条。第二组为 Codex、Pi 环境和本机桥接 49 条。

- `mcpHandlers.test.ts` 用内存 SQLite、原注册表、真实 provider、MCP SDK 进程内传输和 `127.0.0.1` 随机端口 HTTP 服务。依次触发两次 401 Bearer 和一次 503，确认同类只通知一次、错误体和质询原文未进入诊断、设置与 BOT 结果分离、修改端点后旧错误失效。未读取真实凭据。
- 额外复现上游按注册过滤仍可能出现的两种同注册晚到覆盖，以及通知抛错导致握手分类丢失。设置收到变更后读取失败曾保留旧错误，回归先红后绿。设置数据仅作内存展示，未改表、凭据读写、初始化超时、取消、原有自有服务或主进程身份。原有配置列表仍向可信编辑器提供完整配置，URL 路径可见，用户不应将密钥放入路径。新增诊断不包含端点、请求头、令牌、服务返回文本或凭据修订值。
- `contract/` 隔离运行 #24900 父提交 `5bf2b2b8477813ea2aa8e6bde7f73d3d357b767f` 和正式标签的两版完整 `hostIpcRegistry.test.ts` 及定向测试，18 + 18 + 13 项通过。七个 MCP 通道只有 list 结果指纹从 `657b94f91870a21c` 变为 `2e2a2c25160c3f1e`，contractVersion 仍为 1。新校验器接受旧结果，旧校验器拒绝新字段。上游 Host 声明可选键，实际列表读取配置。本地用 `apps/host/src/service.ts` 的隔离 `createHostService`、模拟依赖直接调用，新旧指纹均返回 404 `channel_unknown`，未分发。没有通过网络启动独立 Host。
- Chromium 30/30，覆盖 720×690 与 360×940、五语双主题、合成 401/503/网络错误和恢复、切号时关闭确认、减少动态效果、Tab 与 Enter 重试。变更检查按 `mcp-retry` 过滤另过 2/2。已看总览、中文亮色和窄屏英文深色。截图与日志在 `ui/verify/mcp-initialize-OfchUX/`、`final-changed/changed-hz4PLY/`。圆角检查只报告既有 HTTP/SSE 标记的 `rounded-lg`。该层为卡片内非交互的 36px 传输类型标记，沿用现有圆角和主题，实际操作位于行尾。
- 桌面类型检查通过。首次类型检查发现 SDK 版本混用及 IPC 错误码不匹配。最终沿用数据库未就绪的原错误，切号使用既有 `PRECONDITION_FAILED`。测试规范、五语 14,811 键、术语和颜色检查通过，翻译与术语仍有仓库级非阻断警告。13 个变更脚本和源码的 ESLint 原始退出码为 1，仅 `main/maker-ipc/register.ts` 现存 15 条未使用变量。对基线文件用同一 ESLint 配置与 `--stdin --stdin-filename` 复查，按文件、规则、消息、列与级别逐条一致，无新增。未清理无关代码。

主要复现命令如下。设 `CH` 为本机 Chromium 可执行文件的绝对路径。

```sh
export XDT_ISOLATED=1
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/mcp-apps/ src/main/maker-ipc/__tests__/mcpHandlers.test.ts \
  src/main/mcp-integrations/__tests__/custom-mcp \
  src/main/mcp-integrations/__tests__/codexHttpBridge.test.ts \
  src/main/mcp-integrations/__tests__/mcpContextBudget.test.ts \
  src/main/maker-host/__tests__/custom-mcp-store.test.ts \
  src/renderer/components/settings/__tests__/McpServer)
(cd apps/desktop && pnpm exec vitest run --minWorkers=1 --maxWorkers=1 \
  src/main/mcp-integrations/__tests__/{codexEnvironment,piEnvironment}.test.ts)
pnpm --filter desktop run typecheck
pnpm ui:check --page mcp-initialize --case all --theme all --locale all --engine chromium --browser "$CH" --timeout 10000
pnpm ui:check --changed=e1a945a5a2 --case mcp-retry --theme all --engine chromium --browser "$CH" --timeout 10000
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:i18n
pnpm check:i18n-glossary
pnpm check:design-colors --base-ref e1a945a5a2 --worktree
git diff --check
```

## 边界与回退

本次复用现有桌面入口，没有新增进程、系统路径、Shell、图标、原生依赖、打包资源或平台分支。未运行完整 Electron、真实模型会话、外部服务或系统凭据库，未实测 Windows、Linux、安装包或独立 Host 网络传输。若需回退，整体撤销本次提交并重启桌面即可，无数据迁移。单独撤回账号、并发或缓存保护会重新暴露上述回归。独立 Host 应另行接入完整注册、生产者、委托、合同与兼容测试后再启用。
