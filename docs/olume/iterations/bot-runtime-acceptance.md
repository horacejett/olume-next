# 本地伙伴运行链验收（V01）

工作线 C，2026-10-28（Asia/Shanghai）。新仓隔离 worktree `cloud-capabilities`，分支 `codex/bot-runtime-acceptance`，开工基线 `1a61bfdd021b2be9330d268a9e886d3ae8913e00`。本轮完成源码链路核对、一个生命周期账号边界修复和定向合成验证；V01 的完整 Agent / Electron / IM 验收仍为部分完成。

不启动 Electron、不调用真实模型/IM、不读取真实用户数据，不安装依赖。根版本、状态正本、CHANGELOG 与集中桌面 typecheck 由总控负责，本专项不 push。总控后续已推送 `13ce1825b7e4360ee37873fb2420ba4a465c21c6` 的上一轮整合检查；本轮未重复修改该提交涉及的绑定测试、根类型脚本或共享入口。

## 锁定来源与实施前证据

上游为 `makecindy/cindy` 的 `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。沿用 `docs/upstream-parity/BASELINE.md` 来源记录，不升级上游或重建运行时。实施前执行 `git diff <上游 commit> -- <目标路径>`，`botLifecycleService.ts`、`botRuntimeRestore.ts`、`botRuntimeRestart.ts` 和原生命周期测试均与锁定源码一致。因此本地基线的原生命周期测试直接验证了同版本上游实现；23 项通过（4.15 秒）。没有运行上游完整应用。

已读取 AGENTS、PROJECT-STATE、伙伴运行规则及相关 Electron、存储、数据库、IM、Agent 边界。保持原架构：Bot Profile / 独立 Home → 稳定 canonical Session → 可重建原生执行上下文。保留既有 SQLite、owner 配置、Maker 和输入协调器，没有迁入旧 OLume 的另一套运行时。

## 行为与源码映射

以下上游路径均指固定 commit 下同路径文件；实现状态区分原样复用与本轮适配。自动测试调用真实业务模块，具体替身边界见下一节。

| 行为 | 用户入口 → 主进程 / 存储 / 执行 | 本轮证据与实施状态 |
| --- | --- | --- |
| 创建 / 选择伙伴 | `features/bots/BotRosterView.tsx`、`BotsHomeView.tsx` → preload `localDb.bots` → `localDb/ipc/bots.ts` 的 create / create-canonical-session → 命名 worker transaction | direct-port；源码确认创建入口校验来源、模型及 owner，不要求云登录；精选 IPC 测试覆盖创建配置落库。完整 UI 点击未测 |
| 稳定主任务与异常恢复 | `BotsHomeView.createCanonicalSession` → `botCanonicalSessionRegistry.ts` 的未归档 canonical link → `bots.ts` CAS 创建/恢复；独立 Profile Home | direct-port；重复打开、跨日空闲仍复用主任务；不存在时可恢复；暂时读取失败不创建替代任务；原 Profile 变化不换主任务 |
| 模型与本地/BYOK | `BotModelChainEditor` → bots update / `bot-model-chain-settings-store.ts` → `botModelRouteReconciler.ts` → 既有任务路由 / `openSession` | direct-port；实际保存 provider/model/effort/Fast；无模型保留资料但拒绝空模型主任务；新增测试证明显式 BYOK 链不会为解析配置读取不可用云目录或换成托管占位。未证明外部模型可调用 |
| 工具、权限与拒绝 | `botProfileRuntime.ts` 装配 Skill/MCP/toolsets；`register.ts` 发送前刷新 Profile 与路由；现有 Session 权限档与 `botSessionInputGuard.ts` | direct-port；精选测试验证继承工具/MCP、ask/auto/trusted 对应权限、权限变更中不按旧宽权限派发、等待批准后续跑。模型和工具执行器为 fake |
| 显式停止 / 取消 | 普通任务输入框同源路径 → `register.ts:stopSessionTurnExplicitly` / `explicitStopImpl` → 输入协调器、Goal 暂停、恢复取消、队列快照 | direct-port；源码确认没有独立 Bot 停止实现。输入守卫和重启取消/锁测试通过；运行中实际原生工具中止尚未实测 |
| 重启伙伴 | `BotLifecycleSettings.tsx` → `botStore.runBotLifecycleAction` → preload `maker:bot-lifecycle:action` → `botLifecycleService` → `register.ts:restartBotCanonicalRuntime` → `botRuntimeRestart.ts` | direct-port（重启语义），adapted-port（跨账号请求合并）；保留主任务、记录、Home、独立委派。30 秒超时不释放未完成关闭的保护，旧关闭迟到不能重放；队列保留并暂停 |
| 应用恢复 / 旧暂停状态恢复 | bootstrap 的 DB ready 与 Maker 初始化 → `botRuntimeRestoreCoordinator`；设置里的恢复 → 同一生命周期 IPC → `bots.resumeLifecycle` / routine resume | direct-port（恢复协调器），adapted-port（本轮 owner 守卫）；按 DB generation 幂等恢复，失败阶段可重试；新增真实 IPC + 内存 DB 测试验证本地恢复入口及来源检查调用 |
| 删除前的停用流程 | 生命周期 delete → prepareForDeletion → pause → 关闭关联任务 / 原 worker 删除事务 | adapted-port：传递同一 owner 检查；原有删除、失败重试、保留任务历史测试继续通过。未改删除产品语义或新建暂停按钮 |

源码确认 UI 现行合同不提供新的“暂停伙伴”按钮，只保留历史 paused 状态的恢复入口；pause 仍是兼容 IPC / 删除前的内部流程。不能把直接测试 pause 称为 UI 新入口。重启无需旧模型完成压缩，不自动重放原请求。

`localDb/ipc/registerAll.ts` 注册 Bot 数据 IPC；`maker-ipc/register.ts` 注册生命周期处理器；preload 映射既有固定频道，`BotLifecycleSettings` 的恢复 / 重启按钮经 renderer store 调用。不存在本轮新增的“代码存在但未接入口”模块，也不需要共享 bootstrap/preload 补丁。

## 已确认并修复的缺陷

**触发**：账号 A 的停用或恢复已经开始，在读取 canonical link 时切换到账号 B。两个账号可能都有 `cindy-default`，其他导入资料也可能同 ID。原代码在 await 后重新读取全局 `getDbClient()`，未重新核对发起 owner，因而可能更新 B 的同 ID Profile、关闭其任务或唤起其例行任务。同时，生命周期 Promise 仅按 botId 合并，B 的同 ID、同动作会得到 A 的 Promise，连当前账号的恢复也不能独立完成。

**Red**：在原实现上新增三个行为回归，使用两个 `:memory:` SQLite 数据库及真实 worker transaction。pause / resume 的读取竞态各一项失败（错误地返回成功）；跨账号同动作一项失败（B 收到 A 的 `Account changed`）。原 23 项仍通过，排除更换测试 owner 替身导致原路径整体失效。

**最小修复**：

- 生命周期 single-flight 使用 `[activeOwnerScopeKey(), botId]`；同账号相同操作仍复用 Promise，不同账号不会复用结果。原 Profile 锁继续串行化关联业务，没有新增运行时或锁系统。
- pause / resume 在异步 Profile、canonical、事务和后续副作用边界复核同一个发起 owner；读取关联任务后、关闭前也复核。删除前复用 pause 的链传递已有删除 owner 校验。
- 不撤销已提交的旧账号事务，不把取消或切账号当成回滚。切换发生在事务返回前时，旧账号已提交状态保留，但拒绝继续操作新账号或向其广播；回到原账号后按持久状态恢复。

**Green**：最初三个失败用例通过；再补两个事务提交后切账号的用例，验证新账号不发生关闭、例行任务或通知，以及一个真实生命周期 IPC 注册/调用用例。本轮生命周期共 29 项，包含原 23 项与新增 6 项。再新增一项 BYOK 配置解析测试。本批新增独立场景共 7 项，不把已有测试重跑累计为新增进展。

code-simplifier 复核已完成：沿用同一协调器、owner scope 与 Profile 锁；只为异步边界传递一项检查，不新建 owner 表、自动重试、运行时或通用状态机。正常同账号的合并、不同动作排队、停止与删除行为保持。

## 验证命令与结果

缓存 Node 22.22.3 / pnpm 10.33.2；最多 2 workers，无新依赖。

```bash
# 修改前：锁定上游同源码，23 项通过
pnpm --dir apps/desktop exec vitest run \
  src/main/maker-ipc/__tests__/botLifecycleService.test.ts --maxWorkers=2

