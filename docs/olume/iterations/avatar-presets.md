# 个人内置头像：账户服务合同与交接

总控整合补充（0.0.18）：本报告后文记录的头像回执 P2 已由 C 的 `080529635` 修复，并合入 `f0008cf20`。显式头像与服务回传不一致时拒绝缓存更新和成功广播，三项回归先红后绿，相关 5 项在主线复验通过；纯改名缺字段仍保留原头像。服务与客户端已接入口，完整桌面/账户类型检查通过，部署和真实登录联调仍未进行。

日期：2026-10-28。工作基线 `0f70bef2d41718747d73820f5d50c79a970a78b7`，分支 `codex/account-avatar-presets`。本专项只修改 account-service 与本记录；客户端及共享能力由 C 接入，版本与公共入口由总控整合。当前是实施记录，不能据此宣称桌面入口或线上服务已可用。

## 实施前源码基线

- Cindy 基线 `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`；客户端沿用其 profile、membership、账号缓存与 IPC 架构，许可/来源见 `docs/upstream-parity/BASELINE.md`。
- 旧 OLume 素材基线 `26227bf615c7ec290e6e65731e0e91adb3d358db`，原文件 `apps/electron/src/renderer/lib/preset-avatars.ts` SHA-256 `08a807ecbeb7151002ddc3dcd1d6020961c74105cf41a13cb075c93918a2898f`。本次读取已入库来源记录，不请求外网或旧运行态。
- 已入库的 30 张 256×256 PNG 来自 `apps/desktop/resources/olume-avatars/`，作者 Zoish，Notionists，CC0 1.0；SVG 原始元数据及许可引用保留在该目录。服务仅携带这些固定发布资源，不读取 Electron 源码或用户文件。

| 行为/边界 | 已读取的客户端或既有服务源码 | 本批采用方式/待完成项 |
| --- | --- | --- |
| 头像列表和字节 | desktop `shared/presetAvatarIds.ts`、`renderer/lib/presetAvatars.ts`、`resources/olume-avatars/README.md` | `direct-port`：复用 30 PNG；服务发布副本和清单固定来源/摘要，测试逐字节对照；品牌第 31 项不属于本合同 |
| 个人选择、裁剪、取消、保存 | `ProfileEditDialog.tsx`、`AvatarCropEditor`、`avatarCropImage`；选择预设现在仍进入裁剪，再发 `{avatar:{type:'set',data,mimeType}}` | 客户端 `not-started`，由 C 增加明确预设选择分支；不得用裁剪字节推断或偷偷上传 |
| IPC 和 main 能力 | `bootstrap-electron.ts:profile:get-state/choose-avatar/update` → `profileEdit.ts`；`appCapabilities.ts` 的 `canEditCloudAvatar=false` | 客户端 `not-started`；单独开放预设能力，保持文件选择、上传、清除关闭；main 仍需校验 ID/owner |
| 原上传路径 | `profileEdit.updateProfile` → 注入的 `uploadAvatar` → `ossPublicUpload.uploadPublicAsset` → PATCH | `intentional-divergence`：本合同绕过上传，服务不提供 presign/PUT；原实现及测试保留 |
| 资料 HTTP 合同 | `authManager.updateServerProfile`、`packages/auth-client/src/types.ts:membershipSchema` → service `PATCH /api/me/profile` | `adapted-port`：复用 `avatarUrl` 和 `{membership}`，只接受本服务固定预设 URL；不新增持久化字段/自定义 URI |
| 身份与登录恢复 | `sessions.register/issue/refresh/authenticate`、GET `/api/me`；membership 存于 `state-schema.ts` | `adapted-port`：只更新当前 session 的 personal membership；登录不覆盖头像；UUID/passport/binding 不变 |
| 写盘、失败、迁移 | `store.ts:createStateStore/openFileStore`、`state-migration.ts` | `direct-port`（沿用现有服务实现）：字段已存在，无迁移；持久化失败先失败、不发布内存态 |
| 展示和账号缓存 | `authManager:mapMembershipToAuthUser/mergeMembershipWithExisting/metadataFromMembership/rememberUpdatedMembershipMetadata` → `notifyRenderer` → `UserProfileCard` 的 `<img>`；CSP 允许 https 图片 | 标准 URL 兼容；客户端继续先持久化再广播，跨 await 校验 scope/epoch；未知旧头像保持。C 需验证晚到响应与换号 |
| 资源分发、路径、缓存 | 既有 `server.ts` / `http-server.ts` 的标准 Request/Response；部署运行 `tsx src/server.ts` | `adapted-port`：服务新增固定资源 GET/HEAD，按模块相对路径读取随包 PNG；不从 URL 拼任意文件路径，不依赖 cwd/Electron/网关 |
| 后台、错误和取消 | 无新增后台任务；现有服务错误映射；profile PATCH 与 store 串行事务 | `adapted-port`：事务开始前检查取消/会话，已提交后的断网仍属结果未知；可 GET `/api/me` 核实或重试同值，不承诺撤销已提交请求 |

