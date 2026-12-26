# v0.1.206 伙伴安装回执与冷恢复

2026-12-26，云仓基线 `650b7827a1775cd37ca051d10e285de1d0aa8764`。上游 makecindy/cindy `olume-audit/v0.1.206` 对应 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，XD Inc.，仓内 LICENSE、NOTICE 与上游一致。`apps/desktop/src/main/companion-cloud` 树 `cf7b8bbd4ce0cc5d12a134360d29b996c04b959a` 共 62 文件逐一比对。上游只公开消费者，服务端沿用云仓实现。未改变正式协商、存储格式、账户删除、桌面代码或发布配置。

| 行为 | 上游入口与测试 | 本仓实施和证据 | 状态 |
| --- | --- | --- | --- |
| 同机认领、切换主力、迟到的同号成功 | `maker-ipc/register.ts` → `companion-cloud/runtime.ts` 821–880，`__tests__/control.test.ts` 1881–2369 | `services/companion-cloud/model.ts` 用原 `once` 区分新 CAS 与回放，`retirement.ts` 复核当前绑定。`retirement.test.ts` 与 `../cloud-v192-desktop/recovery.ts` 检查旧端仍处于影子状态、异账号隔离和主力不变 | adapted-port |
| 本机停用与账户显式删除分开 | `runtime.ts` 1075–1142、2270–2307，`control.test.ts` 2404–2632 | `../cloud-v192/loopback.test.ts` 实跑上游运行时，关时保留旧风险对照，开时仅在测试传输层补两个条件 | adapted-port |
| 协商回退后保护已绑定的伙伴 | 旧端直接用成功回执确认主力 | 曾受保护而现无绑定证明时，旧请求即使版本相同也返回 409，丢失响应不能据此补确认。允许新 CAS，不能借此恢复旧停用权限。要恢复需重新协商并明确接管 | intentional-divergence |
| 加密冷备到空目录 | 客户端重登后重试原操作 | `services/full-backup.test.ts` 走合成账户、授权桥、独立 BOT、create/verify/restore 和重新登录。旧令牌 401，旧认领、待定标记和 PATCH 均 409，新认领版本 2 可完成两步停用，旧注册不能复活 | adapted-port |
| 正式桌面协商 | 原版 v206 没有冻结安装条件，0.0.64 可能沿用安装 ID | 需桌面把首次确认的 `expectedInstallationId` 和 `expectedInstallRevision` 原样带到 `companion.deleted.v2` 标记及 PATCH，冲突后不去条件重试。未经保护的旧合同仍可能同机误停，受保护时部分旧端正常停用会被拒绝 | blocked |

## 本地复验

macOS arm64、Node 22.22.3、pnpm 10.33.2。使用已安装依赖的本地桌面仓 `OLUME_CLIENT_SOURCE`，`OLUME_V180_SOURCE`、`OLUME_V192_SOURCE`、`OLUME_V206_SOURCE` 指向相应已导出的上游源码根，v206 含指向对应 packages 的工作区链接。命令在云仓根执行。

```sh
node docs/upstream-parity/cloud-v206/recovery.mjs
node docs/upstream-parity/cloud-v192-desktop/verify.mjs "$OLUME_CLIENT_SOURCE" --recovery
env -u NODE_USE_ENV_PROXY pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud services/bot-worker.test.ts services/bot-auth-bridge.test.ts services/full-backup.test.ts services/runtime.test.ts
pnpm typecheck
```

- 原始 control、state、homes、uploader、materialize 测试 320/320。原始协议 16/16，测试适配协议 16/16，含同机换安装、异机、争领与显式删除。
- 桌面 0.0.64 `9d35f070a25ea7f3f408b469e82a5ef79d48bd59`、0.0.65 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b` 和整合快照 `e776ae0362cb876f75903ae8f2eaa06807e36acb`。JSON、SQLite 与开关交叉共 12 组，50 项通过，18 项由关闭协商的原条件跳过。混合回环修复前 12 失败、68 通过，修复后 80/80。旧版用例的接线与冲突预期适配见 `verify.mjs`，未改产品代码。
- 云仓 69 文件 621/621，含两种存储的加密冷备。首次运行仅 CLI 空 stderr 断言受 Node 代理实验警告影响，移除该进程环境选项后全过。类型检查通过。各轮有重叠。
- 只使用临时目录、合成身份和本机回环。未启动真实 Electron、Windows/Linux 客户端或安装包，未接线上、IM 或付费服务。回退应保留识别待认领状态和回执校验的写入器，禁止用旧写入器覆盖新状态。
