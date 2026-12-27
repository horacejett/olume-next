# 本地模型的安装与会话恢复

以桌面 `026c7de4ed` 为改前对照，复用 [上游 v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)（XD Inc.，Apache 2.0）中的 #14002、`418bf598b9`、`9383eb7fb9`、`14477f7200` 和原测。本批覆盖本机托管 Ollama 安装和开机后第一次调用、续聊、取消、异常退出重试，不涉及订阅池、授权或云端路由。

## 行为

- 已有任务在 `Session.send → sessionTurnObserver → preflight` 按当前本机来源确认 Ollama 就绪。新建任务与辅助模型沿用各自已有入口。会话起动等待上限改为 120 秒，设置页主动启动仍按 15 秒处理。远端 Agent、SSH 和普通自定义来源不会触发本机启动。保留现有 llama.cpp 身份复核。会话在准备阶段停止、撤回待发送请求或外部取消时，取消对应探测，释放本次发送预留，同一会话可以重试。辅助任务将已有请求信号传入同一预检。
- 同时请求不再互相关闭已运行的托管进程。启动阶段进程自行退出，在原截止时间内仅补一次启动。进程已被停止或当前等待已取消时不重启。上游在子进程启动失败时仅监听 exit，实测单发 error 就会抛出未处理异常，因此补充了启动失败清理，避免后续请求重复拿到未成功启动的进程。晚到的旧进程回调不会清除替代进程。
- 「设置 → 模型供应商 → Ollama」补入 Linux x64 和 arm64，展示上游安装大小提示；优先识别系统已装的可执行文件，不从相对 PATH 目录查找。沿用官方资源限定、校验和及安装目录归属保护，Node 内置 Zstd 流式解压后使用系统 tar。保留 OLUME 下载请求标识和安装权限变更时的拒绝行为。

## 验证

在临时 HOME、TMPDIR 中验证，使用 Node 22.22.3。先移植上游测试，运行时、安装与设置出现 26 项失败；另将真实 Session 和辅助模型入口测试加入，7 项失败。单发进程 error 另先复现 1 项失败。移入实现后，桌面 22 文件 595 项通过。18 个桌面文件通过定向类型检查和 ESLint，maker-core 包 `tsc --noEmit` 与本次 session.ts 的 ESLint 通过。

本机回环测试以临时可执行脚本制作真实 tar.zst，通过模拟发布清单与传输适配器走实际下载器、SHA-256 校验、解压、写入安装清单并启动。首次子进程故意退出，第二次启动在随机端口提供 /api/version，连续两次探测返回就绪，累计仅启动两个进程。结束时停止自有进程、删除临时目录。未访问本机 11434、下载真实 Ollama 或模型、使用账户、启动 Electron 或验证 Linux 与 Windows 真机。

```sh
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
  src/main/local-model-runtime/__tests__/{ollamaInstall.integration,ollamaLinuxTar,ollamaRuntime,ollamaRelease,ollamaSidecar,preflight}.test.ts \
  src/renderer/__tests__/ollamaProviderDetail.test.tsx \
  src/main/maker-ipc/__tests__/{sessionTurnObserver,sessionEventPipeline,sessionTurnLease}.test.ts \
  src/main/utility-model/__tests__/oneShotCandidates.test.ts \
  src/main/local-model-runtime/__tests__/{ollamaClient,ollamaDownload,ollamaInstall,ollamaOwnership,ollamaPurge,managedOllamaMigrate,managedOllamaProvider,service.delete,service.list,service.owner,service.pull}.test.ts)
(cd packages/maker-core && pnpm exec tsc --noEmit --pretty false)
```

扩大到 `packages/maker-core/src/session*.test.ts`，本次 259 项通过、20 项失败。失败全部来自 `session.tool-loop.test.ts`。用 Git 原始树 `026c7de4ed` 重新运行该文件，同样 20 项失败、16 项通过，按用例名逐项一致。该问题单列工具循环专项，不计入本轮通过数。
