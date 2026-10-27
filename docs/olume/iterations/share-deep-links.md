# R-DL：桌面分享深链接收边界

核验：2026-10-28（Asia/Shanghai）。分支 `codex/release-readiness`，输入基线 `20e548fb19f6a65542e60766618ca428f7da63e7`。承接 [发行准备报告](release-readiness.md) 的 R-DL：**桌面接收和供应商分享二次消费已实现；网页落地页闭环仍部分完成**。公共版本、PROJECT-STATE、CHANGELOG 和集成后的 desktop typecheck 由统筹处理，本专项不修改这些文件，也不阻塞统筹先交付 0.0.16。

## 来源与验证基线

- 上游：[makecindy/cindy v0.1.115](https://github.com/makecindy/cindy/tree/6e12261af3121a1fc8f56a23481f3b99bb32787c)，commit `6e12261af3121a1fc8f56a23481f3b99bb32787c`；Apache-2.0，保留 LICENSE、NOTICE 与第三方声明。
- 本批复核源码日期为 2026-10-28。两个共享 invitation parser 与 `providerShareGuest.ts` 在输入基线中均与上述上游 commit 相同；已经独立品牌化的通用深链入口却只认 `olume-next`，形成前置 parser 与实际桌面协议不一致的缺口。
- 原始共享任务邀请、供应商分享测试从固定 commit 导出后运行，**32/32 通过**；未启动上游应用。复现所用 `device-link-protocol` 与上游固定 commit 无差异。复制源码最初缺少 workspace 包链接导致供应商测试加载失败，补齐本地链接后通过，未安装依赖或改写上游源码。
- 规则依据：`docs/product-rules/shared-task-mode.md`、`provider-sharing.md`、`docs/provider-sharing-contract.md`，以及 Electron 安全、协议兼容、凭据与工程测试规则。没有新增网络协议或改变服务端合同。

## 行为与源码映射

以下 `D` 为 `apps/desktop/src`，`P` 为 `packages/device-link/src`。除注明差异外，上游与 OLUME 均为同路径；上游路径全部指向上述固定 commit。状态描述复用方式，不能替代运行验收。

| 行为 | 上游源码 → OLUME 实现与测试 | 实施状态 / 结果 |
| --- | --- | --- |
| 严格解析共享任务、供应商分享自定义协议 | `P/{sharedTaskInvitation,providerShareInvitation}.ts` → 同路径；`P/__tests__/{sharedTaskInvitation,providerShare}.test.ts` | `adapted-port`：仅增加可选 `readonly string[]` scheme 参数；省略时保留 Cindy 三种协议。token 长度、单值字段、路径、凭据、片段、URL 长度校验不放宽；空清单拒绝所有协议 |
| 桌面接收协议隔离 | `D/main/deepLink.ts` → 同路径，消费 `D/shared/deepLinkSchemes.ts` / `packages/maker-shared/src/brandIdentity.ts`；`D/main/__tests__/deepLink.test.ts` | `adapted-port`：分享 parser 显式传 `DEEP_LINK_SCHEMES`，修复在通用前缀校验前认领旧协议的问题；`olume-next` 接受，`cindy/cindycn/cindydev/xdt-maker/olume` 拒绝 |
| 冷启动、二次启动、macOS URL 事件、主窗口领取与日志脱敏 | `D/main/{bootstrap-electron,deepLink}.ts` → 同路径；`deepLink.test.ts`、`deepLinkWindowsRegistration.test.ts`、`providerImportWiring.test.ts` | `adapted-port`：保留上游队列、主 frame 权限、import opaque ID 与 argv 脱敏；完整深链测试更新为独立协议，新增两种分享在三类事件中保留到登录后的用例。实际 OS 唤起未测 |
| preload 与登录后界面交接 | `D/preload/preload.ts` → `D/renderer/components/layout/MainLayout.tsx` → 同路径 | `direct-port`：桥接校验 payload；登录后领取 Main 暂存邀请。共享任务构造 HTTP fragment 作为内部邀请数据；供应商分享原始链接转交 `requestProviderShareJoin`。现有 6 项 wiring source guard 通过，不等同真实 Electron IPC 验收 |
| 共享任务实际加入 | `D/renderer/features/device-link/{JoinSharedTaskDialog,SharedTaskDialog}.tsx` → `D/main/device-link/{sharedTaskIpc,sharedTaskCommands,sharedTaskApi}.ts` → `P/sharedTaskApi.ts`；同路径原有 UI/command/API 测试 | `direct-port`：显式邀请在登录后加入；本地 parser 比较当前配置端点，发送仅用配置端点与账号昵称。旧裸邀请码、HTTP fragment 粘贴保留；账号/区域变化及错误处理保持 |
| 供应商分享预览、显式申请与二次验证 | `D/renderer/features/provider-share/joinIntent.ts`、`ProviderShareApplyDialog.tsx` → `D/main/device-link/providerShareRuntime.ts` → `providerShareGuest.ts`；`ProviderShareApplyDialog.test.tsx`、`providerShareCrossRegion.test.ts`、runtime/IPC 测试 | `adapted-port`：guest 的 `resolveProviderShareLink` 同样传入桌面 scheme 清单，防止入口已接受而预览/申请失败，也防止粘贴旧自定义协议绕过入口。本区预览不发送申请或取名片；显式申请才取名片、提交并登记等待 |
| 区域选择、授权、恢复、取消与重试 | `D/main/device-link/{providerShareGuest,providerShareCrossRegion,providerShareRuntime}.ts` → 同路径；cross-region/runtime/UI 原有回归 | `direct-port`：链接 server 只与本区及配置的 peer 比较；未知地址拒绝。跨区预览沿用上游名片流程，peer 请求不带本区 Access Token。内存凭据、账号隔离的非敏感区域标记、重新连接、撤回与错误重试不改 |
| 独立协议策略与共享包默认合同 | 品牌 scheme → 两处桌面调用边界；共享库默认值保持 | `intentional-divergence`：桌面不恢复旧产品别名；共享包不能全局改成 OLUME 默认，否则会扩大到 Mobile/其他调用方。没有新增状态存储或迁移 |
| 网页 app hint 与自有落地页 | `P/{sharedTaskInvitation,providerShareInvitation}.ts` 的 HTTP builder，`D/main/device-link/{sharedTaskApi,providerShareApi}.ts`，`docs/provider-sharing-contract.md` §3.5 | `blocked`（R-DL-WEB）：尚无可核验的 OLUME 落地页服务。现有 `cindy/cindycn/cindydev` app hint 不代表网页会唤起 OLUME；未新增 hint、域名或切换生产 |

生产调用检索确认：桌面直接调用这两个 scheme parser 的位置只有 `deepLink.ts` 与 `providerShareGuest.ts`，本批均已覆盖。共享任务在 renderer 转成 HTTP 邀请后走当前端点比较，供应商分享保留原链接并在 guest 重新解析；不能只修主入口。

待接收邀请仍只存在 Main 内存，不承诺进程退出后恢复未消费链接。已有分享成员/申请的持久化与后台恢复沿用上游实现；本批不添加数据库 schema、文件格式或新的后台任务。

## R-DL-WEB 保留缺口与启用条件

`sharedTaskApi.invite()` 与 `providerShareLinkApp()` 仍按区域生成 Cindy app hint。上游网页合同写明桌面一律唤起 `cindy://`，app hint 只用于移动网页判定；单改 hint 无法修好桌面网页路径。网页服务源码不在本仓，本批未核验任何在线落地页部署。

当前随包 `deviceLinkApiBaseUrl` 留空，缺失服务继续由既有能力边界处理；本批没有打开服务。若后续显式配置端点，不能仅凭端点非空宣称分享闭环可用。R-DL-WEB 的收敛条件为：

1. 独立服务所有者提供真实 origin/prefix 和页面合同，桌面明确生成 `olume-next://shared-task/join` / `provider-share/join`；不复用或切换旧生产页面。
2. token 留在 fragment，服务地址来源与前缀一致，网页 CSP、错误、复制/手动粘贴路径可验证；不放宽客户端对任意请求目标的拒绝。
3. 在获准的桌面实机/测试服务上验证网页 → OS → 登录 → 预览/加入 → 错误/重试；新旧应用并行时旧协议仍归旧应用。

Mobile 原生 scheme、app hint 扩展、Universal Links、发布/更新器和插件基座均不在本轮范围。HTTP 邀请粘贴与旧自定义协议是不同入口：前者在配置端点约束下继续兼容，后者在 OLUME 桌面被拒绝。

## 测试证据

环境：macOS arm64、Node 22.22.3、pnpm 10.33.2；最大 2 个 Vitest worker，网络、窗口和账号均使用合成 fixture。日志及上游复现文件在忽略的 `.codex-audit/release-readiness/`，本节是可提交证据正本。

BDD：先更新独立协议断言并新增 guest/共享解析边界用例，在生产修复前桌面 **13 失败 / 79 通过**，共享解析 **2 失败 / 10 通过**。实现后桌面两文件 **92/92**、共享两文件 **36/36**；最终扩大到实际消费链的桌面 **217/217**。后两组最终结果合计 **253 项通过**（桌面包含 6 项既有 source guard，不重复累加中间运行）。

```sh
pnpm --filter desktop exec vitest run src/main/__tests__/deepLink.test.ts src/main/__tests__/deepLinkWindowsRegistration.test.ts src/main/__tests__/providerImportWiring.test.ts src/main/device-link/__tests__/providerShareCrossRegion.test.ts src/main/device-link/__tests__/sharedTaskApi.test.ts src/main/device-link/__tests__/sharedTaskCommands.test.ts src/main/device-link/__tests__/providerShareRuntime.test.ts src/main/device-link/__tests__/providerShareInvokeIpc.test.ts src/renderer/features/provider-share/__tests__/ProviderShareApplyDialog.test.tsx src/renderer/features/device-link/__tests__/JoinSharedTaskDialog.test.tsx --maxWorkers=2 --reporter=dot
pnpm --filter @cindy/device-link exec vitest run src/__tests__/sharedTaskInvitation.test.ts src/__tests__/providerShare.test.ts --maxWorkers=1 --reporter=dot
pnpm --filter @cindy/device-link exec tsc --noEmit
pnpm --filter desktop exec eslint src/main/__tests__/deepLink.test.ts src/main/deepLink.ts src/main/device-link/providerShareGuest.ts src/main/device-link/__tests__/providerShareCrossRegion.test.ts
pnpm exec eslint --config apps/desktop/eslint.config.mjs packages/device-link/src/sharedTaskInvitation.ts packages/device-link/src/providerShareInvitation.ts packages/device-link/src/__tests__/sharedTaskInvitation.test.ts
git diff --check
```

共享包 tsc、桌面四文件 ESLint 与差异空白检查通过。共享三文件使用桌面 ESLint 规则时仍有 **2 条原有错误**：`sharedTaskInvitation.ts` 的 `no-useless-escape`（40 行）和 `no-control-regex`（81 行）；从固定上游导出的同文件复现同样两条错误（原 40/77 行）。本批未为消除告警修改无关正则，不能将该命令记为通过。桌面测试另输出既有 React `act`、SQLite 实验性及故障 fixture 重试日志，未导致测试失败。完整 desktop typecheck 待统筹合入集中执行。

上游原始测试可在已安装依赖的本仓复现，不触碰真实服务：

```sh
mkdir -p .codex-audit/release-readiness/upstream-invitations
GIT_NO_LAZY_FETCH=1 git archive 6e12261af3121a1fc8f56a23481f3b99bb32787c packages/device-link | tar -x -C .codex-audit/release-readiness/upstream-invitations
mkdir -p .codex-audit/release-readiness/upstream-invitations/packages/device-link/node_modules/@cindy
# 首次运行时将该目录内的 device-link-protocol 链接到本仓 packages/device-link-protocol；该依赖已核对与固定上游相同。
ln -s "$PWD/packages/device-link-protocol" .codex-audit/release-readiness/upstream-invitations/packages/device-link/node_modules/@cindy/device-link-protocol
pnpm exec vitest run --root .codex-audit/release-readiness/upstream-invitations/packages/device-link src/__tests__/sharedTaskInvitation.test.ts src/__tests__/providerShare.test.ts --maxWorkers=1 --reporter=dot
```

结果 **32/32**。code-simplifier 复核：复用现有 parser、品牌常量和 guest fixture；只新增可选参数与桌面传参，删除无必要的单元素参数化用例，未抽象新服务、引入依赖或扩展存储。

## 验收限制与下一步

- macOS：上述 Node/Vitest/jsdom 合成测试已运行；没有启动 Electron、真实浏览器唤起、登录或当前版本截图，不能宣称 UI/系统验收完成。
- Windows：argv、路径、注册命令与已有 wiring 静态/合成用例通过；没有运行注册表写入、安装程序或实际 second-instance。Linux：共享协议分支已源码检查，未运行实际桌面环境/系统注册；不将 macOS 上的测试当作 Windows/Linux 实测。
- 没有打包、签名、发布、部署、读取真实用户数据或接触旧版生产。更新器、插件与 Mobile 未修改。
- 统筹合入后同步状态/版本/CHANGELOG 并完成 desktop typecheck；R-DL 接收缺口可按证据收敛，R-DL-WEB 保留 `blocked`，后续与设备互联服务一起验收。
- 回退可撤销本专项代码提交，不需数据回滚；不要通过添加旧协议别名回退。若回退，重新登记桌面两个分享 parser 的接收缺口，独立云端点保持原配置。
