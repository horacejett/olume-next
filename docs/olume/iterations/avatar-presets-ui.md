# 个人头像预设客户端接入

工作线 C，2026-10-28（Asia/Shanghai）；worktree `cloud-capabilities`，分支 `codex/avatar-presets-ui`，基线 `54a38ccb7`。本批已接入总控与账户专项 A 统一的个人预设合同，完成定向测试和组件预览；公共类型声明补丁与完整桌面 typecheck 待总控整合，不代表真实服务部署或应用验收完成。

范围为 30 款既有 Notionists 个人头像；保留未知/自定义旧头像。任意文件上传、对象存储、账单/支付及其他资料能力不随预设开放。A 负责账户服务；本专项不修改 A 工作树，公共 bootstrap/preload/SettingsView/vite-env 聚合文件由总控串行应用补丁，版本、根文档及最终桌面 typecheck 由总控负责。无真实账号、服务、模型或生产数据操作；未启动产品主程序或用户 profile。既有通用组件预览实际使用隔离 Electron fixture，不能称为完全未启动 Electron；独立 loopback 预览使用 Chromium。

## 来源与实施前源码映射

上游仍锁定 Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。原资料编辑、身份广播及账号缓存链来自该基线；本地显示名边界按 [cloud-readiness](cloud-readiness.md) 的既有适配继续。30 款头像的旧 OLume 来源、许可证及哈希见 `apps/desktop/resources/olume-avatars/README.md`，沿用已打包 PNG，不重新生成、下载或读取旧版用户数据。

| 行为 | 当前源码 | 现状 / 接入要求 |
| --- | --- | --- |
| 30 款稳定身份与本地素材 | `shared/presetAvatarIds.ts`、`renderer/lib/presetAvatars.ts`、`resources/olume-avatars/*.png` | 已有 `notionists-aria` 至 `notionists-vera` 的固定 ID 和 URL 映射；主进程/渲染共享顺序，可复用为白名单 |
| 个人选择入口 | `ProfileEditDialog.tsx` → `BotPortraitPicker.tsx` → `galleryPortrait` | 原选择器含品牌图标、30 款预设及上传；选中会 canvas 转 PNG、进入裁剪，保存仍依赖旧 OSS。不能仅打开 `canEditAvatar` 即称完成 |
| 编辑 IPC | `preload/preload.ts`、`renderer/vite-env.d.ts` 的 `profileGetState/profileUpdate` | 既有 `{name, avatar:{type:keep/set/reset}}` 透传；可加预设动作及独立能力，避免调用文件选择/裁剪/上传。公共声明仅提供整合补丁 |
| main 输入与字段能力 | `main/profileEdit.ts`、`main/appCapabilities.ts` | 改名已开放；头像整体关闭。需独立预设能力、白名单验证及原 owner 守卫；`set` 文件上传继续关闭 |
| 账户 HTTP 与落盘 | `main/authManager.ts:updateServerProfile` → `apiFetch` → `rememberUpdatedMembershipMetadata` | 复用 `PATCH /api/me/profile`、membership 校验、scope/epoch、先持久化后广播；不增加另一套本地资料存储 |
| 登录/重登与缓存 | `authManager.ts:mapMembershipToAuthUser/mergeMembershipWithExisting`；`packages/auth-client/src/types.ts/accountMetadata.ts` | `membership.avatarUrl`、`CurrentUser.avatar`、账号元数据均为可空字符串，已有透传能力。缺字段不能覆盖已有未知头像；服务端重登须返回保存后的资料 |
| 用户可见展示 | `UserProfileCard.tsx`、`UserInfoSection.tsx`、`AccountSwitcherDialog.tsx`、`ProfileEditDialog.tsx` | 目前直接用字符串作图片 URL；若采用稳定预设标记，需统一解析到本地 PNG，保留自定义 URL 和图片失败回退 |
| 分享用量中的本人头像 | `ProviderUsageSection.tsx` → `ShareAvatar.tsx` | 需要核对同一解析是否覆盖本人及其他来源，不能仅修资料弹窗预览 |
| 换账号 | AuthContext 的 data-owner boundary；ProfileEditDialog 开关/请求代次；main scope/epoch | 已有保存途中换号保护；还要验证旧草稿不会在换号后提交为 B 的资料，不把“HTTP 迟到被挡”当作 UI 草稿已隔离 |

