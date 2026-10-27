# C / S01-B + N01：客户端云能力边界

> 总控整合补记（2026-10-27）：本批已通过 `f50109afac39118a4c9c9429f6bcae787502f52f` 合入 `codex/olume-foundation`，专项原分支已同步 GitHub。版本、完整桌面类型检查、公共测试卫生基线与文档收尾已完成，详见 [统一验收](../ACCEPTANCE.md)。下文保留专项交付时的记录，“待总控”事项以此补记为准。

日期：2026-10-27（Asia/Shanghai）。状态：本批关键入口实现与定向验证完成；S01-B / N01 整体仍为部分完成。未部署、未验收真实桌面。

## 范围与来源

- 唯一写入工作树：`/Users/horacejett/Documents/OLume-next-worktrees/cloud-capabilities`；分支 `codex/cloud-capabilities`；remote `horacejett/olume-next`。
- 共同基线：`d69e1767d89023bc89a00d5b1af325863068ba9d`。
- 上游：`makecindy/cindy`，`v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0；2026-10-27 核验本地 Git 对象，保留 LICENSE、NOTICE。基线与完整服务盘点见 `docs/upstream-parity/BASELINE.md`、`docs/upstream-parity/2026-10-27/services.md` 第 3–6 节。
- 维护者已授权实施和离线定向测试。无部署、付费模型、真实桌面/preview、生产凭据或旧用户目录操作。pnpm/SQLite/原状态管理保持。TapDB 长期禁用。

拟写文件范围（先于代码修改登记）：

- `apps/desktop/src/main/appCapabilities.ts`：按服务端点投影，保留 owner 切换边界；显式关闭尚无后端合同的资料编辑/账单。
- `apps/desktop/src/main/serverApiClient.ts`：共用请求入口空基址短路，含刷新后重新求值。
- `apps/desktop/src/main/heartbeatService.ts`、`packages/heartbeat-client/src/client.ts`：无端点不启动请求/定时器，保留退出、换人、跨区。
- `apps/desktop/src/main/billing/index.ts`、`profileEdit.ts`、`ossPublicUpload.ts`：真实 IPC 业务体拒绝不支持的写入/支付；上传空地址不请求。
- `apps/desktop/src/main/device-link/index.ts`：现有启动、仲裁回调和跨区恢复路径按具体服务检查，不更改存储或协议。
- 上述模块的现有测试；如心跳共享包没有测试运行器，优先并入桌面心跳测试通过真实包入口验证。
- 本报告。若需调整 UI 将先读设计/i18n规则；当前计划只改 main 边界，复用现有错误码提示。

不写 account-service、legacy-olume-import、公共账户 wire 类型、schema/migration、锁文件、原生配置、package 版本、根 AGENTS/README/CHANGELOG/状态正本。共享文件及版本由总控串行整合。

## 实施映射与采用方式

表中 `main/` 相对 `apps/desktop/src/`。上游与本仓采用同路径；appCapabilities、serverApiClient、heartbeatService、billing/index、profileEdit、device-link/index、heartbeat-client/client 七个生产文件在共同基线与上游之间无差异（`git diff --stat <上游> <共同基线> -- <路径>` 无输出）。LICENSE Git blob 两者均为 `d645695673349e3947e8e5ae42332d0ac3164cd7`。保留原实现，在本批测试中复现既有合同；没有启动上游真实应用。

| 行为 | 上游文件 / 本仓文件与测试 | 状态、差异与回退 |
| --- | --- | --- |
| 登录与服务能力 | `main/appCapabilities.ts`；`__tests__/appSessionPolicy.test.ts`、`appCapabilitiesIpc.test.ts` | `adapted-port`，已实施，登录不再放行全部服务；无健康探针，不借 auth 地址替代其它服务 |
| 请求重试 / 区域解析 | `main/serverApiClient.ts`、`__tests__/serverApiClient.test.ts` | `adapted-port`，已实施，保留刷新、注销与错误脱敏，空基址显式 unsupported |
| 心跳生命周期 | `main/heartbeatService.ts`、`packages/heartbeat-client/src/client.ts`、`main/__tests__/heartbeatService.test.ts` | `adapted-port`，已实施，无端点无 timer，换人/切区保持 |
| 账单 / 余额 / 订阅 | `main/billing/index.ts`、`billing/__tests__/index.test.ts` | `intentional-divergence`，已实施，OLUME 无对应合同；原始用量不伪装为 credit/余额/订阅 |
| 资料编辑 / 头像 | `main/profileEdit.ts`、`main/ossPublicUpload.ts` 及现有测试；生产由 `bootstrap-electron.ts` 注入依赖 | `intentional-divergence`，已实施，无 profile PATCH 合同先拒绝上传/保存；保留原资料和无修改成功语义 |
| 跨设备启动 | `main/device-link/index.ts`、`main/device-link/ipc.ts`；`__tests__/deviceLinkIpc.test.ts`（实际注册的 IPC） | `adapted-port`，已实施，未部署不参与联网仲裁/建连，沿用 teardown 和 realm generation；IPC 实测通过，启动 WS 生命周期仅源码复核 |
| SkillHub / OAuth | `main/skillhub/hubApi.ts`、`cindy-brain/index.ts` 中 broker 边界 | `adapted-port`，复用既有 SkillHub/OAuth 实现，共用能力与请求层覆盖空端点；hubApi、installService、publishServiceOwner、ghostOauthBroker 测试通过，不恢复旧 SkillHub 或上游地址 |

回退按本批提交撤销代码；服务未就绪继续保持空端点/本地模式。未来支持资料/支付需实现合同并重新启用能力，不能仅添加账户 URL。

## 阶段进度

- 已读本工作树 AGENTS、PROJECT-STATE、NEXT-PHASE、服务归档及工程/进程边界/产品/区域规则；已读取并应用 code-simplifier，完成复核。
- 已核实真实入口：billing handler、profile 业务体、serverApiFetch、heartbeat init、device-link 仲裁启动；profile PATCH 与账单路由不在当前 account-service 合同内。
- 依赖已由总控安装，`.codex-audit/dependencies-ready` 确认 Node 22.22.3 / pnpm 10.33.2；测试最多 2 workers，完整 desktop typecheck 留总控整合。

## 验证与交付

以下阶段记录保留当时语境，最终结果见后文。未做全出站审计，不能宣称全离线。

### 21:20 阶段记录

- 能力投影、serverApiFetch、心跳 host/client、OSS 空基址已修复；首轮新增回归在旧实现上 11 失败 / 37 通过（4 文件，333ms），修改后相关 5 文件 53 项通过（820ms）。
- 资料/账单回归先红：8 项新增失败，加上 2 项既有头像夹具漂移。资料图标夹具从产品 icon 改为用已有 sharp 生成的固定 512px PNG / 1024px JPEG；未修改生产图片或降低尺寸守卫。
- 账单 74 项、投影 24 项、既有 device-link IPC 72 项、SkillHub API 3 项通过；资料修复后 37 项通过。
- 模型凭据 27、模型刷新 31、自配模型路由 84、app-session 边界 9、TapDB 禁用 1 项回归通过；连同资料共 6 文件 189 项、1.76s。
- `@cindy/heartbeat-client build`（tsc --noEmit）、端点字面量守卫和 `git diff --check` 通过。完整 Desktop typecheck 仍由总控执行。
- Device Link 在既有启动/仲裁/取 token/区域恢复路径补具体 capability 检查，不修改原 generation 与 teardown。新增 IPC 回归正在验证“登录但无 relay → 零目录请求、保留 keepAwake”；没有运行真实 WS 或完整 Desktop bootstrap，不能将该项记为真机验收。
- 未新增 UI/i18n 代码；main 返回既有 UNSUPPORTED_CAPABILITY，Renderer 仍按原来的提示处理（个人资料保存弹窗当前使用通用保存失败提示）。这是本批提示精度的保留项。
- 心跳测试去掉了每用例 resetModules，使用既有 onQuit 清理模块状态，减少重复导入。若根 test-hygiene 要求收紧既有基线，交由总控更新公共基线文件，不在本工作树越界修改。

### 最终行为与验证结果

- 主进程按当前 session realm 的端点分别判断账户、模型、Device Link、SkillHub、OAuth broker、心跳；本地/未登录/owner 切换中均不开放。只配 auth/model 不会自动开放其它服务，旧 SkillHub 字段不作兜底。非空端点表示显式配置，不是健康探测或实际部署成功。
- `serverApiFetch` 在 token、bodyFactory、timeout 和网络之前拒绝空/空白基址；401 刷新后重新解析的区域无端点时，不再请求、不误退登。已有刷新、脱敏和固定身份 teardown 合同保持。
- 主进程心跳在未部署区域不创建 client；共享包直接收到空地址时返回 stopped handle，不发 tick、不创建 timer。旧 handle 不能上报另一 owner/realm 的 uid；退出和本地模式清理保持。
- 账单/credit 余额/订阅/充值与支付跳转默认返回 `UNSUPPORTED_CAPABILITY`，不会把账户服务的原始 units 当作旧账单合同。个人资料变化在 OSS 上传/PATCH 之前拒绝，原资料仍可读；无变化保存成功、取消零上传语义保持。OSS 自身也拒绝空基址。
- Device Link 启动、仲裁成功、token 获取与跨区重启复查能力；既有 teardown/generation 不重写。真实 IPC 注册入口在登录但无 relay 时拒绝设备目录请求，仍允许本机 keepAwake；配置 relay 后调用原目录服务。
- 为已支持后端保留原资料与账单行为测试，使用既有依赖注入面增加 main 内部 capability guard；Renderer 无法传入这些 guard。SkillHub install 测试补齐新的能力返回类型；没有修改公共 wire 类型或发布支持合同。

最终合并定向命令（Node 22.22.3 / pnpm 10.33.2；内存网络替身、无生产/付费请求）：

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:$PATH"
pnpm --filter desktop exec vitest run \
  src/main/__tests__/appCapabilitiesIpc.test.ts \
  src/main/__tests__/appSessionPolicy.test.ts \
  src/main/__tests__/serverApiClient.test.ts \
  src/main/__tests__/heartbeatService.test.ts \
  src/main/__tests__/ossPublicUpload.test.ts \
  src/main/__tests__/profileEdit.test.ts \
  src/main/billing/__tests__/index.test.ts \
  src/main/billing/__tests__/projection.test.ts \
  src/main/__tests__/deviceLinkIpc.test.ts \
  src/main/skillhub/__tests__/hubApi.test.ts \
  src/main/skillhub/__tests__/installService.test.ts \
  src/main/skillhub/__tests__/publishServiceOwner.test.ts \
  src/main/cindy-brain/__tests__/ghostOauthBroker.test.ts \
  src/main/model-access/__tests__/credentialsSync.test.ts \
  src/main/model-access/__tests__/modelsSyncRefresh.test.ts \
  src/main/maker-host/__tests__/providerRoute.test.ts \
  src/main/__tests__/appSessionBoundary.test.ts \
  src/main/__tests__/olumeAnalyticsDisabled.test.ts \
  --maxWorkers=2 --minWorkers=1
```

