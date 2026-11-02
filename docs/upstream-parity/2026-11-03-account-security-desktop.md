# 桌面账户安全入口（2026-11-03）

本批交付可从设置页个人资料卡进入的改密和本人全部设备退出候选，包含 Main / preload / Renderer 接线、五语和 Chromium 证据。**桌面代码与隔离浏览器验收完成不等于原生应用验收完成**；不启动 Electron、不操作真实账户。根版本、状态正本、AGENTS / README / CHANGELOG 和共享接线由总控串行整合，不在此工作树抢占修改。

## 固定来源与合同

- 上游 [makecindy/cindy](https://github.com/makecindy/cindy)，GitHub repository id `1309102418`，Apache-2.0，未归档；保留原 LICENSE / NOTICE / 源码版权。
- 2026-11-03 本批实施前经官方 API 核验：最新正式 release `v0.1.121`，发布于 `2026-10-30T06:31:54Z`；真实 tag commit **`727afb1ad6902176e2ec55254154b900c489a998`**。另记 main `e1bed8973a72a7555405fccc297ecf832851a05e`，未引入未发布 main。
- 客户端稳定基点：`0.0.40` / **`6fb409986fba90c8b87298a7f988c268e1b58dfa`**，独立分支 `codex/account-security-client`。
- 自有服务合同：云 `0.1.22` / **`81a8d61c3828c6317f3de5de09dc679954da73b5`**；总控随后交付 `0.1.23` / **`67b6ea09e293a5726f540dd55c768d4979cd10b0`**，保留两个安全接口。部署及 macOS / Ubuntu 服务证据属于云报告，本客户端批次没有访问生产安全接口。
- 上游完整登录/退出消费链已按云端专项记录审阅；再次核对 v121 的 `UserProfileCard`、`SettingsView`、`AuthContext`、`useLogout`、`authService`、preload、`authManager.logout`、vault/tombstone 与 owner teardown。公开 v121 没有独立密码管理 UI 或本次自有安全端点合同，故明确标为自有扩展，不伪称直接移植。

## 行为与源码映射

以下路径以 `apps/desktop/src/` 为前缀，除非另行注明。

| 行为 | 上游 / 现有完整链路 | OLUME 实现和证据 | 状态 |
| --- | --- | --- | --- |
| 设置页真实可达 | `renderer/router.tsx` → `settings/SettingsView.tsx` → `settings/UserProfileCard.tsx` | 原个人资料卡新增账户安全入口，仅个人云账户显示；实际 Card 组件测试与截图 | adapted-port：保留原设置、资料和退出入口 |
| 原表单和交互规范 | v121 `ui/confirm-dialog.tsx`、`form-field.tsx`、`input.tsx`、`segmented-control.tsx` | `settings/AccountSecurityDialog.tsx` 直接组合原控件；校验聚焦、忙时阻止关闭、运行任务二次确认、取消清空密码 | adapted-port：控件原实现不改 |
| 改密 / 本人全部退出 | v121 无公开同功能合同；自有 `account-service/src/account-security.ts` | 新 `main/account-security/{index,service,ipc}.ts`，固定 POST `/api/olume/account/password`、`/api/olume/account/sessions/revoke` | intentional-divergence：原生独立账户合同 |
| 可信调用与身份 | `security/trustedAppRenderer.ts`、`authManager`、`appSessionState`、`clientEndpointsService` | 四个固定 IPC 先验顶层注册窗口；Main 按当前 realm 取 auth 地址和 token，拒绝本地、组织、未登录、只读共享实例及 owner 切换中状态 | adapted-port：复用原身份/窗口边界 |
| Preload 与错误 | 原固定 namespace、`shared/ipc-errors.ts` / Renderer parser | 新 `shared/accountSecurity.ts`、`preload/accountSecurity.ts`；严格输入、一次性窗口 viewId、标准错误码和五语；不回传 token / 服务 URL / 原始响应 | adapted-port：复用原标准 IPC 错误路径 |
| 本机持久化清理与重登 | `authManager.logout()` → vault / 独立 tombstone → `withAccountFreeOwnerCommit`；有其他账户时原 `switchSavedAccount` 路径 | 服务确认后只调用原 logout，不另写凭据、不重复执行 Renderer logout；其他已保存账户可继续使用 | adapted-port：完整保留已有 owner / epoch / 持久化边界 |
| 错误、限流与未知结果 | 自有 HTTP 合同 + 原错误展示模式 | 错误密码保留会话；429 依据 Retry-After，重开窗口不能绕过；20 秒中止、断线、5xx、无效成功响应均标为结果不明，不自动重发 | intentional-divergence：未知结果只能本机退出后重登核对 |
| 取消、换号与本机退出失败 | 原 owner generation 和 logout epoch 防迟到写入 | 提交前取消零请求；提交中换号中止旧请求，迟到成功不退出新 owner；服务确认后本机失败只重试清理；401 后清理失败也不退回改密、不声称服务已完成 | adapted-port：原边界下新增固定操作 |
| 平台与打包 | 原 Vite main/preload/renderer 和 Electron net/safeStorage | 无新依赖、Shell、原生二进制、图标或资源路径；macOS Chromium 及源码构建；Windows/Linux 分支静态核对 | adapted-port；原生安装/跨平台运行未验 |
| 原生桌面和移动 UI | 原应用、手机认证/存储链 | 本批不启动真实应用，不改手机身份，不以 Chromium 宿主替身冒充原生联调 | not-started（本批授权范围外） |

`authAccountLogoutPolicy.test.ts`、`appSessionBoundary.test.ts`、`useLogout.ts`、ConfirmDialog 与 Input 已与固定上游 blob 比较，字节一致；执行原行为测试，不另写源码文本断言。`authManager.ts` 是此前 OLUME 已适配版本，本批只调用，不覆盖它。

## 验证与证据

所有用户名、密码、token、URL 和窗口数据均为合成值。日志及截图位于 `.codex-audit/account-security-client/`，不提交大图或用户数据。

```sh
pnpm --dir apps/desktop exec vitest run \
  src/main/account-security/__tests__/service.test.ts \
  src/main/account-security/__tests__/runtime.test.ts \
  src/main/__tests__/authAccountLogoutPolicy.test.ts \
  src/main/__tests__/appSessionBoundary.test.ts \
  src/main/security/__tests__/trustedAppRenderer.test.ts \
  src/renderer/hooks/__tests__/useLogout.test.ts \
  src/renderer/components/settings/__tests__/AccountSecurityDialog.test.tsx \
  src/renderer/__tests__/ipcErrorAuthAccountCodes.test.ts --maxWorkers=1
pnpm --filter desktop typecheck
pnpm build:bundles
pnpm ui:check --page account-security --case all --theme all --locale all \
  --viewport 720x600,1280x800 --engine chromium --timeout 6000 \
  --output .codex-audit/account-security-client/ui-final160-layout
node scripts/check-i18n.mjs
node scripts/check-i18n-glossary.mjs
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs
git diff --check
```

- 最终行为测试 **8 文件 / 68 项通过**：新 service 17、真实 Main 适配器 8、真实 UI 15，原退出/owner/可信窗口/错误解析 28；不重复计算早期红绿或局部运行。每个新增测试文件均远低于 5 秒。
- 核心红测试最初因未实现模块失败；UI 红测试捕获 Input 的 `onChange(string)` / `inputRef` 接口错误。Chromium 检查捕获宿主 proxy 造成 effect 反复初始化，改用稳定 bridge 后通过。保留过程日志，不隐去失败。
- desktop 类型检查与 29 个源码 bundle 通过，保留既有 JSON import / eval / chunk 提示。之后仅将错误/限流提示移到表单前方，防止 600px 高窗口把反馈挤出可见区；沿同一 Forge generator 单独复建最终 Renderer。最终 160 个 Chromium 组合含运行任务确认/取消；实际运行组件是 UserProfileCard / AccountSecurityDialog / 原 UI primitives，认证、IPC 宿主、任务 store 和无关资料编辑组件使用明确替身。
- 五语 key 一致性通过；glossary 保留既有 18 条 proposed 提示；test-hygiene 使用已有远端整合基线，363 文件门禁通过。新命名空间与 9 个共享错误码五语齐全。
- 初始类型检查发现稳定基点新增 relay workspace 的本工作树链接未生成；只补当前 checkout 内的 `@cindy/device-link-relay`、其 `device-link` / `device-link-protocol` 链接。没有安装依赖、修改 lockfile、借用另一 checkout 的 node_modules。

## 保留边界、整合与回退

1. 成功退出沿原行为：可能自动进入另一个已保存账户；文案明确重新登录的是本次操作的账户。不会清理其他账户。
2. 请求已发出后网络中止不能证明服务未提交；只在进程内保留该 owner 代次的未知状态，不持久化密码或新日志。进程重启后由已有失效会话检测/重登处理；本批未增加跨重启安全操作 journal。
3. 请求期间切到新 owner 时优先保住新账户。旧账户若已被服务撤权，残留的旧保存令牌由原刷新/重登路径拒绝；不声称在切号后强行清理了旧 vault 条目。
4. 云端原地恢复守卫及空目录冷恢复边界继承云 22 专项；本 UI 不能推断快照后密码事件，也没有绕过恢复守卫。
5. 根分支此期间已前进到 41，仍以 40 的精确增量交付。共享 bootstrap / preload / vite-env / i18n / IPC 错误新增项需总控按净补丁合并，保留 D 的 `profileChooseAvatar` group 参数/sender 与群头像编辑链。候选不修改群头像文件、根版本或状态正本。
6. 可只回退本客户端新增入口和接线，原登录/退出仍可用；回退代码不恢复旧密码或服务已撤销的会话。未经原生应用、真实密码、Windows/Linux 安装验证，不报告端到端正式验收完成。

code-simplifier 已对本次修改做有界复核：固定路径只集中在 service，真实身份只取自 Main；两个动作共享一次性视图和原 logout；Renderer 的小 ref hook 仅负责秘密 DOM 清空，未新增全局状态框架、存储层或通用事务系统。

共享净补丁和逐文件基点/候选 SHA-256 保存在 `.codex-audit/account-security-client/integration/{shared-wiring.patch,manifest.json}`；patch SHA-256 为 `7e69e524c0c616a522593ee78643f2d17bb96bffec4ad2a1cbc28246a8a54d35`。已在根工作树执行只读 `git apply --check` 通过，未向根写入。完整提交包含可独立测试的接线；若按文件整合，不能只摘 UI 而漏掉 10 个共享文件的新增项。