## 已锁定的账户合同

总控确认采用 A 的 `67de474d6118e2ec8cb3b59c91772239b81e8ece`，源合同 `docs/olume/iterations/avatar-presets.md`、`apps/account-service/src/{service,sessions,preset-avatars}.ts`。本专项只读该源码，不修改或复制另一套服务。

1. 复用原 `PATCH /api/me/profile` 与 `{ membership }` 响应。写入 `{avatarUrl: '<配置的 auth public origin>/assets/avatars/<notionists-id>.png'}`，可与 `displayName` 原子提交；继续使用原头像字符串字段，不引入预设 URI 或数据库迁移。
2. 仅接受既有 30 个 `notionists-*` ID；读取须保留未知/自定义旧头像，写入不能借新能力接受任意 URL、data URI、路径或图像字节。品牌图标不计入本次 30 款个人预设。
3. 未提交头像字段表示保持；改名不改变头像。拒绝 `null`、query/hash、路径变体及白名单外 URL；本批不开放显式清除。
4. 保存成功、GET me、refresh、重登、账号元数据持久化返回同一值；未知字段/无效预设失败时不部分修改名字或原头像。
5. 客户端预设能力独立于文件上传，配置就绪不等于实际服务已部署。后续合成 IPC/HTTP 和组件预览覆盖选择/保存/重登/失败/换号/旧值保持，并断言不进入旧上传路径。

最初仅做源码映射并把合同需求交总控；收到明确合同后才实现。A 的 93 项及服务类型检查由 A 报告，本节客户端测试数量不包含或重复计入服务证据。

## 客户端实现与采用状态

| 行为 | 实际改动 / 复用 | 状态 |
| --- | --- | --- |
| 选个人预设 | 新 `ProfileAvatarPresetPicker` 复用 Radix Popover、Button、Tip、既有 30 PNG；`ProfileEditDialog` 增加 preset 草稿，本地直接预览，只保存固定 ID | adapted-port；不含品牌第 31 项、生成、文件选择或裁剪 |
| 主进程解析与授权 | `profileEdit` 接收 `{avatar:{type:'preset',id}}`，精确白名单；`profileAvatarPresetUrl` 从已配置端点的 origin 构造 URL。`canEditCloudAvatarPreset` 独立开放 | adapted-port；`canEditCloudAvatar`、整体资料和账单能力保持 false，set/reset/系统选图仍被拒绝 |
| HTTP 二次边界 | `authManager.updateServerProfile` 仅在独立预设能力下接受与当前 auth endpoint 完全匹配的规范 URL；显式提交头像时响应必须精确回传该值，再沿原缓存/通知链执行 | adapted-port；未知 ID、其他 origin、query/hash、null 不发请求；响应缺头像/null/不同 URL 返回 502 INVALID_RESPONSE，零缓存更新和广播；纯改名缺字段仍保留旧头像 |
| 编辑归属 | `profileGetState` 携带 `accountScopeKey`，新 UI 保存时回传；main 在开始解析写入前核对。UI 收到 owner-boundary pending 立即清草稿，旧预填/保存的迟到结果失效 | adapted-port；沿既有 scope 与请求代次，不另建用户状态库。旧客户端可省略归属字段；新 preset UI 始终携带宿主返回值 |
| 展示、重登与缓存 | 保存后的标准 URL 沿原 `CurrentUser.avatar`、membership 元数据、UserProfileCard/侧栏/账号切换器/ShareAvatar 的 img 链展示 | direct-port；无需本地 URL 解析、CSP 放宽或 shared auth-client 字段修改。仅新选草稿使用本地 PNG；未知旧头像保持原显示/失败回退 |
| 原上传实现 | 原裁剪、字节校验、取消与测试保留；仅具备原独立上传能力的注入测试可运行 | intentional-divergence；生产文件上传和清除继续关闭，不把预设当作完整头像上传交付 |