## 锁定的最小服务合同

沿用 `PATCH /api/me/profile`、Bearer 会话和既有 Origin 校验：

```json
{"avatarUrl":"https://account.example.invalid/assets/avatars/notionists-aria.png"}
```

- URL 必须逐字等于配置 `publicUrl` 的 origin 加 `/assets/avatars/<id>.png`，ID 恰为旧库 30 项。HTTPS 为正常部署，配置层已有的 HTTP loopback 测试例外保持。
- 可与现有 `displayName` 一次原子提交；两字段均 optional 但至少一个存在。显示名原有 trim/1–80 UTF-16/控制字符约束不变。只更新显式字段；头像单独提交不设置 `displayNameSet`。
- 拒绝 `null`、任意外部 URL、data/blob/file URL、未知 ID、品牌图标、query/hash、路径变体和其他字段；错误保持 `400 INVALID_REQUEST`。不新增任意上传或清除合同。
- 成功响应仍为 `{membership}`；GET `/api/me`、刷新和重新登录的 membership 返回同一 URL。未知/自定义/缺省头像可继续读取和保存，仅用户明确新选预设时被替换。
- 资源 `GET/HEAD /assets/avatars/<id>.png` 公开读，仅返回固定 PNG；无 Cookie、无用户信息、无网关请求。浏览器 HTTP 缓存只缓存公共资源，不包含资料响应。错误 JSON 仍 no-store。
- 不增加能力发现 API。现有显示名按 cloud 会话 + auth endpoint 配置开放；C 沿用该架构增加独立预设能力，不将 `canEditCloudAvatar` 或整份资料能力打开。配置就绪不等于服务已部署/健康。
- 原账号退出后旧 token 拒绝；A 请求仅能操作 A；服务无法知道客户端本地切到了 B，C 仍必须保留 owner/epoch 守卫。服务测试不能替代客户端交互证据。

## 实施与验证状态

服务端合同已实现，客户端接入由 C 并行实施，本文的客户端 `not-started` 是本分支交付范围，不代表其工作树最新状态。完整用户路径仍为**部分完成**，待客户端/整合证据关闭。总控已确认同一合同；共享 auth-client 字段无需变更。

| 新代码/资源 | 职责 |
| --- | --- |
| `apps/account-service/src/preset-avatars.ts` | 固定清单 → 本服务 URL 校验及 GET/HEAD PNG；文件路径仅来自发布清单；不导入 desktop、不 fetch 外部 URL |
| `apps/account-service/resources/avatars/` | 原 30 PNG 共 399,563 字节，manifest 固定顺序与 SHA-256，README 保留来源/许可；不是可写上传目录 |
| `service.ts` | 原 profile PATCH 增加 optional 白名单 URL，至少一个字段、strict；静态资源在认证前公开读 |
| `sessions.ts:updateProfile` | 沿用原改名事务，按显式字段更新；提交前再次检查有效 session 和 AbortSignal |
| `src/__tests__/avatar-presets.test.ts` | 32 项行为测试；两项循环分别覆盖全部 30 张资源及全部 30 个选择 |

BDD：先运行新增测试，29 项中 11 项失败（原服务拒绝头像且资源路由不存在）、18 项旧拒绝行为通过；实现后 29 项通过，再补事务实际排队和 Origin/会话验证，最终 32 项通过。

实际验证命令（使用已有缓存 Node/pnpm，不安装依赖）：

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm --dir apps/account-service exec vitest run \
  src/__tests__/avatar-presets.test.ts src/__tests__/preflight.test.ts \
  src/__tests__/config.test.ts src/__tests__/store.test.ts \
  src/__tests__/service.test.ts src/__tests__/new-api.test.ts --maxWorkers=2 --no-cache