# 修复后：61 项通过（3.47 秒）
pnpm --dir apps/desktop exec vitest run \
  src/main/maker-ipc/__tests__/botLifecycleService.test.ts \
  src/main/maker-ipc/__tests__/botRuntimeRestart.test.ts \
  src/main/maker-ipc/__tests__/botRuntimeRestore.test.ts \
  src/main/maker-ipc/__tests__/botSessionInputGuard.test.ts \
  src/main/maker-host/__tests__/botModelChainSettingsStore.test.ts --maxWorkers=2

# 从已有 595 项中只选当前入口/合同的 14 项；581 项跳过，7.89 秒
pnpm --dir apps/desktop exec vitest run \
  src/main/localDb/ipc/__tests__/botCanonicalSession.test.ts \
  --testNamePattern='freezes provider|keeps an unconfigured profile|physically missing canonical|transient canonical|same healthy main|applies saved|inherits MCP and tools|advances only the canonical link|does not create a replacement after|waits for approval|rechecks permission after|does not start a child with stale permissions' \
  --maxWorkers=2

pnpm --dir apps/desktop exec eslint \
  src/main/maker-ipc/botLifecycleService.ts \
  src/main/maker-ipc/__tests__/botLifecycleService.test.ts \
  src/main/maker-host/__tests__/botModelChainSettingsStore.test.ts