`getClientEndpoint('authApiBaseUrl')` 按已经绑定的 active session realm 读取清单；`authManager` 二次检查使用 `authServerUrl(activeAuthRealm)`。没有新增默认远程地址、对象存储或图片下载服务。新代码无 OS/Shell/打包分支；固定 PNG 仍由原打包资源携带。

### 公共整合补丁

`avatar-presets-integration.patch` 只改 preload 与 `renderer/vite-env.d.ts` 的资料声明：返回 `canEditAvatarPreset/accountScopeKey`，请求增加 `preset` 动作和可选 `accountScopeKey`。本分支未写公共聚合文件；`git apply --check docs/olume/iterations/avatar-presets-integration.patch` 通过。原 IPC 已直接透传 payload，bootstrap 的 profile 业务依赖可原样复用，无 bootstrap/SettingsView 补丁。

`AppCapabilities` 新增必填布尔值，因此仅给 `skillhub/__tests__/installService.test.ts` 的六处旧替身补 false，未改 Skill Hub 生产行为。总控应用声明补丁、合入 A 服务后执行集中 desktop typecheck；本分支没有把 ESLint/单测称作类型检查。

## BDD 与验证

运行环境为缓存 Node 22.22.3 / pnpm 10.33.2，无依赖安装，Vitest 最多 2 workers。

- **Red**：先添加 30 ID 保存、非法 ID、缺端点、旧 owner 草稿和 UI 选择回归。原实现 **33 failed / 60 passed**：main 不识别 preset，旧 owner 草稿没有核对，UI 预设按钮仍禁用。
- **Green**：定向资料/能力/缓存/组件/URL/CSP 测试 **179 项通过**。覆盖仅选头像、头像与名字一起保存、未知旧值保持、HTTP 400/503 和重试、跨账号迟到成功/401、旧草稿清理、新账号编辑不被旧结果关闭，以及不调用上传/解码/文件读取。
- **响应一致性补充 Red → Green**：总控复核指出显式保存预设遇到缺字段/null/其他预设的 200 响应会误报成功。新增三项先得到 **3 failed / 2 passed / 21 skipped**；在 membership 校验后、缓存写入前添加精确相等检查，定向运行得到 **5 passed / 21 skipped**。五项含三项新失败回归、正确保存与重登映射、纯改名缺字段保持。按总控要求未重复运行上述 179 项全组；两次计数有重叠，不相加。
- UI 新场景五语 × 双主题 **20/20 通过**；改动影响检查 **292/292 通过**，无 UNCOVERED。核对两份 `summary.json`，实际 `engine` 均为 **electron**：运行的是隔离组件 fixture，未启动产品或用户 profile。检查了专项 overview、中文浅色头像库及深色资料图；没有声称 292 张逐张目检。预览中的 tooltip 隐藏文本触发 clipped span 提示，实际可见“头像 1”提示与头像格子完整；保留报告告警，不将其归为产品文字被截断。
- 独立 loopback 预览在真实 `ProfileEditDialog` 上使用主窗口生产 CSP，浅色/深色均成功加载 256×256 PNG；请求在 Playwright 内存路由中满足，不启动账户监听服务。截图前等待动画完成。

```bash
pnpm --dir apps/desktop exec vitest run \
  src/main/__tests__/profileEdit.test.ts \
  src/main/__tests__/authProfileUpdate.test.ts \
  src/main/__tests__/appSessionPolicy.test.ts \
  src/main/__tests__/appCapabilitiesIpc.test.ts \
  src/main/__tests__/authAccountMetadata.test.ts \
  src/renderer/components/settings/__tests__/ProfileEditDialog.avatarCrop.test.tsx \
  src/shared/__tests__/profileAvatarPreset.test.ts \
  src/main/security/__tests__/csp.test.ts --maxWorkers=2

pnpm --dir apps/desktop exec vitest run \
  src/main/__tests__/authProfileUpdate.test.ts \
  --testNamePattern='显式预设保存|预设沿真实|只 PATCH 显示名' --maxWorkers=2

# 以下两条是既有执行命令，summary 证实默认选择了 Electron fixture。
pnpm ui:check --page cloud-service-availability \
  --case profile-presets,profile-preset-failure --theme all --locale all
pnpm ui:check --changed=54a38ccb7 --theme all
node apps/desktop/scripts/verify-profile-avatar-preview.mjs
pnpm check:i18n-glossary
git apply --check docs/olume/iterations/avatar-presets-integration.patch
git diff --check
```

