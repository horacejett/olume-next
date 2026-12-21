# v0.1.198 桌面 llama.cpp 下载、安装与恢复

## 基线与范围

- 2026-12-21 20:57 CST 首次核验 [Cindy 正式版 v0.1.198](https://github.com/makecindy/cindy/releases/tag/v0.1.198)，发布时间 2026-12-21 00:39:51 UTC。GitHub latest 非草稿、非预发布，远端 tag 指向 [23943ceee2a77fbf81c8e54632be8f6198dde623](https://github.com/makecindy/cindy/tree/23943ceee2a77fbf81c8e54632be8f6198dde623)。另查到 main 为 `a4afc25389ab468ce55a92ce59e2a1a0522770fb`，v0.1.199-beta 为 `e54b958c3db2994563a7a9be68399c005de80c2c`，两者均不纳入本次移植。
- Copyright 2026 XD Inc.，Apache-2.0。[LICENSE](../../../LICENSE) 与 [NOTICE](../../../NOTICE) 的 Git blob 与上游一致。起点 `3957af13a9deeed35cc940ad1b67bce640f0d87b`，复用其桌面 downloader、代理和进度组件。未改依赖、公共 IPC 注册、版本、安装包、账号、计费与统计配置。
- 本批覆盖桌面本地托管路径。上游独立 Host 的恢复与授权逻辑移入现有桌面单例。独立 Host 的完整模型业务入口及 Web 端联调为 `not-started`，全平台验收部分完成。

## 行为、源码与测试

无前缀文件位于两仓 `apps/desktop/src/main/local-model-runtime/`，测试位于对应 `__tests__/`。Host 路径相对上游 `apps/host/src/`，UI 路径相对 `apps/desktop/src/renderer/components/`。

| 用户行为 | 上游依据 | OLUME 落点与断言 | 状态 |
| --- | --- | --- | --- |
| 识别平台包、校验 URL 和摘要、固定仓库 revision 并筛出完整 GGUF 分片 | `llamaCppAssetsCore.ts` | 同名文件与上游 blob 一致。`llamaCppDownloads.test.ts` 覆盖缺片、重定向、非法路径、CUDA 驱动及配套库匹配 | direct-port |
| 从设置连接、浏览仓库、安装、下载、控制服务 | `llamaCppIpc.ts`、`llamaCppIpcCore.ts`、`main/stage5LocalPreferencesCore.ts` 的仓库查询，Host `assembly/llama-cpp.ts` | `main/maker-ipc/register.ts` → `ipc.ts` → 本地八个同名操作。复核发送者、数据所有者与会话代次，在代理解析后再检查。会话失效及退出中止工作。`llamaCppIpc.test.ts`、`managedLlamaCppProvider.test.ts` 覆盖断连、撤权、模型目录和广播 | adapted-port |
| 下载、暂停、重试、校验、取消，磁盘不足时清理 | `llamaCppDownloads.ts`、`llamaCppService.ts`、`main/downloader/` | 显式注入 `fetch`、`transfer`，生产沿用 `outboundFetch` 和 `createDownloader`。传输层仅保留 ENOSPC / EDQUOT 代号，不携带路径。下载原测加真实调度、临时文件和断点回读 | adapted-port |
| Windows ARM64 优先匹配 CUDA 及 cudart，按探测结果回退 Vulkan 或 CPU | `windowsGpuProbe.ts`、`windowsTarBin.ts`、`llamaCppService.ts` | 系统绝对路径调用，探测只传 SystemRoot、windir。复用系统 tar 路径并保留 Ollama 导出。主包和附件依次校验解压，最后发布 `current.json`。`windowsGpuProbe.test.ts` 和下载、服务测试覆盖 CPU 回退、附件、超时、取消 | adapted-port |
| 重启复用安装和完整模型，识别旧进程，恢复后再启动 | `llamaCppProcess.ts`、`windowsLlamaListener.ts`、`windowsLlamaRecovery.ts`，Host `assembly/windows-llama-recovery.test.ts` 和装配代码 | `llamaCppService.ts` 共用单例，启动锁内验证端口、监听 PID 和创建时间，旧所有者回环端口两次明确拒绝才允许按同一进程句柄回收。证据不足拒绝操作。`llamaCppService.test.ts`、`llamaCppProcess.test.ts` 覆盖退出、冲突、取消和六处软链 | adapted-port |
| 后续对话只恢复已停服务，远程会话跳过本机 | `preflight.ts`、Host 启动授权检查 | `preflight.ts` 将账号有效性检查与终止信号传入启动锁及恢复路径。`preflight.test.ts` 覆盖切换中、同账号重新登录、启动时失效。`sessionTurnObserver.test.ts` 和 `oneShotCandidates.test.ts` 验证调用端 | adapted-port |
| 观察候选模型下载进度 | `settings/LlamaCppCandidates.test.tsx` | 同名测试与上游 blob 一致，含直下、去重、筛选与暂停控件恢复 | direct-port |
| 安装和模型进度、重试提示、操作与键盘访问 | `shared/llamaCpp.ts`、`settings/LlamaCppCandidates.tsx`、`settings/LlamaCppProviderDetail.tsx`、`ui/download-meter` | 本地同名组件与 `LocalModelDownloadUI.tsx` 使用可选 `operation.download`。兼容旧进度及 Ollama 调用，保留现有选择器、主题与桌面 API。候选、详情和进度表三组测试共 32 项 | adapted-port |

## 验证记录

macOS arm64，Node 22.22.3、pnpm 10.33.2。隔离 HOME、TMPDIR、CODEX_HOME，使用合成数据，不访问实际模型站、真实账户或生产服务。证据目录 `.codex-audit/llama198/` 随本地工作树保留，未提交日志、夹具及截图。

1. 先复现旧下载测试。保留 HTTPS_PROXY，Vitest 隔离配置拦截 undici、全局 fetch 和非本地 socket，旧版 16 项有 8 项调用了未被全局 mock 覆盖的代理入口。以固定版本源码和原测复现下载与 GPU 25/25、服务与进程 110/110。IPC 和 Provider 的上游 42 例移入后先失败 1 例，接入后 42/42，扩展为 54/54。见 `logs/before`、`logs/upstream`、`service/up.log`、`ipc/{baseline,original-imports,ipc-final}.log`。
2. 本地下载和探测改为显式桩。旧适配吞掉磁盘容量错误导致 2 例失败，保留代号后通过。新增 GPU 环境隔离先失败后通过。相同网络拦截配置下 `pnpm exec vitest run --config ../../.codex-audit/llama198/vitest.config.mjs llamaCppDownloads.test.ts windowsGpuProbe.test.ts` 为 30/30，含在下方 403 项内。生产代理配置未变。
3. 真实写入合成分片前 5 字节，暂停后确认请求 `Range: bytes=5-`，完成校验和目录发布后重建服务只显示完整模型。暂停时令会话失效则清除临时目录，不再请求。系统 tar 打包、解压纯文本占位文件，校验后重建服务无需再次抓取发布信息。未执行归档内容。预检新增 3 例、目录软链 6 例、进度消费 3 例均经先失败再通过验证。
4. 在 `apps/desktop` 下执行以下定向回归，28 文件 403/403。另两组筛选各通过 4 项和 2 项，其余 207、221 项未选。日志见 `logs/{complete,providers,onetime}`。

```sh
pnpm exec vitest run --maxWorkers=3 --minWorkers=1 \
  src/main/local-model-runtime/__tests__/{llamaCppDownloads,llamaCppService,llamaCppIpc,llamaCppProcess,managedLlamaCppProvider,preflight,windowsGpuProbe}.test.ts \
  src/main/maker-ipc/__tests__/llamaCppContextOwner.test.ts \
  src/shared/__tests__/llamaCpp{Catalog,Context}.test.ts \
  src/renderer/components/settings/__tests__/LlamaCpp{Candidates,ProviderDetail}.test.tsx \
  src/renderer/components/ui/__tests__/downloadMeter.test.tsx \
  src/main/downloader/__tests__ \
  src/main/local-model-runtime/__tests__/{ollamaInstall,ollamaDownload,ollamaOwnership,ollamaRuntime,ollamaSidecar,ollamaRelease}.test.ts \
  src/main/plugin-market/__tests__/download.test.ts \
  src/main/__tests__/olumeAnalyticsDisabled.test.ts \
  src/renderer/__tests__/olumeTapdbDisabled.test.ts \
  src/main/maker-ipc/__tests__/sessionTurnObserver.test.ts
pnpm exec vitest run src/main/maker-ipc/__tests__/providerHandlers.test.ts -t 'llama\.cpp'
pnpm exec vitest run src/main/utility-model/__tests__/oneShotCandidates.test.ts -t 'starts the managed one-shot route'
```

5. 根目录 `pnpm --filter desktop typecheck`、`GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene`、桌面 `pnpm exec eslint`（本批 27 个 TS/TSX 文件）和 `git diff --cached --check` 均通过。
6. Playwright 离线 Chrome 挂载实际设置组件、中文资源和主题，宽 390 / 720 像素、浅深两色和减少动态效果下核对重试、暂停、恢复。键盘 Enter 触发暂停、继续与取消，无横向溢出。见 `visual.mjs`、`logs/browser` 和 12 张本地截图。未运行完整 Electron 或手机实机。

## 保留差异与回退

- `intentional-divergence` 保留 OLUME 的 User-Agent、进程标签、桌面权限和禁用统计策略。存储兼容标识 `cindy-local-llamacpp` 保持原值，避免已有连接失效。不扩展公共 Provider 存储签名，在既有按账号绑定和条件更新外层复核，已进入存储层的写入无法由外层撤回。若后续统一存储接口，应在提交前接入同一授权检查并重跑切换账号用例。
- 同进程暂停可续传，已发布的 `current.json`、`model.json` 可跨重启读取。取消或正常退出清理当前暂存任务。未实现跨重启接续未完成的下载，也未承诺强制断电后的临时文件回收。Windows 恢复记录依赖受信任的本机用户目录，不能抵御同权限主动篡改。
- `blocked` Windows 原生句柄、PowerShell、CUDA / Vulkan 硬件和真实 zip，Linux 实机，真实模型下载、推理、完整打包与签名。已执行平台分支、路径、tar、Shell、退出和进程身份的离线检查。未新增包内二进制或图标。通用组件、公共门禁、版本与发布留给总控。
- 若需回退，在整合分支还原本专项提交并保留前批 downloader。沿用原数据目录，无数据库迁移。恢复旧消费者前先取消在途任务，保留已安装模型。
