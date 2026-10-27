# 桌面通道账户绑定接入

工作线 C，2026-10-27。分支 `codex/gateway-binding-ui`，基线 `9691046a95f8d34284a5d77b5c242d6b985f0b67`。本分支实现与隔离验证已完成；真实设置入口仍需整合补丁，产品闭环目前为部分完成。主入口、根版本与状态台账由整合会话统一维护；本专项不 push。

## 来源与行为映射

- Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0，保留既有声明。
- New API `v1.0.0-rc.21` / `bde9b2f44887d34ec54799ae191d50f97914359e`，AGPL-3.0，仅服务端协议适配；本次不复制其源码。
- OLUME 账户合同来自本基线 `apps/account-service/src/service.ts`、`sessions.ts` 及 `docs/olume/iterations/account-identity.md`；不直接请求网关管理接口。

| 行为 | 来源/现有实现 | 本次实现与证据 | 状态 |
| --- | --- | --- | --- |
| GET 绑定，再显式 POST expectedBindingId/deploymentId；保持 OLUME UUID | account-service service/sessions、service.test | `main/gateway-binding/{service,ipc,index}.ts`、`shared/gatewayBinding.ts`；真实账户服务/IPC 18 项 | intentional-divergence |
| 凭据恢复、目录刷新、账号世代隔离 | Cindy model-access credentialsSync/index | `model-access/{credentialsSync,index}.ts` 及状态机/组合测试，增加暂停和安全恢复 | adapted-port |
| 设置行、表单、双主题 | Cindy settingsRowClasses / UI primitives | `GatewayBindingSection.tsx` + 五语 namespace + 9 项组件测试及 UI 预览 | adapted-port |
| 单次提交、取消、未知结果、不自动重发 | 新版账户合同，无上游对应 UI | main 的 GET 快照仅可提交一次；提交响应不可直接再次提交；18 项业务测试覆盖 | intentional-divergence |
| 真实入口 | bootstrap/preload/SettingsView/vite-env | 文件归属 B；`gateway-binding-integration.patch` 已生成并通过 apply --check，由整合会话应用 | blocked（待整合） |

新增绑定产品流程属于 `intentional-divergence`，同步器与组件边界复用属于 `adapted-port`。不改登录状态机、不迁移旧版配置、不触碰生产或真实用户数据。

## 已确认的边界与限制

1. POST 明确轮换当前会话的推理令牌，成功后只 GET 凭据与目录，不再调用 rotate。提交前暂停同步并清除旧 key/endpoint/catalog，使失败恢复不能沿用已撤销令牌。
2. 同一网关账户重新授权可能保留绑定 ID。合同没有操作 ID / 提交回执版本；连接中断后 GET 相同 ID 不能证明提交未发生。展示结果未知，允许显式读取状态和恢复当前凭据，不自动重发 POST，也不把读取成功改写为原操作成功。
3. 运行中的进程可能已经捕获旧 key；沿用既有 Codex key 刷新机制，忙碌 host 在空闲后刷新。服务端撤销使旧 key 不能继续成功推理；客户端阻止新目录路由继续使用本地旧凭据。没有执行真实模型请求。
4. 密码仅存在于表单临时状态、DOM 和一次 IPC/HTTP 请求中，发送与取消即清空输入；不保存、记录或进入 Agent。JS 字符串不能保证内存物理擦除。Renderer 不接收 OLUME token、网关 key/cookie，也不能指定服务 URL。
5. macOS/Windows/Linux 真实应用及打包未运行。仅合成服务/IPC/组件验证；ui:check 为隔离预览。

## 验证记录

实施前：`pnpm --dir apps/account-service test -- --maxWorkers=2`，5 文件 / 65 项通过（该 package 透传 `--` 不保证 worker 限制；后续使用 exec vitest 参数直接传入）。无真实网络、无依赖安装。


## 最终实现与证据