```

ESLint 与 `git diff --check` 通过；最后只整理新增测试的排版，没有变更测试行为。完整桌面类型检查由总控在合入后集中执行；不能用本节单测/ESLint 或上一轮 0.0.16 的类型通过替代本轮类型验收。没有本轮构建、安装或 UI 视觉验收。

测试层次：

- 生命周期测试使用生产协调器、canonical 查询和 worker 命名事务，SQLite 为内存；closeSession、routine hook、广播、owner 切换和 Electron IPC 容器是替身。IPC 用例执行真实 `registerBotLifecycleHandlers` 注册的回调，来源验证函数被替换为可控门禁，验证接线和拒绝传播，不验证真实窗口 URL。
- 精选 canonical 测试使用生产 IPC / 数据及能力协调模块，目录与 workspace 在测试临时根；模型准入校验和 Maker 会话为 fake。通过不等于原生 Claude/Codex/Pi 已启动，也不等于真实工具权限卡完成。
- 模型链测试复用实际配置解析与独立临时文件；BYOK 新用例不读取真实密钥、不发送网络请求。目录解析成功不证明模型端点健康。
- 重启 / restore 测试使用真实保护锁/协调器、fake 原生 close 和虚拟时间；不代表 OS 进程终止或应用崩溃恢复已实测。
- 临时日志 `.codex-audit/bot-runtime-{lifecycle-baseline,owner-red,owner-green,focused,ipc-selection,lint}.log` 不提交；关键命令、失败原因和结果已写入本文件。

## 早晨可集中验收步骤（本轮未执行）

以下在整合提交与桌面 typecheck 完成，并取得对应真实应用/测试模型授权后执行；使用独立的新版本沙箱、合成资料与获准测试来源，不复用旧版或生产账号数据。

1. **隔离启动与无云路径**：按现行桌面启动包装器进入专用 `--isolated=bot-runtime-acceptance` 沙箱，确认 ready verdict；跳过登录进入本地模式。空云端点时能进入伙伴列表、设置、创建表单；未配置模型时显示连接/选模引导，不造空模型任务。
2. **创建与配置**：接入获准测试 BYOK，创建一位合成伙伴；验证显示选择的来源、Harness、模型、思考与 Fast。关闭重开或切换伙伴后，仍是同一名字、主任务与历史；模型切换不创建新的用户任务。
3. **文本与工具权限**：先做不带工具的合成问答，再在沙箱 workspace 发起一个可逆文件操作。在 Ask 下拒绝一次、允许一次；核对拒绝没有执行、允许只执行一次。Auto / 完全访问仅按获准范围验，不借测试提高现有资料权限。
4. **停止**：在可控的长响应或假工具等待期间点停止，检查流式状态、待确认卡、队列和自动续跑结束；之后的新消息可正常执行，旧输入不被重复发送。
5. **重启伙伴**：运行时点设置里的重启；同一主任务/历史/Home 保留，未发队列暂停，下一次明确发送/继续才恢复。人工制造可控 close 延迟时，超时后仍不能并发启动旧任务；其他伙伴可用。
6. **退出再启动**：在测试环境留下未发排队输入和待处理事项，正常退出再开；核对读到持久状态、队列不自动重放、完成回执不重复。强杀及各 Harness 原生恢复另记结果，不能以正常退出代替崩溃验收。
7. **账号边界**：两个合成 owner 均有默认伙伴，用受控延迟重演恢复/重启期间切换；B 不接受 A 的结果、状态或通知，B 的新恢复可独立执行。回到 A 后状态与已提交记录一致。
8. **旧暂停状态恢复**：使用专门的合成 paused fixture，走现有恢复按钮；状态变 active、原主任务与记忆仍在。不要为了验收新增“暂停伙伴”产品入口。删除仅在可丢弃 fixture 验，并核对保留历史选项。

## 保留差异、未覆盖项与下一动作

- 本轮没有发现上述本地创建/配置/生命周期入口直接依赖云登录或云端点的门禁；显式 BYOK 配置解析已有新证据。**不扩大为整个应用无外部依赖**：实际模型准入、引擎安装、标题/欢迎/自动复核的辅助模型、云伙伴和市场仍有独立合同及运行条件。
- IM 的真实传输、绑定用户识别、群专线、权限回复、文件回传、断线与重启队列不在本轮运行证据内；仅核对其复用主任务/渠道专线和停止入口，未修改或真实连接 IM。`im-turn-flow.md` 仍登记个人 IM / 官方 hook 的排队恢复差异，未擅自统一。
- 未完整执行 Bot 学习/记忆、例行任务到期、跨设备、Mobile、复杂 fallback / 原生进程续跑、插件/MCP 安装、群聊与导入。现有行为保持，不能按同名功能直接签收。
- 新改动无新增平台分支、Shell、路径格式、图标或打包资源；复用现有 JavaScript owner 校验和锁。macOS、Windows、Linux 真机及原生进程行为均未实测；静态无平台新增不等于跨平台验收。
- TapDB 常量 `packages/maker-shared/src/branding.ts` 仍固定 `false`，本轮没有统计入口、端点或同意开关改动。旧版目录、生产 DNS、账号、密钥、额度、模型及 IM 均未操作。
- 生命周期修复以 `adapted-port` 交付；跨账号旧请求不再串用是明确缺陷修复，无产品方向分歧、无新审批流。若回退提交，会恢复已复现的账号竞态，不推荐以回退作为恢复手段。
- 下一动作：总控合入本批 DCO 提交，完成集中 desktop typecheck 并更新根版本/状态/CHANGELOG；按上面步骤统一安排已获准的真实验收。未验项继续保留，不把 75 项定向合成通过称作 V01 完成。

## 追加复核：例行任务恢复通知的账号边界（2026-10-28）

接续本地提交 `a6d6a5bb567bfe62c83d9df15029e2916d61738e`，只复核真实 routine 回调中的异步通知边界。固定来源仍为 Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`、Apache-2.0；实施前 `git diff <上游 commit> -- <路径>` 确认以下三个实现文件与锁定上游一致：`routines/service.ts`、`bot-autonomy/service.ts`、`packages/maker-scheduler/src/routine-engine.ts`。

