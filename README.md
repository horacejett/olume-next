# OLUME Cloud

OLUME 自有云服务的独立源码分支。客户端保留在 `codex/olume-foundation`；服务端独立开发、版本与发布，当前同属私有 GitHub 仓库 `horacejett/olume-next` 的 `codex/olume-cloud` 分支。

## 当前可运行内容

- `apps/account-service`：已有身份登录、独立密码、PKCE、会话刷新/撤销、模型绑定/代理、显示名与 30 款预设头像，沿用已验收源码。
- `packages`：必需的认证/模型/设备协议与许可证，固定源版本。
- `services/cloud-contract.ts`：同一账户验证结果供设备与伙伴服务使用的内部合同。
- Device Link、云伙伴/附件和统一部署宿主正在独立专项开发；尚未上线，不把本分支初始化视为全云能力完成。

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
# 按 apps/account-service/.env.example 在仓库之外配置运行环境后：
pnpm start:account
```

未配置真实环境时只能运行合成测试。测试不会需要或发现用户真实凭据；服务器购置前先完成本地合同验证与部署准备。

目录、并行任务和验证进展见 [项目状态](docs/PROJECT-STATE.md)，客户端合同及来源见 [来源](docs/SOURCES.md)。