- `shared/gatewayBinding.ts` 定义安全结果、固定错误码和三个专用频道；`preload/gatewayBinding.ts` 只映射 read / submit / cancel，不公开通用 invoke。
- `main/gateway-binding/index.ts` 仅通过 authManager 公共 getter 捕获当前 owner、realm、token 和已配置账户服务；`ipc.ts` 使用现有 trustedAppRenderer 顶层来源闸。凭据不经过 Renderer 响应，也未加入远控/Agent 工具索引。
- `service.ts` 保存窗口与 owner/token/端点关联的单次 GET 快照。POST 的 deploymentId、expectedBindingId 均由 main 注入；严格校验表单及长度，拒绝额外字段和自报 URL。单飞期间返回 BUSY；不对 POST 自动刷新 token、重试或跟随重定向。每次绑定 HTTP 请求最多等待 20 秒，定时器在 finally 清理。
- POST 前调用既有同步器的 suspend：增加世代、阻止同步/轮换、清空 endpoint/目录并删除本机 xd key。queued rotate 也在等待之后重新检查世代；目录排队补发检查凭据就绪状态，防止旧请求结束后在暂停期间重新填回模型。成功只走现有 GET 凭据和 GET 目录链；目录失败显示连接尚未就绪，不暗示重新提交授权。
- `GatewayBindingSection.tsx` 显式提供重新授权、更换账户、未绑定时连接。每次打开表单先 GET。密码使用受控 Input 的组件临时值，发送/取消清空；ref 卸载回调也清空 DOM，账户切换或退出使旧表单和响应失效。没有 app store/localStorage/文件持久化密码。
- 取消在网络提交以后保守显示结果未知；用户仍可读取最新状态、恢复当前连接。没有操作回执版本时，不能把 GET 成功当成上次提交确认，未知提示继续保留。新的授权必须重新读取并由用户再次明确操作。
- code-simplifier 复核已完成：复用一个 credentialsSync，不增加第二套模型同步器；反馈文案改为线性分支；POST 成功响应只展示结果，不能当成下一次提交凭证。既有刷新分支的 throwIpcError 显式 return，消除 no-fallthrough 对 never 返回函数的误报，行为不变。没有顺带重构账户登录或旧客户端。

### 验证命令与结果

工作目录为本新仓 worktree，PATH 使用缓存 Node 22.22.3 / pnpm 10.33.2；未安装依赖。

```bash
pnpm --dir apps/desktop exec vitest run \
  src/main/gateway-binding src/main/model-access/__tests__ \
  src/renderer/components/settings/__tests__/GatewayBindingSection.test.tsx \
  src/preload/__tests__/gatewayBinding.test.ts \
  src/main/security/__tests__/trustedAppRenderer.test.ts --maxWorkers=2
```

19 文件、241 项通过，4.32 秒。包括绑定/实际账户服务 18 项、组件 9 项、preload 1 项及模型/来源安全回归。真实账户服务在内存里运行，gateway adapter、Electron I/O 和本地密钥存储使用合成替身；未执行推理。最后简化单次快照后，绑定 18 项单独复跑通过（0.48 秒）。首次新增测试发现内存 account UUID 和 membership UUID 不是同一字段，已改为比较前后完整账户数据；未更改服务合同来迎合测试。

```bash
pnpm --dir apps/desktop exec tsc --noEmit --skipLibCheck --target esnext \
  --module esnext --moduleResolution bundler --allowImportingTsExtensions \
  --strict --esModuleInterop src/main/gateway-binding/service.ts \
  src/main/gateway-binding/ipc.ts src/shared/gatewayBinding.ts \
  src/preload/gatewayBinding.ts src/main/gateway-binding/__tests__/binding.test.ts
```

边界服务、IPC、shared、preload 和账户服务组合测试的严格类型检查通过。完整桌面 typecheck 依约留给整合会话，没有重复运行；此结果不包含 host/bootstrap 或全 Renderer 类型检查。

