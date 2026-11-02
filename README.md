# OLUME Cloud

2026-11-02起持续对齐最新正式上游，每轮先查版本/源码再直接复用。当前核验v0.1.121；新增自建relay优先提取，不能替代全部账户/伙伴云。新阿里云自主部署已获授权，尚缺SSH连接资料；旧生产保持隔离。持续矩阵见客户端分支 `docs/olume/CONTINUOUS-CLOUD-PARITY.md`，服务侧见 [当前状态](docs/PROJECT-STATE.md)。

OLUME 自有云服务的独立源码分支。客户端保留在 `codex/olume-foundation`；服务端独立开发、版本与发布，当前同属私有 GitHub 仓库 `horacejett/olume-next` 的 `codex/olume-cloud` 分支。

## 当前可运行内容

- `apps/account-service`：已有身份登录、独立密码、PKCE、会话刷新/撤销、模型绑定/代理、显示名与 30 款预设头像，沿用已验收源码。
- `packages`：必需的认证/模型/设备协议与许可证，固定源版本。
- `services/cloud-contract.ts`：同一账户验证结果供设备与伙伴服务使用的内部合同。
- `services/device-link`：同账户设备目录、认证 WebSocket 中继、presence、原版 DeviceLinkClient 分片/重连与设备撤销。
- `services/companion-cloud`：伙伴资料 JSON、当前设备主力接管、文本一对一、历史/镜像和执行租约；未实现附件、头像对象上传、远程指定主力、群聊。
- `services/runtime.ts` / `server.ts`：同一身份库、实例锁与端口的统一宿主，停机清理与独立 Node 发布产物。版本 **0.1.3**，账户包 0.0.10；设备协议已引入 v121，其他云服务仍按下述边界推进。仍未部署，不表示完整自有云或真实手机可用。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm test:device-link
pnpm smoke:deployment
pnpm build:release /absolute/new-release
# 按 apps/account-service/.env.example 在仓库之外配置运行环境后：
pnpm start
```

未配置真实环境时只能运行合成测试。测试不会需要或发现用户真实凭据；服务器购置前先完成本地合同验证与部署准备。

目录、并行任务和验证进展见 [项目状态](docs/PROJECT-STATE.md)，客户端合同及来源见 [来源](docs/SOURCES.md)。

实际通过的检查、独立产物范围与下一批缺口见 [集成验收](docs/INTEGRATION.md)。新服务器部署顺序和回退边界见 [部署候选](deploy/README.md)；端点开放前须单独验收，不能把 `/healthz` 当全云就绪。
