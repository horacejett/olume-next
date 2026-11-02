# OLUME Cloud

2026-11-02起持续对齐最新正式上游，每轮先查版本/源码再直接复用。当前核验v0.1.121，独立自建relay已直接引入，不能替代全部账户/伙伴云。新阿里云c.olume.cn已通过专用管理用户接入，HTTPS基础环境验收通过，业务仍处准备状态；旧生产保持隔离。持续矩阵见客户端分支 `docs/olume/CONTINUOUS-CLOUD-PARITY.md`，服务侧见 [当前状态](docs/PROJECT-STATE.md)。

OLUME 自有云服务的独立源码分支。客户端保留在 `codex/olume-foundation`；服务端独立开发、版本与发布，当前同属私有 GitHub 仓库 `horacejett/olume-next` 的 `codex/olume-cloud` 分支。

## 当前可运行内容

- `apps/account-service`：已有身份登录、独立密码、PKCE、会话刷新/撤销、模型绑定/代理、显示名与 30 款预设头像，沿用已验收源码。
- `packages`：认证/模型/设备协议与许可证，以及直接复用的 v121 独立自建中转，固定源版本。
- `services/cloud-contract.ts`：同一账户验证结果供设备与伙伴服务使用的内部合同。
- `services/device-link`：同账户设备目录、认证 WebSocket 中继、presence、原版 DeviceLinkClient 分片/重连与设备撤销。
- `services/companion-cloud`：伙伴资料 JSON、账户资料同步、文本/媒体一对一、历史/镜像、附件与公开头像对象、执行租约及可信远端主力；群聊、Range 与完整头像回收尚未实现。
- `services/runtime.ts` / `server.ts`：同一身份库、实例锁与端口的统一宿主，停机清理与独立 Node 发布产物。版本 **0.1.4**，账户包 0.0.12；设备协议已引入 v121，其他云服务仍按下述边界推进。基础环境已部署，业务未开放，不表示完整自有云或真实手机可用。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:device-link
pnpm test:relay
pnpm test:relay-interop
pnpm smoke:deployment
pnpm build:release /absolute/new-release
# 按 apps/account-service/.env.example 在仓库之外配置运行环境后：
pnpm start
```

未配置真实环境时只能运行合成测试。测试不会需要或发现用户真实凭据；服务器购置前先完成本地合同验证与部署准备。

目录、并行任务和验证进展见 [项目状态](docs/PROJECT-STATE.md)，客户端合同及来源见 [来源](docs/SOURCES.md)。

本批检查与缺口见 [11月2日集成验收](docs/INTEGRATION-2026-11-02.md)，历史证据见 [0.1.2验收](docs/INTEGRATION.md)。新服务器部署和回退边界见 [部署执行](docs/alicloud-deployment-2026-11-02.md)；不能把 `/healthz` 当全云就绪。