后续所有通用组件预览必须显式追加 `--engine chromium`；本批不重复预览替换或掩盖已有 Electron 结果。独立 loopback 脚本始终直接调用 `chromium.launch({ headless: true })`。

### loopback CSP 结论

`main/security/csp.ts:buildContentSecurityPolicy` 的普通主窗口 `img-src` 原本包含 `http:` 与 `https:`；`bootstrap-electron.ts` 在 defaultSession 安装该策略。桌面捕获专用策略更窄，但资料 UI 不走该窗口。本批没有修改任何 CSP。

通用 `ui:check` 的预览宿主另设 `img-src 'self' data: blob:`，最初把 loopback 用例放进去会被这个**测试宿主策略**拦截；没有据此更改产品，也没有绕过 CSP。新增 `scripts/verify-profile-avatar-preview.mjs` 从当前生产源转译策略模块，仅替换日志 I/O，并把实际策略置于隔离 Chromium 文档响应头；加载同一真实组件和本地测试 PNG。断言精确 URL、一个图片请求、无 CSP 拒绝和无意外网络请求。此证据支持主窗口图片呈现的 loopback 合同，不等同于真实账户服务部署/登录联调。

### 检查限制与已有失败

- HTTP 验证运行真实 `profileEdit → authManager.updateServerProfile → apiFetch` 函数，网络、会话内存、持久化边界为替身；重登验证真实 `mapMembershipToAuthUser` 映射，未运行完整 authManager 冷启动、OS vault 或真实登录。原账号元数据测试继续通过，URL 字符串合同不变。
- `i18nCompleteness` 扫描失败，报告 **67 项缺键提示**。后续只读复核主线 `f0008cf2049cc86b956dc9ae1e4ad0b39ff0c2d0`，67 项均为扫描器只加载 common 且丢失 `t()` 命名空间导致的误报：`gatewayBinding` 与 `legacyOlumeImport` 已注册，对应五语资源齐全，包括 15 项 `schedules.*`。没有发现本组真实缺键；下一批修正检查器的 namespace + key 解析并补回归，当前不能将失败命令改写为通过。撤回早期“总控/D 正处理相关文案”的无依据表述。术语检查通过，仅原 18 项 proposed 提示。
- 文件级 ESLint 仍有两项**基线已有**错误：`authManager.ts` 的未使用 `rememberPassportSession`、`profileEdit.ts` 既有控制字符正则；分别对 `git show HEAD:<文件>` 运行 stdin lint 得到同样错误。本批新增及其余修改代码没有新增 lint 错误，不顺带删除旧认证函数或改变名字校验。
- 保留 jsdom 旧裁剪用例的 Canvas 未实现提示；预设用例不调用 Canvas，真实图片显示由组件预览单独确认。
- 临时日志 `.codex-audit/avatar-presets-{red,green,focused,ui,ui-changed,loopback,lint,glossary}.log`、`.codex-audit/avatar-response-{red,green}.log`；截图在 `artifacts/ui-check/cloud-service-availability-cPIDR0`、`artifacts/ui-check/changed-Qpqc97` 及 `.codex-audit/avatar-loopback-preview/`。关键结论与命令保存在本文件，临时材料不提交。
- code-simplifier 复核：独立小选择器沿既有组件，资料保存仍为单入口；URL 和白名单复用纯函数，无另存头像状态、迁移、上传、自动重试或新 UI 框架。
- 未部署、未读取凭据/生产数据，未运行真实应用或安装包，未验证 Windows/Linux/Mobile。TapDB 常量与入口保持禁用。下一动作是总控整合本提交、A 服务与公共声明补丁，完成桌面 typecheck、版本/状态/CHANGELOG 后统一交付。
