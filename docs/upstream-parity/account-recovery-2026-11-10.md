# OLUME 单次账户恢复码候选

本批基于正式云 `f3f918eab17de5e27cb5719827c3fce0bb7edf0b`，状态为隔离候选。新配置 `OLUME_ACCOUNT_RECOVERY_ENABLED` 默认 `false`。账户 V6 迁移随候选二进制启动，和功能开关是两个独立条件。

## 来源和复用

2026-11-10 核对的 Cindy 正式版为 [v0.1.128](https://github.com/makecindy/cindy/releases/tag/v0.1.128)，提交 `9d62b213c960c63daa46996de8a606965f2f2299`，Apache-2.0。核对固定树的 `LICENSE` 和 v121 到 v128 的公开 `packages/auth-client`、桌面 `apps/desktop/src/main/auth` 路径差异，两处路径在这两个 tag 之间无差异。保持既有 PKCE 客户端和回调，复用其授权与普通登录测试。公开树未找到对应恢复码实现。恢复码是私有服务合同上的 OLUME 实现，对标状态为 `intentional-divergence`。范围依据见 [账户后续方案](account-next-scope-2026-11-03.md)。

## 行为与接线

- `GET /api/me` 保持现有会员、passport 和 identities，仅在功能启用且当前账号活跃、为 personal、拥有独立密码并且无外部登录身份时追加 `olumeAccountRecovery: true`。其他情况字段缺席，旧云也缺席。公开 providers 和 discovery 响应保持原合同。能力信号不暴露是否已经发码。
- 已登录用户通过 `PUT /api/olume/account/recovery-code` 轮换恢复码，通过同路径 `DELETE` 撤销。两者仅接收 JSON `{currentPassword}`，按当前会话和密码证明授权。`PUT` 成功响应为 `{status:"ok",recoveryCode}`，码由 32 字节随机数编码为 43 个 base64url 字符，区分大小写。明文只随本次响应返回。`DELETE` 成功响应为 `{status:"ok"}`。响应丢失后可显式轮换，桌面端需禁止自动重试并在换号／关闭时清理明文。
- 托管桌面登录页仅在启用时显示「使用恢复码重置密码」。提交沿用同源、授权 cookie、CSRF 和账号限流。不存在账号、不符合条件、旧码或错误码均返回 `INVALID_RECOVERY_PROOF`，不反射用户输入。重置成功后留在表单中，用户用新密码完成原 PKCE 登录。
- 轮换／撤销复核当前会话、密码代次和观察到的旧码摘要。重置比较观察到的密码代次和码摘要，提交前复核期限、取消、当前账号和区域。成功一次性替换密码、删除恢复码、撤销账号全部资源会话，先落盘后发布。密码代次变化同时使旧的未兑换密码授权码失效。
- 正常改密、本人全会话撤销、离线管理撤销会话、停用和恢复均清除恢复码。正常重启保留未用码。恢复码只以域分离的 SHA-256 摘要进入加密状态，不写入 URL、日志或浏览器存储。

## V6 升级、备份和发布约束

V6 增加每个账号一个可选的 `recoveryCodeHash`。V5 迁移保持身份、停用、授权代次、密码、模型绑定和已有会话，保留原密文 `state.v5-backup.enc`。不自动发码。新版账户服务仍支持更早的原有迁移链。独立状态恢复和全冷备恢复均清除恢复码和快照会话。原地恢复沿用密码、停用和授权代次守卫。全冷备保留原有同发布提交匹配门禁。旧 V5 冷备仍应使用其固定 V5 发布物还原到新目录，再按升级检查迁移。

V6 不能交给 V5 二进制读写。正式接入前应先使用当前 V5 备份工具取得并验证升级前备份，然后在隔离恢复副本演练 V5→V6、V6 同版冷备恢复、旧二进制拒绝和七条受限操作。当前线上固定账户管理入口检查 V5，切换 V6 需要用精确版本、文件集和摘要准备新的固定批准材料。安装管理员核对当前 wrapper、候选 wrapper 和同版 `release.json`，保留旧固定脚本与 sudoers 规则，保持原七条命令、用户、路径和环境边界。恢复 V5 需由管理员按升级前备份或适配方案处理，先核对快照之后的密码、账号停用、授权、市场状态和数据写入。

本批范围包括账户 API、托管重置页和部署候选的 V6 管理／备份兼容。正式桌面设置接线另由桌面专项验收。邀请开户、邮箱恢复、组织和 MFA 仍待实施。

## 验证命令

在独立云工作树使用锁定 Node 22 和 pnpm，测试数据、密钥、用户和端口均由夹具产生。

```sh
pnpm typecheck
pnpm exec vitest run apps/account-service/src/__tests__ services/full-backup.test.ts services/device-link/identity-keys/operations.test.ts --maxWorkers=2
pnpm exec vitest run --config apps/account-service/integration/account-security.config.ts
python3 -I deploy/alicloud/test_olume_account_admin.py
git diff --check
```

主体定向测试已通过 24 文件、295 项，含 41 项完整加密冷备。全工作区类型检查、独立 HTTP／WS 账户验收 10 项和 141 文件的独立云发布演练通过。关键测试包括错误证明统一拒绝、关停能力缺席、旧码回放、同时消费只成功一次、伪造来源和 CSRF、取消和写盘失败、重置后旧密码和会话失效、现有 PKCE 新密码登录、V5 原密文及停用状态保留、V6 冷恢复清除旧码。账户管理员测试要用 `python3 -I`，以匹配生产入口的解释器隔离门禁。可同时设置 `OLUME_ACCOUNT_TEST_RELEASE` 和 `OLUME_IDENTITY_TEST_RELEASE` 指向干净发布物，以实际产物测试全部七条操作。真实 Linux 安装和 V6 切换需独立验收。

干净源码 `ccf16ea7823401dc286f814b1ac7750536a98015` 产物的 `release.json` SHA-256 为 `e3a5602ec8ba68122e937d65fde0e221228d8e7441c58635382481358a6c6220`。macOS 本机以此产物通过 26 项账户和名片管理测试。首轮未按解释器隔离参数运行，随后按入口要求使用 `-I`。真实产物验收又发现测试固定在历史 0.1.13 发布物，已改为核验当前 checkout 的版本、提交和完整 manifest，保持生产管理边界。
