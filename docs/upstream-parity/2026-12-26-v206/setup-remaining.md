# v0.1.206 设置迁移续查与本机插件引擎偏好

专项分支 `codex/v206-setup-remaining`，基于 `832b37befd`。上游 `makecindy/cindy` 固定在 `ac1bb38cef`，Copyright 2026 XD Inc.，Apache-2.0。结合 #24964 的配置迁移清单，继续核对 `0d10e07b1a` 的供应商设置和 `3bec635f14` 的截图翻译。

## 真实入口

- 设置 → 模型供应商 → 本机插件供应商可改显示名称、显示与停用、启用单个模型和插件支持的默认推理强度。沿用现有本机 Google 登录与验证。五语种同步。上游完整供应商页依赖本仓尚未接通的多账号池、远程共享和宿主路由，因此复用其模型行、偏好字段和交互，接在现有独立供应商页。未引入远程共享权、额外账号或绕过审批。
- 复用上游 `plugin-engine-prefs-store.ts`、原测试、`pluginEnginesIpc.ts` 的输入解析与模型拆分、`pluginEngineSessionAdmission.ts` 的档位选择及本机模型检查。文件名为当前用户目录下的 `plugin-engine-prefs.json`。写入需可信桌面和当前账号代次，锁内再次验证引擎、模型与作用域。发布后若切号，不回传上个账号的设置。旧数据里非偏好字段不进入快照。外部文件变化后重新读取。
- `NewMakerDraftRoute` 检查 `harnessBrand`，原本机 IPC 从未发布该字段。现仅通过宿主对官方 Antigravity 根实例、已确认命名空间、签名与当前批准版本的复核后提供标记。插件名或用户自定义名称均不能取得该身份。原有本机独立任务与人工审批保持不变。隐藏只影响新任务列表，停用阻止新建和重新进入，数据库中已记录的引擎、模型与授权优先。
- 新机设置清单登记从 27/29 增至 **28/29**。合成跨平台预览时源端按现有用户读取，目标端已有值保留，应用补丁后刷新同一份本机列表。未启用真实同账号迁移 IPC 或远端白名单。数字不表示真实双机迁移已上线。
- 核对集成 `81eed13224`。新任务仍需 `localDraft`，不作用于 SSH、远端设备、协作或计划模式。该版本 `CreateWorkerPopover` 使用原 `ModelSelector` 的统一引擎输入，未传入本机插件选项，本次不扩展 Worker 路由或远程主机授权。已挂载 ACP Lead 的回报测试保留。

## 验收

- 桌面 Vitest 18 文件 228 项通过，覆盖 setup-migration 全目录、偏好存储、引擎注册表与本机 IPC、设置页、模型选择器、普通 ACP 与挂载 Lead。另跑 `nodeRuntimeBroker.test.ts` 中 `attests only the confirmed` 的一项，确认未签名、非官方或版本失效时不可取得正式标记。
- 临时 SQLite 经过真实创建 IPC、Maker、合成 ACP 传输和重开库。停用时没有启动子进程，默认模型不能规避已停用选择。开启时看到 `session/new`、`session/set_config_option` 指定 high、`session/prompt`。重开库时即使另传不同模型也不能绕过停用，恢复后 `session/load` 继续使用已保存的受支持档位。
- 无网 Chromium 渲染真实组件，使用合成主进程回执。简中、繁中、英语、日语、韩语各测浅色 405 px 和深色 730 px，开启减少动态效果。每次键盘改名、停用、恢复、隐藏、启用已停用模型、切换推理档位，共 60 次输入。无外网请求、页面错误、缺词或横向溢出。Radix 开关按实际按钮边界核验，保留既有滑块样式。
- 依桌面 tsconfig 定向检查 15 个 TypeScript 文件，语法与语义诊断为零。品牌与测试卫生通过，五语种 14,852 个键一致，脚本有 1,420 条非阻断警告。ESLint 对 `cindy-brain/index.ts` 和 `maker-host/index.ts` 各报 13 与 5 条，逐条核对基线后规则、原文与对应源码一致，其他文件无报错。
- 未运行 Electron、真实插件、实际登录、真实远程连接或生产服务，未执行整仓类型检查、打包或签名。

## 依赖与后续

本批未登记 `screenshotTranslation`。固定上游中路径匹配 `region-screenshot|regionScreenshot|screenshotTranslation` 共 71 个，其中包括 3 份验收文档。当前基线没有对应路径。仅加入 `screenshot-translation-settings.json` 无法让语言选择生效。其真实消费链需成组引入以下部分。

1. 截图快捷键、宿主会话与平台采集程序，覆盖 macOS Swift、Windows Rust 和 Linux X11，纳入独立构建、授权与回收验收。
2. 主进程 `region-screenshot` 管理、三个专用 preload、共享区域与语言协议、编辑器和工具栏、五种语言的选择界面，保留窗口隔离与取消行为。
3. `screenshotTaskHandoff.ts` 的本机附件、目标语言与任务交接。先验证实际截图、语言改变与重启后的交接，再接存储、清单和跨机预览。测试应使用受控夹具，避免采集个人桌面。