定向 ESLint：`src/main/gateway-binding`、shared、preload helper/test、设置组件/test 及修改过的模型同步模块/test 均通过。`pnpm check:i18n-glossary` 通过；既有 18 处 proposed 术语提示不属本次新增违规。`git diff --check` 与 `git apply --check docs/olume/iterations/gateway-binding-integration.patch` 通过。

```bash
pnpm ui:check --changed=HEAD --theme all
pnpm ui:check --page gateway-binding --case all --theme all --locale all
```

- 改动覆盖检查：266/266 变体通过，未覆盖列表为空；22 个现有预览页被 i18n 入口变更选中。此轮在最终的文案/密码卸载清空完善前运行；完善后新页面全矩阵重新验证。
- 最终绑定页面：7 场景 × 5 语言 × 2 主题 = 70/70 通过，21.8 秒，零页面错误。场景为重新授权、未绑定、替换冲突、未知结果、取消、未配置服务、目录恢复失败。
- 环境 macOS arm64 隔离 Electron 42.11.12 / Chromium 148.0.7778.280，1040×760；未启动完整 OLUME。已查看 overview、授权表单以及深色韩语未知结果完整截图，未见布局溢出。其他页面的 sr-only/裁切提示及 fixture 缺省宿主 API 属预览证据限制，不能当成完整应用验证。
- 过程证据：`artifacts/ui-check/changed-nwshEu/`、`artifacts/ui-check/gateway-binding-xZ4CV5/`；正式结论在本文件。日志在 `.codex-audit/gateway-binding-*.log`，均未提交。

### 整合步骤与剩余验收

1. 整合本分支提交后，在目标分支检查并应用 `docs/olume/iterations/gateway-binding-integration.patch`。四个 hunk 组分别引入 main 初始化、preload namespace、设置页用户资料后的独立模型连接区、ElectronAPI 声明。初始化放在 initModelAccess 之后；未修改这四个源文件，以免覆盖 B。
2. 由整合会话统一版本、根 CHANGELOG/状态台账并集中 typecheck。已收到其对旧 skillhub mock 能力字段补齐的接续通知，本分支未重复修改。旧 cloud-profile-integration.patch 已由整合会话应用，不再重复。
3. 应用入口补丁后验证设置页真实可达及主进程 IPC 注册，再按已有授权边界决定完整应用验收。未应用补丁前不可宣称产品入口已完成。
4. macOS 真机、Windows/Linux 运行与打包仍未实测。新模块不含平台分支、Shell、文件路径或新增打包资源；复用现有 Electron net、safeStorage 与 Codex host 刷新。静态跨平台适配不等于平台实测。
5. 没有真实服务部署、生产账号、旧版目录、DNS/路由/额度/凭据操作，也没有付费请求、发布或 push。无依赖、lockfile、持久化格式和后台定时任务变化。密码物理内存擦除、真实断线后服务端的最终提交确认仍受 JS 与现有服务合同限制。

整体状态：本专项模块与合成验证完成，入口整合和真实环境验收未完成。下一动作是整合补丁与集中类型检查，不是再次批准开发方向。


## 提交交接

功能里程碑：`47caa3ea7`（DCO，`feat(olume): add explicit model account authorization`）。后续文档提交仅记录此 SHA 并去除补丁文件的空白上下文行尾空格；四个目标文件内容不变。请合入本分支的两个提交后再应用补丁。未 push，根版本、CHANGELOG 和入口最终验收由整合会话继续。

## 2026-10-28：修复已发送轮换与绑定竞态（P2）

本节是前述交付的后续修复记录，不回写历史验收结果。修复基线为 `0d1c4cd8d7dcf58d8c9f77a981f30001a87f1910`，分支仍为 `codex/gateway-binding-ui`。账户服务源码最后变更为 `e329b3f7f7e169cdb5d469a91ac112c5c015ca18`；沿用前述 Cindy 固定版本、commit 与来源声明。整合会话已另行合入原功能及入口补丁，本 worktree 不重复修改入口、根版本、状态正本或 CHANGELOG，也不 push。

### 缺陷与服务端依据

