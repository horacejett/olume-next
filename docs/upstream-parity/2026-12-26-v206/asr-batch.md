# 桌面自定义 HTTP 转写与独立密钥

2026-12-26，macOS arm64。已完成桌面自定义 HTTP 转写的本地开发和隔离验收。语音模块整体仍为**部分完成**。在设置 → 语音输入 → 服务来源中选择自定义语音服务、自定义语音识别，再选择 OpenAI 兼容 HTTP 批量转写。可填独立地址和密钥，也可选择已配置的兼容供应商。保存后点测试连接会发出半秒静音 WAV。听写在停止录音时上传，取消录音不上传。

## 基线

- 固定上游 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 的 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。按 [#24816](https://github.com/makecindy/cindy/commit/e83604a483411cf7598dd8f13c9f099151b836c5) 定位 HTTP 转写与密钥隔离，按 [#23898](https://github.com/makecindy/cindy/commit/51c3e8b6de2060e2a27087d864d27da8afca1f33) 核对连接失败提示。核对引入前后及固定 tag 的 Git 对象，保留 XD Inc. Apache-2.0 [LICENSE](../../../LICENSE) 和 [NOTICE](../../../NOTICE)，两文件与上游 blob 一致。
- OLUME 从 `17548dcc084fb43accbf82459184e3c9e50e8194` 另开 `codex/v206-asr-batch`。反查 `d653768fb63d27cc70af52d07087c5a80afe6b65` 已接长听写、轮换、断线与尾句处理。其自定义服务仅支持两种实时 WebSocket 协议。原有 `voice-asr` 本机凭据槽和托管转写辅助函数可复用。
- 上游原测先行。隔离导出固定版配置校验、提供方和工具测试 41/41，连接探测原测 10/10，注册入口中与本项有关的 9 项全过（其余 41 项未选）。设置服务卡切片使用上游组件、选择器和搜索定义，3/3（其余 9 项未选）。上游文案测试按已有五语筛选，11/11。复现使用已安装工作区依赖，首轮缺上游包导出和两个 mock 目标，隔离补全后通过。未启动完整上游产品。
- 改前原测验证缺两个提供方模块，配置校验有 12 项失败，注册入口 8 项失败、内置网关 1 项通过，设置 3 项失败，五语旧文案 10 项失败。首次本机回环在注册阶段提前读取配置路径，修正夹具为注册时内存占位、读写时临时目录。新增的代理等待期间切换识别服务、响应期间切号、无效请求头覆盖密钥均先复现后修复。

## 行为与源码对应

下表桌面路径相对 `apps/desktop/src`。未特别注明时，上游与本仓文件同名，测试在对应的 `__tests__` 目录。

| 用户动作与结果 | 上游实现与测试 | OLUME 实现与验收 | 状态 |
| --- | --- | --- | --- |
| 选择 HTTP，规范化基础地址、版本路径、完整转写路径，保留合法查询参数。远程须 HTTPS，HTTP 仅限回环。拒绝 URL 凭据、片段、未支持参数。复用供应商只记录 ID、协议和模型，清空独立地址 | `shared/voiceInputCustomAsr.ts`、`voiceInputCustomAsr.test.ts` | 同路径，保留原有两处说明，测试 blob 与上游一致。旧 WebSocket 配置照常解析 | direct-port |
| 选择兼容供应商，按同一路由取得地址和密钥。拒绝内置、原生订阅、OAuth、失效或不兼容的供应商。无鉴权只允许显式配置的本机服务 | `main/voice-input/customAsrProviderReuse.ts`、同名原测，`packages/model-providers/src/wireProtocol.ts` | 复用 `getActiveCatalog`、`readCustomProviderKey`、`isProviderModelRouteDisabled`。包入口多导出已有 `user-provider.ts` 的等价 `defaultWireProtocol`，不复制逻辑。目录摘要不返回秘密和无效地址，覆盖 Codex、Pi、禁用、缺钥、旧配置 | adapted-port |
| 设置、清除和重新加载服务。更换来源不自动带旧密钥，复用供应商时拒收独立密钥，保存失败还原或隔离 | `main/voice-input/index.ts`、`VoiceInputModelSelection.ts`、`voiceInputCustomAsrPersistence.ts`、`voiceInputLifecycle.test.ts` | `main/bootstrap-electron.ts → registerVoiceInputIpc → voice-input:model-selection:{get,set,reload}`。沿用受信任窗口校验、按账号的 `voice-input-models.json` 与主进程专用 `voice-asr`。配置与 IPC 回执无明文密钥。复用既有持久化补偿、`providerSecretStore` 和通用凭据桥测试，无新 schema 或迁移 | adapted-port |
| 保存后测试连接，重复同一探测共享结果，换密钥时不会误用成功结果。HTTP 状态、超时、网络、缺凭据错误分别呈现 | `voiceInputConnectionTest.ts`、`OpenAiCompatibleTranscriptionProvider.ts`、相关原测 | 同路径。探测不带录音和词典。独立请求失败不触发 OLUME 网关密钥失效。保持原有 `LiteLlmTranscriptionProvider.ts`，与上游仅出站模块路径不同 | adapted-port |
| 听写启动、输入 PCM、停止后生成 WAV multipart、返回最终文本。取消后不写回迟到识别结果 | `main/voice-input/index.ts`、`OpenAiCompatibleTranscriptionProvider.ts`、`voiceInputLifecycle.test.ts` | `voice-input:start/audio/stop/cancel → VoiceInputController → FallbackAsrProvider → outboundFetch`。自定义 HTTP 不参与 WebSocket 预热与实时通话，沿用本仓显式词典，不自动上传近期听写。超时覆盖响应体读取。取消、重启与后续重试由原控制器及 AbortController 处理 | adapted-port |
| 从设置和搜索入口选择协议、修正地址、移除密钥、切换供应商。失效后可重新选择。实时模式仍可用 | `renderer/components/settings/VoiceInputSection{.tsx,.settings-search.ts}`、`useVoiceInputModelSelection.ts`、`preload/voiceInputBridge.ts`、`useVoiceInput.ts`、`readinessRecovery.ts`、`VoiceInputSection.overrideReset.test.tsx`、`customAsrCopy.test.ts` | `SettingsView → VoiceInputSection → useVoiceInputModelSelection → preload/preload.ts` 单体桥、`renderer/vite-env.d.ts`。保留现有搜索锚点和五语、品牌变量，复用上游表单与错误分支。增加 `apps/desktop/scripts/fixtures/asr-batch` 检查真实页面与键盘 | adapted-port |
| 避免自配凭据或已录音频发往不再授权的地址 | 上游仅在独立地址复核网关，原探测比较凭据 | 两种来源均拦截当前内置网关，复用本仓出站函数在代理解析后复核当前账号、服务、地址、模型、密钥和停用状态。禁止重定向，听写结果返回后再核对归属。无效请求头不能覆盖旧密钥。配置变化时本次录音可能需要重录。保留内置网关、远程文件转写和自有云原路径，未启用遥测 | intentional-divergence |
| 独立 Host 设置检查器报告 HTTP 配置状态 | `main/host-settings/readers/interaction.ts`、`interactionCollectionsReaders.test.ts` | 本分支无此检查器及其调用路径。留给 Host 专项，不向桌面添加新导出面 | not-started |

## 复验

本机 Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。使用合成身份和内存测试密钥，临时目录在用后清理。日志与截图仅在 `.codex-audit/v206-asr-batch/`，未入仓。

- 桌面 81 套 935 项通过，含主进程生命周期 19 项、语音设置、搜索、凭据归属与设备转写回归。模型供应商包 63 套 1,680 项通过。桌面类型检查、模型包 build、改动桌面文件 ESLint、测试规范、国际化、术语和颜色检查通过。首次术语检查命中一处韩文用词，已按词表修正。五语键一致，检查器另报告全库 6 项空值和 1,414 项与英文相同，含模型名与接口地址。颜色检查无新增硬编码，4 处圆角提示使用同一设置面板现有容器和输入框形状。
- `voiceInputLifecycle.test.ts` 的两项回环在 `127.0.0.1` 随机端口启动真实 HTTP 服务。通过注册的设置 IPC 写入并重载临时配置，用真实出站模块收发请求。逐字节核对探测 WAV 和 16 kHz 合成 PCM、密钥来源、模型、路径、取消前后请求数和 `submitted` 事件。另验跨源需重填、从复用切回独立、清除密钥。窗口、系统秘密存储和供应商目录使用夹具，服务端返回固定测试文本，不评估真实识别准确率。
- Chromium 设置页三场景 × 五语 × 明暗 30/30。检查 780×950 和 360×820、减少动态效果、键盘选择保存、测试连接、非法地址提示、切换时清空密钥草稿与失效恢复。另按改动筛选场景 8/8。页面使用内存 IPC 和空设备，未读取麦克风。截图已复核，英文和日文既有用量说明有 8 条省略警告，未改无关区。自动覆盖工具未载入类型声明与 `readinessRecovery.ts`，分别由类型检查和单元测试覆盖。
- 可追溯日志包括 `provider/up.log`、`lifecycle/base.log`、`ui/up.log`、`con-base.log`、`copy-base.log`、`regression-final.log`、`mp.log`、`types-final.log`、`checks.log`、`ui/view-final2.log`、`changed.log`。

```bash
(cd apps/desktop && pnpm exec vitest run --maxWorkers=2 --minWorkers=1 src/main/voice-input/ src/renderer/voice-input/ src/shared/__tests__/voiceInput src/main/secrets/__tests__/providerSecretStore.test.ts src/main/secrets/__tests__/builtinApiKeyBridge.test.ts src/main/__tests__/deviceLinkVoiceCredentialBootstrap.test.ts settingsSearchCatalog.test)
pnpm --filter desktop exec vitest run --maxWorkers=1 --minWorkers=1 voiceInputLifecycle.test.ts -t 'over loopback'
pnpm --filter desktop run typecheck
pnpm --filter @cindy/model-providers run build
pnpm --filter @cindy/model-providers exec vitest run --maxWorkers=2 --minWorkers=1
pnpm ui:check --page asr-batch --case all --theme all --locale all --engine chromium --browser "$CH" --timeout 10000
pnpm ui:check --changed=17548dcc08 --case reused,missing --theme all --engine chromium --browser "$CH" --timeout 10000
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm check:i18n
pnpm check:i18n-glossary
pnpm check:design-colors --base-ref 17548dcc08 --worktree
git diff --cached --check
```

`CH` 指本机 Chromium 可执行文件。新增实现通过现有主进程、预加载与渲染入口打包，没有新增原生模块、平台命令、进程、图标、安装资源、依赖或版本变更。未使用真实麦克风、账号、钥匙串、外网服务或付费模型。未实测完整 Electron 窗口到系统设备、Windows/Linux、离线识别、独立 Host、代理实网与签名安装包。回退先在新版改回实时服务并按需移除独立密钥，再撤回本批。旧客户端无法识别新协议，不能依赖自动回退。
