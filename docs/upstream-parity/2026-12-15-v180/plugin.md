# OLUME 官方插件与桌面宿主兼容性

本轮只改三个插件及其测试。桌面 0.0.63、0.0.64 和开发快照 `1a99c50485` 继续用原兼容包。新包在隔离环境通过验证，均未上架。市场、桌面主线、真实资料和凭据未动。

## 为什么只有 Hacker News 和 Abstract

[旧版工作流核对](../../olume/iterations/legacy-integrations-plan-2026-12-03.md#2026-12-10-旧版使用流程复核)记录了原生「连接」的分类搜索、多账号和任务授权。独立发行的 [0.1.2](../../olume/iterations/legacy-plugin-workflows-2026-12-10.md#连接器-012-独立发行复核) 在 0.1.1 上修复按需唤醒，保留相同的两个服务及工作进程。中文加载失败和只看到这两项是两个问题。0.2.5 已有完整目录，0.2.6 继续使用同一份 OpenConnector，简版只在需要时打开。

另一个现象是连接器详情旁仍有会议。0.0.63、0.0.64、开发快照的 `GhostPluginPage.tsx` 都是 Git 对象 `7a8afe4b7e33ae4eb62512d00bb3c078587f32b9`。[详情选中项和已打开的面板](../../../apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx#L552)分别使用 `selectedId` 与 `openPanelId`，列表和详情共用 [panelAside](../../../apps/desktop/src/renderer/features/plugin/GhostPluginPage.tsx#L1815)。切换详情只改前者。建议桌面切到另一实例的详情时关闭旧面板，保留同一实例和显式打开的行为。插件无法关闭另一个实例的面板。本轮仅定位，未修改或启动桌面。

## 固定基线与采用范围

核验日为 2026-12-15。沿主线当日锁定的 [Cindy v0.1.180](https://github.com/makecindy/cindy/tree/21acff9a35e687a93d02b7a228807e8199fbf7a2) `21acff9a35e687a93d02b7a228807e8199fbf7a2`，Apache-2.0，LICENSE 对象 `d645695673349e3947e8e5ae42332d0ac3164cd7`，NOTICE 对象 `8a0a725caa23a95d89f25fdd6475d847c12501f3`。本地上游 Git 树中没有这三个 OLUME 业务包。核对上游宿主路径和 #18936 的变更路径，实际运行的安装及授权代码取自下列 OLUME 固定提交，未宣称执行完整上游桌面测试。

| 核对对象 | 固定提交 | 结果 |
| --- | --- | --- |
| 截图桌面 0.0.63 | `d38953e5835ce4f8b96d9786122093bed210be28` | 静态复核 Electron 42.11.12、缺少专用存储注入及面板状态 |
| 桌面 0.0.64 | `9d35f070a25ea7f3f408b469e82a5ef79d48bd59` | Electron 42.11.12、Node 24.19.0，旧协议 |
| 开发桌面 | `1a99c50485c6133ed94500b4a1ef16e0f8390f98` | 同上，源码版本 0.0.55 |
| 插件工作树的宿主 | `78fbc6671a650b8f0472fa31734ac22eabd611d0` | Electron 43.9.2、Node 24.23.0，含下列候选能力 |

- `direct-port`　连接器沿用 [OpenConnector v1.11.0](https://github.com/oomol-lab/open-connector/tree/3d673b103d5c14b4ade6b8fc4802fcbdafe62091) `3d673b103d5c14b4ade6b8fc4802fcbdafe62091` 的 headless 运行时、目录及原始 cast 和 json-schema 测试。保留[修改版 Apache 许可、NOTICE 与逐文件摘要](../../../plugins/olume-connectors/vendor/open-connector/)，本机嵌入执行，无新增托管服务。
- `intentional-divergence`　[#18936](https://github.com/makecindy/cindy/commit/18d94bd85e3ef17050294242b28c5d15f0e00067) 涉及宿主 `maker-host/{acpHostCore,byokModelRelay,pluginHarnessModelProxy}`、模型选择及 ACP 会话。三个业务插件均未声明模型引擎或消费该接口。会议 [summary.js](../../../plugins/olume-meetings/summary.js) 沿用 `oneshot_text`，不重复实现思考强度或引入额外密钥。若宿主开放此合同再联验。

## 主线需要整合的最小能力

三项均为 `adapted-port` 的 OLUME 业务适配。正式宿主接线和发布均为 `blocked`。下列桌面路径均相对 `apps/desktop/src/main/`，本轮未编辑。

| 包与真实入口 | 最小宿主接线 | 本轮插件行为与验证 |
| --- | --- | --- |
| 连接器 0.2.6，`main-view.html → platform-ui.js → main.js → node/worker.cjs → src/platform.ts` | 内置 Node 满足 `^22.23.4 \|\| ^24.22.1 \|\| >=26.12.1`。[nodeRuntimeBroker](../../../apps/desktop/src/main/cindy-brain/nodeRuntimeBroker.ts#L1004) 按当前账号、已确认的安装实例和方法注入独立目录及密钥。任务由 `connectorTaskSources` 传入用户选中的 `session_context.connector_connection_id` | [安装回归](../../../plugins/olume-connectors/tests/install.test.ts) 实测未授权不读密钥，获准后新进程读出 GitHub 和临时数据库。区分版本错误、权限和超时，已启用时暂时读不到原密钥会停止写入。多个授权复用回环监听，失败可重试，回调仅使用一次。原 120 秒空闲回收早于 300 秒授权期，改为 360 秒，覆盖最后一次回调的 20 秒等待。见 `tests/{catalog-startup,connector,platform}.test.ts` |
| 会议 0.2.0-candidate.5，`service.js → Library` | `ghostInstallConsent`、`ghostInstallReceipt` 的独立录音同意，`cindySlot` 路由 `meeting_recording`、两类音频转写及取消，可信录音窗口和 Library 大文件 | [归档回归](../../../plugins/olume-meetings/.tests/rollback.test.ts) 先读录音状态，再决定是否升级数据库。旧端未知请求及 UNSUPPORTED 均保留原库。认识状态请求但用户未同意录音或麦克风忙，仍可读归档。检查不申请麦克风权限。新宿主重试后由 Library 备份并升到 schema 5，已升级的库跳过探测 |
| 知识库 0.2.8，`source-view.js → /secrets → main.js → node/worker.ts` | `knowledgeSourceVault`、`olumeKnowledgeSourceVault` 与按来源、启停代次和修订选择凭据，`maker-ipc/agentInputReferences` 解析任务引用 | [表单和凭据回归](../../../plugins/olume-knowledge/tests/host-entry.test.ts) 复现原有公网连接保存为 v2 后 0.1.0 读不到。毕昇和 GBrain 原有公网槽写入 v1，保留修订号和停用状态。局域网和额外槽保持独立授权。0.2.7 已保存为 v2 的原有公网连接需在 0.2.8 再保存一次才可回退 |

## 分发与回退

1. 两个桌面基线均发送 `x-olume-version: 0.1.121`，清单的 `minCindyVersion: 0.0.55` 只说明能通过安装校验。未臆定下一版本。仅在上表能力完整的桌面声明 [legacy-desktop-plugins-v1](../../../apps/desktop/src/main/plugin-market/hostCompatibility.ts)，云端清单、详情和下载按同一能力分发。只升级系统 Node 无效。手动导入也可能绕开市场分流，桌面安装或更新时应复核实际能力。
2. 0.2.5 原包在模拟 Node 24.19.0 时返回 `RUNTIME_UPDATE_REQUIRED`，24.23.0 不注入目录时返回 `SETUP_REQUIRED`。0.2.6 在兼容宿主使用原密钥和目录。0.1.2 可读原 Abstract 绑定，不能管理新版账号。未证明旧端首次启用前可以区分密钥暂时不可读和从未创建。回退应使用原来源的发行，不用手动换源覆盖。
3. [市场更新](../../../apps/desktop/src/main/plugin-market/service.ts#L2804)按发行 ID 确认版本，回指旧发行可能触发降级。会议 schema 5 不能直接降到 0.1.1。保留可读版本，或先完整保存升级后数据库与共享媒体，再在隔离目录恢复迁移前的备份。禁止用旧备份覆盖新增资料。知识库的新增来源与引用须保留新版读取能力。

## 离线验收

- 从三个固定提交 9d35f070a2、1a99c50485、78fbc6671a 分别构建原 `GhostManager`、快照处理及 KV 存储，禁用外网，以临时目录安装重开。原始 0.2.5、0.2.7、0.2.0-candidate.4 和本轮三包共 18 次均保持原实例、批准、启用。安装成功不证明可运行。分别用同源 0.1.2 升到两份完整连接器再回退，实例、合成 KV 与 Abstract 绑定均保留，重复安装被拒。模拟市场改本地来源时旧数据归档，活动 KV 清空，确认触发密钥迁移回调，未调用系统钥匙串。
- 在 `plugins/olume-connectors` 运行 `node ../../node_modules/vitest/vitest.mjs run --config vitest.config.ts`，设置 `OLUME_CONNECTOR_COMPAT_FROM`、`OLUME_CONNECTOR_COMPAT_TO` 为比对过发行摘要的 0.1.1、0.1.2 包。Node 24.23.0 和 26.0.0 各通过 84 项，含 42 项上游原测。前者打开完整目录，后者低于 26 系列补丁要求，实测返回 `PROTOCOL_ERROR / RUNTIME_UPDATE_REQUIRED` 且未建库。
- Chromium 148 在 1016×800 视口通过回环加载解包页面、真实工作进程和临时 SQLite，目录共 1,735 个平台，第一页 75 项，可搜索并展开 GitHub 授权，模拟不兼容错误后可打开简版。平台数是目录数量，不代表全部供应商已联调。
- Node 22.23.4 在根目录运行 `node --import tsx --test plugins/olume-knowledge/tests/*.test.ts`，`OLUME_KNOWLEDGE_UPGRADE_PACKAGE` 分别使用固定开发快照重建的 0.1.0 与原 0.2.7 候选，两轮各 40 项通过。另用旧版入口和合成 REST、MCP 验证保存及停用后的回退。
- Node 22.23.4 在根目录运行 `node node_modules/vitest/vitest.mjs run --config plugins/olume-meetings/.tests/vitest.config.mts`，86 项通过。替换为 `.preview/vitest.config.mts --maxWorkers=1` 后 Chromium 1 项通过，覆盖五种语言、两种主题、两种尺寸、旧端拦截和刷新恢复。
- 三插件 TypeScript 检查及会议 ESLint 通过。插件工作树的桌面 Vitest 定向执行 `nodeRuntimeBroker`、`connectorTaskSources`、主进程和共享 `ghostInstallConsent`、`ghostInstallReceipt`、`agentInputReferences` 及 `plugin-market/__tests__/api.test.ts`，七个文件 201 项通过。
- 未启动正式桌面，未连接供应商、线上市场或真实账户。没有验证正式签名包中的录音设备、OAuth、转写、旧秘密迁移及 Windows/Linux 实机。未改根 IPC、主线、TapDB、服务端和统一交接。

| 本轮离线包 | 字节 | 本次构建 SHA-256 |
| --- | ---: | --- |
| olume-connectors-0.2.6 | 15135270 | `8976fca916547b2f56896c834478d26c13199253afe347c649715017a7238817` |
| olume-meetings-0.2.0-candidate.5 | 64019 | `bf9545554715e4548f9fc1e3b02a9b77871d2bb7b1157658a2e42d3a45e1cb1f` |
| olume-knowledge-0.2.8 | 1619484 | `69db0ea13abbc7da4eff28375aa30f7677909b76b489cf0c23c925c264194eba` |