结果：**18 文件、526 项通过，7.27 秒**。临时日志 `.codex-audit/cloud-final-tests.log`，关键结果已写入本报告。测试是在本机 macOS/Node 上运行，不能替代真实 Electron、安装包或 Windows/Linux 实测。

| 其它命令 | 实际结果 |
| --- | --- |
| `pnpm --filter @cindy/heartbeat-client build` | 通过，执行 `tsc --noEmit` |
| `node scripts/check-endpoint-literals.mjs` | 通过 |
| `git diff --check` | 通过 |
| `node scripts/check-test-hygiene.mjs` | 默认 `origin/main` 不存在，未执行扫描；仓库实际远端分支是 `origin/codex/olume-foundation` |
| `GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs` | 全仓扫描无新增违规，退出 1：**仅有 1 条旧基线可收紧**；详见下面整合动作，不宣称门禁已通过 |
| 完整 Desktop typecheck / build / UI check | 按分工留总控；本批无 Renderer 改动，未启动 UI 或真实桌面 |

### 新增/调整测试的价值

全部复用现有文件，unit tier；网络用内存 fake，图像夹具用既有 sharp 在内存生成。没有增加测试文件或引入依赖。

| 文件 | 生产入口与可观察结果 | 原缺口 / 最小失败输入（S01-B，服务归档 §4.1–3） |
| --- | --- | --- |
| `appCapabilitiesIpc.test.ts` | getAppCapabilities / requireAppCapability，正确暴露支持状态与 IPC 错误 | 原来仅测登录；cloud + 仅 auth/model 配置误开放全服务。共用边界组墙钟 820ms |
| `appSessionPolicy.test.ts` | deriveAppCapabilities 的 local 与 owner pending 关闭 | 原合同更新为显式完整端点夹具，断言未减；无新增机械测试 |
| `serverApiClient.test.ts` | 真实请求函数，无端点不取 token/正文、不请求、不误退登 | 原测试仅有合法地址；空白地址、401 后 resolver 变空。组内 22 项执行 7ms |
| `heartbeatService.test.ts` | initHeartbeatService 与真实 createHeartbeatClient，无 timer/请求，换 owner/realm 清理 | 原包没有测试 runner，原 host 总给非空地址；cloud + 空地址、pending、旧 handle 取新身份。组内 10 项执行 11ms |
| `ossPublicUpload.test.ts` | uploadPublicAsset，未部署不 presign/PUT | 原来假设 URL 存在；token 有效但基址为空。组内 11 项执行 6ms |
| `billing/index.test.ts` | createBillingHandlers，余额/目录/订单/跳转未支持时无传输与外部打开 | 原 fixture 假设完整服务；生产默认 guard + 已配置账户/模型地址。组内 74 项执行 12ms |
| `profileEdit.test.ts` | updateProfile/getProfileEditState，禁止上传/PATCH并保留展示，无修改成功 | 原 fixture 假设 profile 后端；改名/换头像/重置 + 当前无合同。修正两项生产图标变化导致的既有夹具失败。组内 37 项执行 47ms |
| `deviceLinkIpc.test.ts` | registerDeviceLinkIpc 注册后的实际 handler，未配置无目录请求，keepAwake 保持 | 原 handler body 测试绕过 IPC gate；新用例用真实能力投影和注册入口。独立文件约 6.05s，主要为既有大型 IPC 依赖图收集（5.86s）；最终组内 73 项执行 23ms，不为压缩耗时重构业务图 |
| `skillhub/installService.test.ts` | 保留安装、取消、owner 边界行为 | 仅补新增字段的类型契约；82 项执行 1265ms |

