# OLUME 云 32 账户恢复码兼容验收

2026-11-10，隔离工作树 `codex/account-recovery-cloud32`。正式云记录基线 `62b18236885b26f808f4021e423e4bd8dd3ac80c`，对应正式 0.1.32 产物源码 `9aba962d71d61c25e60912fb66826e647a531768`。恢复码原实现及发布验证分别为 `ccf16ea7823401dc286f814b1ac7750536a98015` 和 `5f58cbbbbde9aeb66294b65cda9f7821a1990cef`。合并冲突集中在账户服务说明、托管登录页与路由接线，合并结果保留云 32 的两区选择、仅身份模式与独立密码流，以及候选的托管恢复入口。

上游基线为 [Cindy v0.1.128](https://github.com/makecindy/cindy/releases/tag/v0.1.128) `9d62b213c960c63daa46996de8a606965f2f2299`（Apache-2.0）。公开账户客户端仍走原 PKCE 合同。恢复码仍属 OLUME 私有合同 `intentional-divergence`，行为和公开客户端映射见[恢复码候选报告](account-recovery-2026-11-10.md)。

## 固定产物

两套均在 macOS 从干净源码构建，均为 142 文件的独立云发布。仓内发布版本暂为同一 `0.1.32`，演练用完整源码提交和 `release.json` 文件摘要区分。

| 用途 | 源码提交 | `release.json` SHA-256 |
| --- | --- | --- |
| 正式云 32，账户 V5 | `9aba962d71d61c25e60912fb66826e647a531768` | `dcff8ee471d2f6d6449794048d3c268424fbaa51859aa067978f2616ebebafe4` |
| 隔离候选，账户 V6 | `ec5a48871ec0c9c3c6b5bf04f4b1fb699611c82a` | `206418cddba82805075c56b56eca658ede90580d9ef103c9de961ce40f01523f` |

## 实际行为证据

| 检查 | 入口和结果 |
| --- | --- |
| 同一份数据升级 | V5 产物真实账户 CLI 创建纯本地夹具，使用原登录表单完成 PKCE。取全云加密冷备并校验后，以 V6 产物启动同一临时数据目录。V5 原密文字节完整保留在 `state.v5-backup.enc`，V5 签发的本地会话仍有效，市场和群组烟测通过。 |
| 兼容旧站登录锚点 | 在 `identity-only` 使用回环假 New API 登录，旧站关联账号复用原 membership，受管模型凭据接口返回 `503`。已关联账号 `/api/me` 缺省 `olumeAccountRecovery`，用正确独立密码申请恢复码仍返回 `403 ACCOUNT_RECOVERY_NOT_SUPPORTED`。重启回模型可用配置后，既有模型绑定合同完全一致。 |
| 纯本地恢复码 | V6 默认关闭时本地账号的能力信号缺席。显式启用后信号为 `true`，真实 HTTP 生成恢复码，经同源托管表单重置密码。相同恢复码用于另一个关联账号时返回统一拒绝。成功后原 V5 会话失效，新密码按原 PKCE 流登录到同一 membership。 |
| V6 冷恢复 | 通过固定 V6 产物创建并恢复加密全冷备，冷恢复前签发的会话及未使用恢复码失效，新密码可正常登录。 |
| V5 回退演练 | 实际 V5 账户 CLI 拒绝读取已迁移状态，校验 V6 原密文未变。使用同一 V5 产物，将升级前快照还原到独立空目录，经原密码及旧站关联身份均能登录，独立操作后 V6 源密文保持原样。 |

## 复跑

以下命令从隔离云工作树执行。发布目录使用绝对路径，`V5_RELEASE`、`V6_RELEASE` 分别指向表中的已构建固定产物。所有网络请求只访问回环，账户、状态、凭据及网关响应均为夹具。

```sh
pnpm typecheck
pnpm exec vitest run \
  apps/account-service/src/__tests__/http.test.ts \
  apps/account-service/src/__tests__/account-recovery.test.ts \
  apps/account-service/src/__tests__/state-v5.test.ts \
  apps/account-service/src/__tests__/preflight.test.ts \
  services/full-backup.test.ts \
  services/device-link/identity-keys/operations.test.ts
node apps/account-service/scripts/deployment-smoke.mjs --cloud \
  --from-release "$V5_RELEASE" --release "$V6_RELEASE" --exercise-account-recovery
OLUME_ACCOUNT_TEST_RELEASE="$V6_RELEASE" OLUME_IDENTITY_TEST_RELEASE="$V6_RELEASE" \
  python3 -I deploy/alicloud/test_olume_account_admin.py
git diff --check
```

全工作区类型检查、6 文件 91 项定向测试、26 项固定产物账户和名片管理测试及完整云发布升级烟测通过。新增烟测参数需提供两个固定发布目录，既有默认发布烟测行为保留。

## 生产前待办

候选尚未部署。同一固定产物已在 Ubuntu x86_64、Node 22.22.3 的隔离临时目录通过 37 个检查类别，覆盖 V5→V6、V6 冷恢复和独立 V5 回退。线上云26的 PID、当前版本和活跃状态保持一致。 [Ubuntu 复验](https://github.com/horacejett/olume-next/blob/96c16e9cb2d9a674d95e76912976d04d1f856636/docs/cloud32-direct-upgrade-2026-11-10.md#ubuntu-隔离复验)

正式切换前仍需明确新的发布版本及精确产物，生成并核验当前与候选账户 wrapper 的固定批准材料、sudoers 边界、版本与摘要。V6 启动即升级状态，恢复码默认关闭。回退应以升级前快照在独立目录验证为起点，正式接回前核对快照后的账号密码、停用、会话撤销、市场状态及写入变化。Ubuntu 复验仅运行回环合成实例，未使用真实账户或访问旧站。