只增加 epoch 能阻止旧响应落盘，不能撤销已经发出的 `/credentials/rotate`。原实现可出现：旧 rotate 等待服务端执行 → binding POST 换发 key → GET 恢复且状态为 ok → 旧 rotate 最后提交 → 旧响应被 STALE_ACCOUNT 丢弃，但本地 key 已失效且仍显示 ok。

已运行 A 提供的独立复现脚本（`account-offline/.codex-audit/gateway-binding-inflight-rotate-repro.cjs`，读取锁定基线的真实 credentialsSync，所有服务与存储为内存替身）：绑定恢复后 `localKeyMatchesServer=true, status=ok`，释放旧轮换后 `localKeyMatchesServer=false, status=ok`，确认原问题。本节及提交的 BDD 是正式证据，临时脚本不作为唯一交接依据。

服务合同允许按真实服务端会话恢复，不需要新增端点：

- `apps/account-service/src/sessions.ts:48` 的 `tokens()` 签发 issuer / audience / region / sid；`refresh():161` 保持 sid。
- `issue():128` 每次新登录创建新 sid，并撤销同 issuer、账户、设备的旧会话。
- `rotateInference():296` 在事务内重新验证指定 sid，只更新该会话的 inferenceToken。旧会话已撤销时迟到请求返回 UNAUTHORIZED；另一设备仍有效的旧 sid 即使完成轮换，也不能改写新 sid 的 token。
- `service.ts:389` 的 GET credentials 与 POST rotate 使用认证出的当前 sid；绑定更新同样只轮换当前会话的 token。以上为真实源码与内存服务验证，不代表线上服务已部署或联调。

### 修复行为与源码映射

| 行为 | 实现 / 验证 | 实施状态 |
| --- | --- | --- |
| 已发出的 rotate 明确结束后才允许同 sid 的绑定 POST | `credentialsSync.ts` 的 rotation flight、waitForRotation；`gateway-binding/service.ts` await suspend；真实同步器 + 内存账户服务 BDD | adapted-port（在现有同步器中补齐顺序约束） |
| 等待取消或 20 秒超时只结束本次绑定；不清除旧写入记录、不自动补发 | 同步器等待清理 timer/listener；service 的 abort/单次快照；取消和超时 BDD | intentional-divergence（新增串行化保护） |
| 网络、超时、5xx 或损坏响应按结果未知处理；GET/retry/resume 不得放行同 sid | `recordRotation`、`rotationError`、主进程固定错误映射；未知结果 BDD | intentional-divergence |
| 真正的新登录会话可以恢复；普通 refresh、缺失 sid、同 sid 切回不能解锁 | 新增 `credentialSessionScope.ts`；model-access/index 将稳定会话范围传入同步器，新 sid 增加凭据与目录 generation；真实 refresh/issue 及 main 接线 BDD | adapted-port（沿用账户服务既有会话合同） |
| 轮换 POST 不因 401 自动刷新后重发；网络结果按保守语义处理 | 原 serverApiFetch 设置 skipAutoRefresh、20 秒 timeout、脱敏错误；main 接线 BDD 验证一次 POST、零 auth refresh | adapted-port |
| 等待和未知结果可见且有恢复指引 | shared 固定错误码；中简/中繁/英/日/韩两条错误文案，未知结果提示退出并重新登录；组件错误分支测试 | intentional-divergence |

会话范围由账户 / realm / 账户服务 issuer / 稳定 sid 共同限定；不会用 token 字符串、客户端切换 generation 或时间流逝清除未知记录。sid 只从 authManager 已接受的 token 解码，校验形状及匹配 issuer/region/audience；它不是新认证机制，授权仍由服务端验签。缺少合法 sid 时保守保留原屏障，不能用缺字段绕过。新 sid 恢复不要求重建同步器或重启应用；旧 sid 的未知记录仍保留，防止切回旧登录绕过。

