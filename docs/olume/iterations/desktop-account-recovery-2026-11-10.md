# OLUME 桌面账户恢复码

2026-11-10。独立桌面候选基于 `160e5a83820234606b057c59c3bd996dbd8e5b6a`，专项分支 `codex/desktop-account-recovery`。本批使用现有账户安全入口，沿 OLUME 云账户恢复码合同接入签发、轮换和撤销。

- 打开个人资料的「账户安全」时，Main 取当前可信账户、区域地址与会话，在三秒期限内读取认证 `GET /api/me`。只有 `olumeAccountRecovery === true` 才返回当前视图的可用标记。老云、关闭、错误、非布尔值和迟到的旧账户响应均无法开放写入。能力读取失败时，已登录账户仍可使用原有改密与会话撤销。
- 签发／轮换为 `PUT /api/olume/account/recovery-code`，撤销为 `DELETE` 同一路径。都仅发送 `{currentPassword}`，接受服务器当前会话和资格校验。现有可信顶层窗口、本人账户代次、固定端点、单次视图、互斥、超时和限流合同继续适用。正常会话刷新允许提交时用新令牌。
- 签发成功的 `{status:'ok', recoveryCode}` 须通过 43 字符 Base64URL 格式校验。Main 只将这串码返回一次，回传前复查账户和窗口信任。Renderer 明文仅存在当前弹窗，关闭、换号或卸载即清空，页面不会自动复制、记录或持久化。撤销成功只确认状态。两种操作均保持当前登录，不要求中断运行中的任务。
- 网络失败、结果不明或迟到响应时显示恢复码专属提示，不自动重发或执行退出。用户可重新输入当前密码，主动生成新码。重置密码由云端托管登录页完成，桌面沿原登录链获取会话。能力和既有入口见 [账户服务说明](../ACCOUNT-SERVICE.md) 与 [统一交接](../HANDOVER.md)。

上游核验基线 `makecindy/cindy v0.1.128 @9d62b213c960c63daa46996de8a606965f2f2299`，Apache-2.0。本批复用现有 OLUME 桌面账户安全链，恢复码路由属于自有账户合同，与云候选 `5f58cbbbbde9aeb66294b65cda9f7821a1990cef` 的路由、回执和资格字段逐项核对。账户服务源码候选和部署门禁由云专项维护。线上云 `0.1.26` 没有该声明，正式入口仍待 V6 云部署和实际验收。

验证使用 macOS ARM64、Node 22.22.3、pnpm 10.33.2，覆盖 Main 运行适配器、可信 IPC、preload、合成 HTTP 响应和真实 React 表单。Chromium 使用既有账户安全单页夹具，五种语言、深浅两种主题，共 10 个 1280×800 组合。场景覆盖从个人资料打开表单、签发一次、显示合成码和关闭后清除。已检查总览中的表单、明文结果和退场截图，英语按钮在现有弹窗规则下换行。真实 Electron、云部署、系统平台与生产账户行为待对应验收。

```sh
pnpm --filter desktop exec vitest run src/main/account-security/__tests__/runtime.test.ts src/main/account-security/__tests__/service.test.ts src/renderer/components/settings/__tests__/AccountSecurityDialog.test.tsx --maxWorkers=2 --reporter=dot
pnpm --filter desktop typecheck
pnpm check:i18n
pnpm check:i18n-glossary
pnpm ui:check --page account-security --case recovery-code --theme all --locale all --engine chromium
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
```

恢复码、既有改密及会话撤销定向 51 项通过，Chromium 10/10，文档 10 项通过，desktop typecheck、定向 ESLint、五语结构、术语门禁、363 文件测试卫生及 diff 检查通过。按 code-simplifier 复核，复用现有 Main 限流、IPC、一次性视图、设置对话框和主题控件。新逻辑仅增加只读资格、两项固定写入及短暂显示，原有认证包和账户退出流程保持。

后续将 `87b7957196` 的真实 Main 账户安全、IPC 与 preload 接到固定云26 `aadb8983c` 与 V6 `ccf16ea7` 产物的回环 HTTP。两版通过 manifest 与全文件摘要核验，使用合成 Electron shell 和独立 PKCE 账户。五项均通过，覆盖两版缺省隐藏、启用 V6 签发与撤销、真实回执丢失后显式轮换并单次重置、关闭窗口后丢弃迟到明文。首次因 macOS 系统临时路径过长导致 Unix socket 启动失败，使用短 `/tmp` 后同产物通过。审计脚本 SHA-256 `7b9c56e378a308306ce24b2179fbc31b3f52b87ed4b56e37b4cee9469958a7b4`，记录位于专项工作树 `.codex-audit/desktop-cloud-recovery-cross-stack.md`。实际 Electron、生产部署和用户迁移仍待验收。
