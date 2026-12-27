# Codex 大结果隔离和会话收尾

基线 `8d33886a6e`。核对本批涉及的 16 份已有源码及测试，使用与 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 对应 Git 对象一致的上游文件，沿用 XD Inc. 的 Apache 2.0 许可。本批续接[工具循环](tool-loop-r50.md)，填补此前用事件模拟的传输入口。

## 本批范围

- 复用 `01b3aa540e`、`e86bcda6e1`、`3335ee4d7c`、`d76931ac2e`、#16088、#19471、#19554、#19558、#23744 和 #24704 的超时请求处理部分及相应原测。仅涉及长行、请求隔离、工具和变更记录的收尾，不包含 #24704 的远程 MCP 扇出调整。
- 本机 CodexAgent 使用独占标准输出读取器。按 UTF-8 字节计算既有 16 MiB 阈值，超出时只保留解包所需的首尾，不再无限等待换行。共享监听器仍收到完整行。非法 JSON 和非对象只记诊断，不记录回复内容。可识别请求归属时，只有对应的请求失败。超时与写入失败沿用有界的迟到响应记录。无法可靠识别订阅归属或终态的消息仍按上游关闭失效连接。
- AppServerHost 以线程和轮次分发省略通知，回收工具上下文，给已经开启的工具发送完成事件。重复或过期的事件不生成新工具卡，也不重开前台计时。保持原有本机进程登记接口和 MCP 策略回调范围。省略文本使用中文。Session 的 35 条省略结果用例现从 Codex 翻译器发出事件。
- 主线程或子线程的变更快照过大时，桌面 `maker-ipc/register → noteTurnDiffEvent` 记录部分覆盖和 `diff-too-large`，不展示已失效的旧快照。当前 BOT 学习仅收集显式回执，未启用上游原生文件写入跟踪，本批没有用省略标记推断学习成功。
- 合成身份原先只有工作区标识。使用两个版本的原生程序各复现了两项 401 后刷新失败。原提交也会复现。结合 [Codex 0.180.0 的账号归属判断](https://github.com/openai/codex/blob/rust-v0.180.0/codex-rs/login/src/auth/manager.rs#L3354-L3383)，为同一合成用户提供续期前后一致的用户标识，保持撤销、账号隔离和跨目录拒绝断言。兼容 0.180.0 历史设置快照新增的审阅选择与保留字节数，严格核对完整记录。只改测试，没有改认证逻辑或应用网络策略。

## 验收

- 先跑上游 5 项异常输入、超长通知和多会话测试，全部失败。另先复现变更记录消失。修复后 macOS arm64、Node 22.22.3、隔离临时 HOME、CODEX_HOME 和 TMPDIR，maker-core 11 文件通过 1373 项，另 11 项仅适用 Windows。桌面 Git 联验通过 45 项，另 1 项仅适用 Windows。
- Node 子进程用真实标准管道连续写出两条超过 16 MiB 的中文消息。一条为请求回复，一条为工具完成通知。验证首个 RPC 明确超限、对应工具仅关闭一次、另一线程可完成，后续查询命中同一进程。夹具退出并清理临时目录。
- 以上核心数字包含 Codex CLI 0.180.0 的 11 项原生测试。另用 0.159.2 独立运行这 11 项，全部通过。两个入口二进制的 SHA-256 分别为 `80203a1d83c9e8ec14ae4089f33adc3cd0d9df1007498cb129f14b2fe811316c` 与 `16593cc2f422d5f398a8e40f550ebbaf1245392528957be342c295920a300704`。使用真实 CLI、合成历史和本机回环服务，未调用真实账号或付费模型。
- maker-core 包类型检查、桌面两个变更文件的语义检查和 ESLint、`git diff --check` 通过。核心 15 个文件与原提交对照已有 ESLint 45 项、现有 45 项，按规则、信息和源行比较没有新增。没有修改无关的历史问题。
- 未验收 Windows、真实远端 SSH 连接、在线订阅、Electron 或签名包。仅本机独占管道已在换行前限制内存，远端传输仍由对应传输层分帧。

```sh
# CINDY_CODEX_TEST_BINARY 指向校验通过的本机 Codex 可执行文件，三个目录环境变量指向隔离目录
(cd packages/maker-core && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/agents/codex/{app-server,translator.test.ts,index.test.ts} src/session.tool-loop.test.ts)
(cd packages/maker-core && pnpm exec tsc --noEmit --pretty false)
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/turn-change-set/__tests__/store.git-integration.test.ts)
```
