# OLUME 云 0.1.26 到 0.1.32 直接升级验证

2026-11-10。执行范围为 macOS arm64 和 Node 22.22.3 的回环隔离运行。两个干净发布物由同一 smoke 校验文件清单、摘要和提交。线上 `c.olume.cn` 只读确认仍是 26，宿主和 TURN 活跃，公开健康正常。运维切换仍按固定批准与管理员前置另行验收。

| 产物 | 源码提交 | 文件数 | release.json SHA-256 |
| --- | --- | --- | --- |
| 0.1.26 | `aadb8983c217b9f3194b6151efa3e4d8cd6f6d35` | 127 | `d5683ff43696b02f330c4aaf030b6d2772b5c76c60db0878e21187a6e1bff846` |
| 0.1.32 | `9aba962d71d61c25e60912fb66826e647a531768` | 142 | `dcff8ee471d2f6d6449794048d3c268424fbaa51859aa067978f2616ebebafe4` |

先在 26 写合成账户、模型绑定、群和市场条目，保存旧推理凭据，再做加密冷备。32读取同一合成数据，离线预检保持状态字节，输出真实环境的额度和目录外部依赖。纯身份模式复用旧账号身份，关闭模型入口，除一次本区身份验证外无假网关请求。恢复模型模式后原绑定完全一致，目录排除未审核模型，原推理凭据得到完整 SSE。原已撤销会话拒绝，群取消声明和市场状态通过，完整冷恢复仍通过。

扩展脚本在独立工作树通过全类型和 40 项账户/预检测试。原直升 34 项，扩展直升 36 项，扩展云32独立启动 33 项。正式分支以同一脚本重编译、从固定 26 直接到 32 的 36 项再通过。这里的数字是烟测输出的检查类别数，不能与 Vitest 项累加。

```sh
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 apps/account-service/src/__tests__/preflight.test.ts apps/account-service/src/__tests__/http.test.ts
node apps/account-service/scripts/deployment-smoke.mjs --cloud --from-release /absolute/verified/0.1.26-aadb8983c --release /absolute/verified/0.1.32-9aba962d71
```

Linux 直升和真实发布前置仍待验证。31 的固定市场批准与代理材料不能直接用于32。实际候选需重新固定产物和审核材料，验证可回退的维护窗口，保留合成账号与真实账号、模型预算的验收边界。 [云31原执行单](cloud31-upgrade-2026-11-10.md) · [真实双区条件](model-gateway-rc21-regions-2026-11-10.md)
