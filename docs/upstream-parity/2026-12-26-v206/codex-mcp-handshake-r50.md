# 远程 Codex 的 MCP 握手与关闭

基线 `538232018a`。本轮核对 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 的 [#24704](https://github.com/makecindy/cindy/commit/8393e9abb864740ee22ffff429dec42ed697d27e) 和 [#18302](https://github.com/makecindy/cindy/commit/a44be3ea2c143db138d08797c71b1404b7a49114)，沿用 XD Inc. 的 Apache 2.0 许可。移植前按 Git 对象核对 Host、Codex 入口、日志解析与对应原测。[前批](codex-oversized-r50.md) 已接迟到 RPC 的有限记录与鉴权失效回调。

## 调用路径与约束

- Codex 受托线程向现有本机隧道同时提供请求头与原路径凭据。启动和一般调用超时均为 600 秒，辅助工具调用为 3720 秒。沿用原来的工具名单、同账号和受邀者边界。受邀者记忆只经指定隧道。
- Host 先执行原有隧道认证。仅运行中的已配置服务 GET 和相应的发现请求按控制端语义就地返回 405 或 404，免去每项探测的跨设备往返。未列名工具仍交给控制端。仅应用工具模式的执行器和发现路径仍由控制端拒绝。无凭据返回 401。
- 关闭期间仅给未取消的单层 MCP 会话 DELETE 返回 204，覆盖关闭前已发出、尚未完成的清理。运行中的失败、其他路径、关闭中的 GET 和 POST 保持原失败语义。复用 Rust 日志解析及清理分类，仅对已结束会话等明确情况降低日志等级。401、403、5xx、非删除请求的 410 以及实际 I/O 错误仍有诊断。
- 这批未接插件引擎专用运行器及其本地应用独占转发逻辑。已验的是内建 Codex 受托线程与仅应用工具模式。未修改设备互联协议、服务端、账号及生产授权。

## 验收记录

1. 改动前重放失败 5 项。受邀者记忆及两种账号的请求头与超时配置缺失，远程 GET 等待超时，关闭时 DELETE 返回 502。改动后通过。
2. macOS arm64 上实际启动 Codex app-server、exec-server、桌面 Host、控制端及本机 HTTP 服务。单任务同时配置 12 个合成 MCP 目标，每个服务都校验独立的控制端身份，收到初始化、初始化确认和工具列表请求。随后控制端命令和补丁执行成功。另用真实回环隧道核对 GET 没有进入控制端请求队列、未知服务继续转发、无凭据被拒、关闭中清理与中止。模型接口为本机合成响应。
3. 扩展原生测试在改动前后均复现 Codex 0.180.0 的 4 项旧断言失准。其 [daemon_updates 只接受管理策略](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/features/src/lib.rs#L1140-L1145)，本机命令行显式禁用也不会覆盖该值。测试核对它与进程状态一致，并保留受邀者线程下发 false 的单测。原生工具按实际 tool_search 发现后调用并核实返回值，区分新旧提问工具命名，按技能清单别名核对真实项目路径和文件内容。未改功能白名单。

| 本机 CLI | maker-core | 桌面 |
| --- | --- | --- |
| 0.180.0 隔离副本 | 235/235，含 app-server 和两组受托测试 | 32/32，含 Host 生命周期和 5 项原生用例 |
| 0.159.2 本机存量 | 35/35，两组受托测试 | 5/5，原生用例 |

maker-core 全包类型检查及桌面三份变更文件类型检查通过。ESLint 逐行对照基线，核心 5 → 4，桌面 6 → 6，未新增诊断。未做跨公网双机、真实模型、安装包、Windows 或实际用户资料验证。

```sh
# 将 HOME、CODEX_HOME、TMPDIR 指向隔离目录，CINDY_CODEX_TEST_BINARY 指向已核验程序。
(cd packages/maker-core && pnpm exec vitest run --maxWorkers=1 --minWorkers=1 src/agents/codex/{app-server,__tests__/device-hosted-guest{,.native}.test.ts})
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/remote-agent/__tests__/{hostLifecycle,codexHosted.e2e}.test.ts)
```
