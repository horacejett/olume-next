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

## Ubuntu 隔离复验

以 Node 22.22.3 在 Ubuntu x86_64 重跑同一固定云26→32，36 个检查类别通过。然后用同一云32产物起点独立演练 32/V5→V6，37 个类别通过，覆盖已有关联账号保持原身份、纯本地恢复码、V6 冷恢复和 V5 快照向独立空目录恢复。V6 产物源码为 `ec5a48871ec0c9c3c6b5bf04f4b1fb699611c82a`，142 文件，manifest SHA-256 `206418cddba82805075c56b56eca658ede90580d9ef103c9de961ce40f01523f`。 [V6 候选及 macOS 初验](https://github.com/horacejett/olume-next/blob/codex/account-recovery-cloud32/docs/upstream-parity/account-recovery-cloud32-upgrade-2026-11-10.md)

两个烟测 bundle SHA-256 分别为 `1ae5d6a5b56182642f22c820e0f9bff71e307dff4e4b4ea3e92dc380d1a5bbcf`、`e3486b848a3febfbd2b203edbf8a55684562249cd4478cd3043a51bd988a473f`。传输校验外层压缩包，解包后复验各 manifest 和 bundle，烟测复算完整文件集。Ubuntu tar 提示忽略 macOS 扩展属性，文件摘要和集合校验通过。

演练以普通用户在私有临时目录、独立 HOME/空环境、随机回环端口和低优先级运行，两组烟测串行，每组有超时。结束清理测试目录。线上 cloud PID、current 和 TURN 活跃状态在前后检查一致，公网健康 200。测试数据和所有上游响应均为合成。

真实发布前置仍待完成。31 的固定市场批准与代理材料不能直接用于32。实际候选需重新固定产物和审核材料，验证可回退的维护窗口，保留合成账号与真实账号、模型预算的验收边界。 [云31原执行单](cloud31-upgrade-2026-11-10.md) · [真实双区条件](model-gateway-rc21-regions-2026-11-10.md)