code-simplifier 已复核本批：保留小范围 guard 和既有依赖注入，不创建新服务框架或健康探针；资料无变更分支提前退出，移除原位置重复判断；心跳用退出清理取代测试逐例模块重载。未顺带改状态管理、存储、插件运行时或用户自配通道。

### 保留差异、未验证路径与下一步

- `intentional-divergence`：资料写入、账单/credit/支付均关闭，直到 OLUME 对应服务合同实现并验收；地址非空不改变这两项。现有个人资料保存 UI 只显示通用保存失败，未增加服务状态 UI；建议后续独立改善提示。
- `not-started`：27 类服务的全量网络审计。公共端点发现/CDN、更新/下载、诊断与日志上传、Chat/云伙伴、托管语音、插件市场、官方 hook、账号内其它 API 与移动端仍需独立跟踪；本批不能声明全离线或所有空端点路径均已关闭。
- 复核了 Device Link 启动与切区源码，但没有跑真实 WS、所有重连时序或完整 bootstrap；无 Windows/Linux/macOS Electron 运行、打包签名或跨设备实测。更广集成测试留下一批。
- local Bot/用户自配模型/第三方连接未施加新 gate；providerRoute 84 项和既有取消/owner 隔离回归通过，不代表全部 Bot 端到端已验证。
- TapDB 的已有禁用入口未修改，本批禁用回归通过；没有抓包或允许恢复统计。
- 无新增服务端、无部署、无真实用户数据/凭据访问。回退本提交不涉及数据迁移；仍必须保留空端点，不回连上游。