pnpm --dir apps/account-service run typecheck
git diff --check
```

结果：**6 文件 / 93 项通过**（头像 32、预检 12、配置 3、存储 10、服务 19、网关适配 17），账户服务 typecheck 与 diff 检查通过。原 HTTP 监听测试本批未运行，不能记成全套服务测试已跑完。

另以实际 `pnpm --dir apps/account-service exec tsx -e` 导入 `servePresetAvatar`，切工作目录至 `os.tmpdir()` 后读取 `notionists-aria.png`，验证 200 和非空 PNG；通过。没有监听端口或调用网络。这证明现有 tsx 启动工具链可加载 JSON 清单及模块相对资源，不等于部署包或浏览器验收。

新增测试覆盖：标准 membership schema 兼容、无身份/绑定/令牌变化、头像单改不改变显示名锁定语义、任意 URL/null/额外字段与坏显示名整次拒绝、未知/自定义/null/缺省头像不被改名或重登覆盖、账号隔离、退出、组织资料拒绝、写盘失败不发布、相同值重试、已取消 HTTP 请求、串行队列内取消/退出、真实临时加密文件重开、HTTP refresh 和 GET me 恢复、另设备登录、公共资源 MIME/尺寸/摘要/HEAD/缓存、无网关调用或上传入口。

已使用 code-simplifier 复核，仅拆开长 schema 校验链；保留两个小资源函数及原有事务，没有平行缓存、持久化模型或上传框架。未修改 desktop/auth-client、公共版本或状态正本。

## 保留差异、发布与回退边界

- 预设选择不支持裁剪、上传或清除；这是本批明确的 `intentional-divergence`，后续须独立上传服务合同才能开放。主进程新分支、取消草稿、owner/epoch 与旧上传零调用由 C 验证，本服务证据不能替代。
- 账户服务部署必须随源码携带 `resources/avatars/`（包含 JSON 和 30 PNG），反向代理转发 `/assets/avatars/`。资源缺失返回 503；未知资源/非 GET、HEAD 返回 404；仅 PNG 响应可公开缓存一天，无 immutable 承诺。API 响应仍 no-store。
- 显式保存的是标准绝对 URL；服务域名变更不自动重写已有头像。服务未部署或离线且无浏览器图片缓存时，现有 UI 可回落首字母；本批不增加离线图片缓存承诺。
- 无 schema 迁移。回退服务代码后已有 URL 字段仍可由旧 schema 读取，旧 PATCH 会再次拒绝头像；若一并移除静态路由则图片显示失效。回退需保留固定资源路由或恢复本批服务，并关闭客户端预设入口；不批量清空/重写用户头像。
- 未启动桌面/服务监听、未读取凭据或真实用户数据、未安装依赖、未访问外网、未部署。macOS 合成测试和 tsx 资源路径已运行；Windows/Linux 只静态核对标准 Node API、`new URL(..., import.meta.url)` 及无 Shell/平台路径分支，未实机或 CI 验证。桌面截图、生产跨登录、反向代理缓存、实际发布包和移动端仍未验证。

## 后续合同复核与 loopback 补验（2026-10-28）

总控在服务提交 `67de474d6118e2ec8cb3b59c91772239b81e8ece` 后授权复用现有假网关 fixture 做真实 loopback HTTP 验证，并只读审 C 当前工作树。本节补充前面的历史验证边界；未连接生产或外网。

### 真实 HTTP 入口

仅修改既有 `src/__tests__/http.test.ts`：复用 `setup()` 的随机 `127.0.0.1` 端口、生产 `createAccountHttpServer`、真实 `CindyAuthClient` 和 New API adapter 的假网关，没有第二套服务测试框架。增加 2 个测试：

1. 浏览器授权/PKCE 登录 → 注入合成未知旧头像 → 改名保持旧值 → 名称与预设一起 PATCH → 公共 GET PNG 与 HEAD → refresh → 另一设备重新登录/GET me，membership 身份与头像一致。检查 PNG 签名、尺寸、Content-Length 和缓存头；资料及资源操作不发网关管理或推理请求。
2. 未知预设 URL、其他 origin 的头像 URL 分别 400；跨 Origin PATCH 为 403。每次错误后真实 GET me 验证名称与旧自定义头像均未部分改变；没有网关副作用。

```sh
pnpm --dir apps/account-service exec vitest run src/__tests__/http.test.ts --maxWorkers=2 --no-cache
pnpm --dir apps/account-service run typecheck
git diff --check
```

**18 项 HTTP 测试通过**（原 16 + 新 2），服务 typecheck 和 diff 检查通过。此前 93 项为另一次执行，未重复跑作本次全套结果。应用仅在测试生命周期内监听 loopback 并关闭；没有启动实际桌面或部署服务。code-simplifier 复核后保留原 fixture，只增加必要的 PATCH helper 和合成状态引用，无生产代码变化。

### C 客户端只读复核

审阅 worktree `cloud-capabilities`、分支 `codex/avatar-presets-ui`，HEAD `54a38ccb7458ef179d9409b0889ca65e6a9c0a30` 上的未提交修改。检查期间下列 8 文件内容未变化；最终 C 提交仍需按实际 SHA 复核，不能把当前检查当作对未来提交的确认。

| 文件（相对于 C worktree） | SHA-256 |
| --- | --- |
| `apps/desktop/src/main/profileEdit.ts` | `2fc0b8b28e8e82acd1585bb674f1d395e85aef246bd199f66da076b9cc6bd74d` |
| `apps/desktop/src/main/authManager.ts` | `54aea5b641544162e23413177e0f7693657fa139ef9e5c80d831e37fe2117b86` |
| `apps/desktop/src/main/appCapabilities.ts` | `897c38cf82d41839b72bda413757e672dc0960498e14ec5bc11355d466b46a29` |
| `apps/desktop/src/shared/presetAvatarIds.ts` | `7c7a6dc751001d2f208120b156a731078a350df803cf2c9477b78eaf649a4968` |
| `apps/desktop/src/shared/profileAvatarPreset.ts` | `baef77e6c670b00e47d43f65a2e9fd4dba0cfad6c4027bbfc091a28d95b8672b` |
| `apps/desktop/src/renderer/components/settings/ProfileEditDialog.tsx` | `016546756785cbc45c411f685eb6b973aa6a94ba65c2d1c165c42b3191d624f1` |
| `apps/desktop/src/renderer/components/settings/ProfileAvatarPresetPicker.tsx` | `bc60c89e1a2611df27632f9d4238ab456efccaf64e2dbf9566fabb12f63c003d` |
| `docs/olume/iterations/avatar-presets-integration.patch` | `71d07c0790d078d9b9131d88df0ed23b66bdcff00269fbeb9d1e0e234b952d2f` |

已确认：renderer 仅提交 ID；main 从相同 30 项白名单构造配置 origin 的标准 URL，authManager 再校验 URL；preset 能力独立于上传/清除；两字段合为一次 PATCH；无头像修改保留旧值；UI 失败保留草稿；预填 scope、保存前后 scope/epoch、owner pending 关闭及旧响应代次保护存在。preload/vite-env 的集成 patch `git apply --check` 通过，未实际应用。URL 获取的 `getClientEndpoint` 与 `authServerUrl` 均消费已激活的会话 realm，未发现桌面直接依赖网关。

在 C 工作树复用原测试（不改其源码）：

```sh
pnpm --dir apps/desktop exec vitest run \
  src/main/__tests__/authProfileUpdate.test.ts src/main/__tests__/profileEdit.test.ts \
  src/shared/__tests__/profileAvatarPreset.test.ts \
  src/renderer/components/settings/__tests__/ProfileEditDialog.avatarCrop.test.tsx \
  --maxWorkers=2 --no-cache