### 源码映射与现有清理保证

| 行为 | 实际源码路径 | 结论 / 实施状态 |
| --- | --- | --- |
| 恢复的真实宿主回调 | `maker-ipc/register.ts` 的 `registerBotLifecycleHandlers.onResumed` → `updateBotRoutineLifecycle(botId, 'resume')` | direct-port；实际调用例行任务服务，上一批 `onResumed` spy 不能证明其内部安全 |
| 恢复持久化与通知 | `routines/service.ts:updateBotRoutineLifecycle` → `RoutineEngine.setBotPaused(false)` → `notifyEngineLifecycle` | adapted-port；在 await 返回后、发送 `botResumed` 前复用 `assertScope(scope)`，只增加这一处检查 |
| 切账号清理 | `bootstrap-electron.ts` 的账号 teardown → `scheduler-host/index.ts:resetScheduler` → `routines/service.ts:stopRoutines` → `RoutineEngine.stop` | direct-port；stop 等待执行任务和内部写入队列 `tail`，停止通知清空匹配旧引擎的运行体；没有注销全局生命周期监听器 |
| 通知的实际消费者 | `bot-autonomy/service.ts:initBotAutonomy` 的 `botResumed` → 当前 `getActiveBotAutonomy()?.runtime.ensureBot(botId)` | direct-port；处理时读取当前运行体，没有携带发起 owner。新引擎 started 后会绑定新 owner 的运行体 |
| 实际内置规则操作 | `bot-autonomy/runtime.ts:ensureBot` → `ensureOne` → `engine.ensureBuiltin` | direct-port；旧运行体的 `stopped/isCurrent` 可拦住旧账号操作，但若通知已送到新账号运行体，其自身 owner 检查无法辨认通知来自旧账号 |
| 可选通用回调 | `maker-ipc/botLifecycleService.ts:notifyLifecycleChanged` 的 `deps.onLifecycleChanged` | 当前生产注册没有提供该回调；全仓 `apps/packages` 搜索没有实际赋值。不为未接线的可选回调增加机制，原广播和既有 owner 校验保持 |

