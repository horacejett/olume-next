# 独立 Host 自定义 MCP 目录

2026-12-27，macOS arm64，Node 22.22.3。对照 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)（Apache-2.0）。接通本机独立 Host 配置查询与 BOT 目录预览。常规桌面的外部工具仍沿用原处理器。

## 原因与修复

[此前的 404](mcp-initialize.md) 来自独立 Host 未注册 `maker:mcp:custom:list`。修复前重新启动隔离进程，用非空 SQLite 配置运行新回归，MCP 公布列表为空。修复后，独立进程从持有租约的账号连接读取实际配置，按排序返回。未切换进程全局账号，也不读取密钥串、连接外部服务或调用模型。

| 入口 | 处理 |
| --- | --- |
| 共享协议 | `packages/maker-shared/src/hostIpcEntries/makerMcp.ts` 直接复用上游原件，Git blob 为 `d55d3671eabb4d58558fc6649d4ad020226a7a44`。只将已装配的列表加入 `hostIpcRegistry.ts`。v206 列表指纹 `2e2a2c25160c3f1e`，旧指纹返回 409。 |
| 本机进程 | `apps/host/src/service.ts` 在实例、所有者、代次、指纹、参数校验后调用 `ipc-bindings/maker-mcp.ts`，不向远程 daemon 分发。复用桌面自定义 MCP 存储和目录校验。 |
| BOT 预览 | 移植上游关联查询，用已持久化的当前档案、有效会话及桌面路由预览决定可用工具。草稿不落库。直接传输下 Claude 支持 SSE，Codex 和 Pi 使用 HTTP。没有 Apps 代理，不能据此推断实际调用成功。 |
| 桌面委托 | `host-delegation.ts` 只向明确授予外部工具配置读取权限的本机客户端返回设置。外观或队列权限不包含该授权。普通隔离只读窗口及远程请求均拒绝，不能回退到其他账号。CLI 的 `local` 入口支持 `{"op":"mcp-list"}`，仅输出编号、名称和传输协议，`tasks` 拒绝。 |

## 实际入口与授权

- 独立 Host 在 `apps/host/src/cli.ts` 的 `local` 启动路径，将 `allowMcpSettings: true` 传给 `attachDesktopHost`。执行 `pnpm --silent --filter @olume/host-storage-probe run cli local` 后逐行输入 `{"op":"mcp-list"}`。首次新建的隔离资料中没有自定义配置，空结果正常。下面的非空列表测试才验证了数据库到调用端的实际返回。
- 通道本身要求本机回环、控制凭证、已确认实例和匹配的账号代次。桌面绑定另核验可信窗口和显式授予的目录读取权。专窗 `hostClientWindow.ts` 默认不授予此权，不能从排队编辑权推导。常规 OLUME 设置页继续走 `apps/desktop/src/main/maker-ipc/mcpHandlers.ts`，没有自动改为依赖独立进程。当前正式账号尚未切换到独立 Host。

## 验收

- Host 实际启动子进程，用合成账号写入临时库后重新启动，验证两条配置和 BOT 档案。覆盖预览与持久路由不同、普通会话冒充 BOT、过期代次、其他账号、未授权窗口、旧合同和未知写通道。首次预期 Pi 直连可用 SSE，核对现有传输实现后纠正预期，并增加 Claude 可用 SSE 的对照。
- Host 根级测试 310/310，桌面 4 文件 70/70，包含窗口级注册、跨设备拒绝、非法握手字段拒绝、初始化故障分类、存储和禁用统计。Host 与 maker-shared 类型检查通过。首次在根目录调用 ESLint 无根配置，改按桌面、共享包各自的配置和 Host 显式桌面配置检查，11 个改动文件通过。
- 补充重启演练后，单独重跑 `src/detached.test.ts` 17/17 通过，ESLint 通过。此时再次检查 Host 类型，遇到并行更新的 Agent Net 与 Device Link 定义差异，涉及 `isRemoteAgentBulkInvoke`、`watchRecovery` 等，需整合者在两包同步后复验。
- 重启演练仅终止本次隔离启动的 Host 子进程。新进程与旧进程持有同一合成资料，旧绑定调用失败，旧实例标识发给新端点返回 409，重放原启动确认仍有一条待续任务且未启动，未授权窗口不能读取外部工具。新控制端重新声明后摘要为 `resumed/1`，仅收取一条预览，随后撤销客户端授权，目录读取取消。此处由沙箱启动新进程，未验证系统自动拉起，也未执行用户模型任务。
- 本轮未接入正式用户登录、完整工具执行、独立 Host 的写操作、重复连接选择或独立进程中的 MCP Apps 初始化诊断。插件引擎 BOT 草稿及模型组选择仍需相应运行时，不能默认为 Claude。未实测实际客户资料、Windows、Linux、签名安装包或公网。

在仓库根目录复验。使用空的临时 HOME 和短路径，结束后保留临时目录供检查。

```zsh
work=$(mktemp -d /private/tmp/hr.XXXXXX)
export HOME="$work/home" CODEX_HOME="$work/home/.codex" TMPDIR="$work" XDT_ISOLATED=1
export ELECTRON_SKIP_BINARY_DOWNLOAD=1 ELECTRON_OVERRIDE_DIST_PATH="$work/no-electron" XDT_SKIP_AGENT_BIN_INSTALL=1
mkdir -p "$CODEX_HOME"
(cd apps/host && node --import tsx --test --test-concurrency=3 src/*.test.ts)
node_modules/.bin/tsc --noEmit -p packages/maker-shared/tsconfig.json
node_modules/.bin/tsc --noEmit -p apps/host/tsconfig.json
(cd apps/desktop && ../../node_modules/.bin/vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/__tests__/{hostIpcProxy,olumeAnalyticsDisabled}.test.ts \
  src/main/maker-host/__tests__/custom-mcp-store.test.ts src/main/maker-ipc/__tests__/mcpHandlers.test.ts)
```

整合后复验通过。Host 全量 311/311，含独立进程重启。Host、maker-shared、Agent Net、Device Link 和桌面类型检查通过。桌面设备互联和上述四个入口共 124 套 2,723 项通过。