git apply --check docs/olume/iterations/avatar-presets-integration.patch
```

**4 文件 / 134 项通过**（23 + 79 + 15 + 17）。jsdom 的原 Canvas 未实现提示仍存在；不代表实际图片渲染或 Electron 验收。未执行全桌面 typecheck，公共声明整合和类型检查仍由总控负责。

**开放问题 A-AV-01 / P2（需 C 修复）：显式头像写入的回传值未核验。** `authManager.ts:4486–4495` 只校验 membership 基础结构和 id；当请求 `{displayName:'After',avatarUrl:'…/notionists-aria.png'}` 收到 200 + 合法 membership，但 avatarUrl 缺失、为 null 或为 `notionists-milo.png` 时，都返回 `ok:true`、写缓存 1 次、广播 1 次。分别导致继续展示旧图、清空旧图、显示未选择的图，同时弹窗视为保存成功。该失败响应兼容边界不符合本次显式保存合同。

复现从上述 SHA 的实际 `apiFetch/getServerProfile/updateServerProfile`、membership schema 和实际预设 URL 函数抽取执行，仅网络/缓存/广播注入合成桩；过程脚本 `.codex-audit/avatar-response-review.cjs` 未作为唯一证据，本节已记录可重现输入/结果。建议在写入缓存前，仅对请求明确提供的 avatarUrl 校验响应值等于提交值，不符返回 `INVALID_RESPONSE`，保留旧缓存及 UI 草稿。纯改名时仍允许缺省头像回退，不能为修复而清空历史头像。已向总控报告，未修改 C 文件；上面 134 项当前测试没有覆盖该缺口。