持久化回调本身在写入前后检查 owner，因此写入期间切账号通常直接拒绝；不能把这一保护误述为不存在。新增用例专门控制**写入已完成、调用方尚未收到 `setBotPaused` 返回**的边界。旧引擎内部队列已收口时，`stopRoutines` 可以停止旧运行体，并让另一个 owner 建立新引擎；全局监听器随后会把迟到的旧恢复通知交给当前运行体。最终函数末尾的检查虽然拒绝旧请求，却晚于这次通知。

### 合成 Red → Green 与限制

新增 `apps/desktop/src/main/bot-autonomy/__tests__/routineLifecycle.test.ts`，调用真实 `updateBotRoutineLifecycle`、`stopRoutines/getRoutineEngine` 及 `initBotAutonomy` 注册的监听器。RoutineEngine 使用真实代码与内存存储替身；只在旧引擎 `setBotPaused` 已完成后人为延迟返回。两个合成 owner 使用同一 `shared-bot`，覆盖切换尚未结束、新账号引擎已经启动两种时点；正例确认正常恢复可达，换号后 B 自己的恢复仍通知一次。

- **Red**：修复前 1 项通过、2 项失败（0.81 秒）。旧请求都已被末尾检查拒绝，但实际通知链仍调用了旧或新运行体的 `ensureBot`；新账号用例确认旧运行体已经 stop 且被清空后再创建 B。
- **Green**：补充通知前的一行 `assertScope(scope)` 后，3 项新增用例和 84 项相关原有测试全部通过（87 项，3.97 秒）。不回滚已完成的 A 写入，不取消 B 的新恢复，不增加锁、重试、监听器架构或产品入口。
- **证据边界**：自主跟进运行体、hub holder、Electron、数据库和宿主外部能力为替身；测试证明真实服务/监听器链没有把迟到事件交给错误的运行体，不证明自然 OS 时序下已经发生串号，也不证明真实模型曾被唤醒。没有执行定时业务、模型、IM、网络或用户数据操作。
- **code-simplifier**：复核后保留一行现有作用域检查与定向测试；没有抽取新框架或顺带改动共享入口。

```bash
# 修改前仅新增回归：2 failed / 1 passed
pnpm --dir apps/desktop exec vitest run \
  src/main/bot-autonomy/__tests__/routineLifecycle.test.ts --maxWorkers=2

# 修改后：87 passed
pnpm --dir apps/desktop exec vitest run \
  src/main/bot-autonomy/__tests__/routineLifecycle.test.ts \
  src/main/routines/__tests__/service.test.ts \
  src/main/maker-ipc/__tests__/botLifecycleService.test.ts \
  src/main/bot-autonomy/__tests__/runtime.test.ts --maxWorkers=2

pnpm --dir apps/desktop exec eslint \
  src/main/routines/service.ts \
  src/main/bot-autonomy/__tests__/routineLifecycle.test.ts
git diff --check
```

临时日志为 `.codex-audit/bot-runtime-routine-owner-{red,green,lint}.log`，关键结果已保存在本节。新增测试的未使用参数已改为 mock 函数类型声明，不改变行为；ESLint 与 diff 检查通过。桌面 typecheck 仍由总控整合执行，本次没有单独运行整包类型检查；未新增平台或打包分支，三平台实机、UI、安装及 V01 完整端到端仍未验收。下一动作是总控合入本次窄补丁并完成集中类型检查，不修改共享入口或将本节结果扩大为实际调度验收。
