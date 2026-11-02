# OLUME Cloud

当前源码与新服务器均为 **0.1.9 / 账户 0.0.17 @434873258**；clean Linux发布包、HTTPS/WSS、群聊与附件完整冷备恢复演练通过。公网账户中继附件PUT/Range/HEAD/删除已验证。TURN本机与隔离认证转发通过，公网端口仍待放行和验证，ICE未启用；受限管理与固定备份入口已安装验收，临时宽sudo已撤销。

2026-11-02起持续对齐最新正式上游，每轮先查版本/源码再直接复用。当前核验v0.1.121，独立自建relay已直接引入，不能替代全部账户/伙伴云。新阿里云 `c.olume.cn` 使用非root独立账户/设备/伙伴宿主；模型网关明确未配置，独立8443中转未初始化。旧生产保持隔离。持续矩阵见客户端分支 `docs/olume/CONTINUOUS-CLOUD-PARITY.md`，服务侧见 [当前状态](docs/PROJECT-STATE.md)。

OLUME 自有云服务的独立源码分支。客户端保留在 `codex/olume-foundation`；服务端独立开发、版本与发布，当前同属私有 GitHub 仓库 `horacejett/olume-next` 的 `codex/olume-cloud` 分支。

## 当前可运行内容

- `apps/account-service`：已有身份登录、独立密码、PKCE、会话刷新/撤销、模型绑定/代理、显示名与 30 款预设头像，沿用已验收源码。
- `packages`：认证/模型/设备协议与许可证，以及直接复用的 v121 独立自建中转，固定源版本。
- `services/cloud-contract.ts`：同一账户验证结果供设备与伙伴服务使用的内部合同。
- `services/device-link`：同账户设备目录、认证 WebSocket 中继、presence、原版 DeviceLinkClient 分片/重连与设备撤销；新候选增加账户鉴权的流式附件、限额、Range及撤销，字节存储直接复用原MediaStore。
- `services/companion-cloud`：伙伴资料 JSON、账户资料同步、文本/媒体一对一、历史/镜像、附件与公开头像对象、执行租约及可信远端主力；支持 Range/HEAD/取消下载。新候选支持同账户群成员、旧式轮次与恢复；讨论/分工卡、跨账户协作仍未全部集成。头像回收显式启用才生效，未知账户引用及旧头像保留。
- `services/runtime.ts` / `server.ts`：同一身份库、实例锁与端口的统一宿主，停机清理与独立 Node 发布产物；可信回环反代来源限流默认关闭，部署需 Nginx 覆写 X-Real-IP。普通正文与流式媒体分别限制接收时长。实际部署版本与测试证据以部署记录为准，不表示完整自有云或真实手机可用。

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

未配置真实环境时只能运行合成测试。测试不会需要或发现用户真实凭据；正式部署与合成测试使用独立目录和配置。

目录、并行任务和验证进展见 [项目状态](docs/PROJECT-STATE.md)，客户端合同及来源见 [来源](docs/SOURCES.md)。

本批检查与缺口见 [11月2日集成验收](docs/INTEGRATION-2026-11-02.md)，历史证据见 [0.1.2验收](docs/INTEGRATION.md)。新服务器部署和回退边界见 [部署执行](docs/alicloud-deployment-2026-11-02.md)；不能把 `/healthz` 当全云就绪。