code-simplifier 复核：复用既有 credentialsSync/GET 恢复/服务端会话合同；仅一处记录已发送轮换，统一 wait/resume/sync 的判断，无自动补发、额外后台任务或另一套凭据同步器。没有修改账户服务、持久化格式或登录授权规则。

### 验证命令与结果

环境为同一新仓 worktree，缓存 Node 22.22.3 / pnpm 10.33.2，无依赖安装。所有测试最多 2 workers。

```bash
pnpm --dir apps/desktop exec vitest run \
  src/main/gateway-binding src/main/model-access/__tests__ \
  src/renderer/components/settings/__tests__/GatewayBindingSection.test.tsx --maxWorkers=2
```

18 文件、261 项通过（4.23 秒）。绑定/真实账户服务 25 项，凭据同步器 32 项，稳定 sid 解析 12 项，真实 main 组合 12 项，设置组件 14 项，其余为相关模型访问回归。新增证据覆盖：旧请求延迟提交、取消、等待超时、网络结果未知、明确拒绝、401 不自动重发、普通 refresh 保持 sid、新登录撤销旧 sid、另一设备旧 sid 成功也不污染新会话，以及同 sid 切回仍受阻。

```bash
pnpm --dir apps/desktop exec tsc --noEmit --skipLibCheck --target esnext \
  --module esnext --moduleResolution bundler --allowImportingTsExtensions \
  --strict --esModuleInterop src/main/gateway-binding/service.ts \
  src/main/gateway-binding/ipc.ts src/shared/gatewayBinding.ts \
  src/main/gateway-binding/__tests__/binding.test.ts \
  src/main/model-access/credentialSessionScope.ts \
  src/main/model-access/__tests__/credentialSessionScope.test.ts \
  src/main/model-access/__tests__/credentialsSync.test.ts
```

相关严格类型检查通过。定向 ESLint 覆盖修改的 gateway-binding、model-access 同步/接线/测试、shared 和设置组件测试，通过。完整桌面 typecheck 依约留给整合会话，本轮未执行。

最终简化后仅复跑涉及改动的核心文件：

```bash
pnpm --dir apps/desktop exec vitest run \
  src/main/gateway-binding/__tests__/binding.test.ts \
  src/main/model-access/__tests__/credentialsSync.test.ts \
  src/main/model-access/__tests__/credentialSessionScope.test.ts \
  src/main/model-access/__tests__/desktopCloudReadiness.test.ts --maxWorkers=2
pnpm --dir apps/desktop exec vitest run \
  src/renderer/components/settings/__tests__/GatewayBindingSection.test.tsx --maxWorkers=2
pnpm check:i18n-glossary
git diff --check
```

核心 4 文件 / 81 项通过（1.41 秒），最终文案 1 文件 / 14 项通过（1.23 秒），不是额外 95 项独立场景。术语检查首次发现登录提示中的“会话”与产品任务术语冲突，已将五语统一简化为退出后重新登录的操作指引，不修改词表或放宽门禁；最终无新增违规，仅原有 18 处 proposed 提示。diff 空白检查通过。过程日志在 `.codex-audit/gateway-rotation-fix-*.log`，不提交。

### 限制与下一步

- 未启动完整桌面、真实模型或网关，未使用用户凭据、旧版目录或生产数据；未部署、打包、签名或发布。macOS/Windows/Linux 真机行为仍未验证。
- 按整合方本轮范围，仅补必要的两条五语错误提示及组件行为验证，没有重跑此前 UI 矩阵或新增预览场景；不能将前轮截图视为本轮新文案的视觉验收。
- 屏障记录仅在当前主进程内存中。服务端仍无操作回执端点，未实现跨进程的未知写入持久化恢复；不把重启或等待固定时长作为已验证恢复方案。明确支持的恢复是新的服务端 sid。
- 交付一个追加 DCO 修复提交供整合会话 cherry-pick；不 amend 原提交、不重复应用旧入口补丁。下一步由 A 复核同一竞态、整合会话统一全量 typecheck/版本/台账与精确提交 push；本分支局部通过不代替整合验收。