**总控必须处理的整合动作：**

1. 合入后统一运行完整 Desktop typecheck；此工作树未运行全量检查。
2. 收紧 `scripts/test-hygiene-baseline.json` 中 `apps/desktop/src/main/__tests__/heartbeatService.test.ts` 的 `resetModules: 1`（现在为 0，条目可删除），再运行卫生门禁。扫描证据：本文件 `resetModules=0 / realWaits=0 / sourceReads=0`。基线属公共文件，本工作树未改。
3. 递增受影响包 patch：`desktop` 当前 0.0.7、`@cindy/heartbeat-client` 当前 0.0.0；无锁文件或版本修改，由总控随整合处理。
4. 更新 PROJECT-STATE/NEXT-PHASE/CHANGELOG，并统一远端同步。本分支不自行 push，不向其它会话发消息。

拟加入 CHANGELOG：

> OLUME 云能力按当前区域实际配置分别开放；未部署服务停止空地址请求与心跳定时器，切换账号/区域时保留原清理边界。尚未实现的个人资料云保存、账单与支付在主进程明确拒绝；本地模式、自配模型和本机唤醒继续可用。18 文件 526 项定向测试、心跳类型检查与端点守卫通过；真实桌面/跨平台/全网络审计未完成，公共测试卫生基线收紧及完整 Desktop typecheck 随整合完成。

提交按 `git commit -s` 生成，提交号由 Git 历史与最终交付提供，避免在同一提交内容里写入尚未产生的 SHA。
