> **临时演示分支 `codex/olume-demo-cloud`（0.0.12）**：桌面使用 OLUME 品牌和办公素材；登录、设备互联及必要业务暂用同区域 Cindy 云服务，实际服务条款保留。TapDB、应用自动更新/热更、官方 IM 桥、反馈上传与在线心跳关闭。该例外不改变正式主线的自有云方向，手机远控已由维护者确认通过；桌面云模型、伙伴/群聊、附件、目录、计费与内置图像已实测，完整结果和限制见 [云能力验收](docs/olume/DEMO-CLOUD-VALIDATION.md)。

> 0.0.12 macOS 安装包随包携带固定版本 Agent 内核，修复旧 DMG 首次启动的“环境初始化失败”。完整启动与包校验记录见 [安装包验收](docs/olume/DEMO-ACCEPTANCE.md)。
>
> 独立启动：`pnpm demo:desktop --region=cn` 或 `pnpm demo:desktop --region=global`，选择与现成手机 App 相同区域。此命令使用新演示 profile/设备身份，首次需正常登录，不继承已有 token。运行前参阅 [状态与验收](docs/olume/PROJECT-STATE.md)。

# OLUME

下一代 OLUME AI 工作台。以成熟的本地 Agent、伙伴（Bot）、技能、工具和自动化能力为基础，统一接入 OLUME 品牌与账户服务。

**当前处于初始化与开发阶段，尚未发布可验收安装包。** 桌面主要品牌资产与独立系统身份已接入并通过定向检查，源码构建已通过。移动端仍在待验收范围内。现有代码不代表所有云服务已部署或接入完成；逐项进度见 [验收清单](docs/olume/ACCEPTANCE.md)。

- [官网](https://olume.ai) · [中国大陆站](https://olume.cn)
- [实施计划](docs/olume/PLAN.md) · [版本记录](CHANGELOG.md)
- [下一阶段：服务、功能与数据迁移](docs/olume/NEXT-PHASE.md)
- [开发环境](docs/dev-rules/environment-setup.md) · [仓库地图](docs/dev-rules/repo-map.md)

桌面头像库沿用旧版 OLume 的 30 款头像，内置伙伴模板同步使用；新增商务、政务、科技三款本地背景。个人资料增加头像库入口，真实云端保存仍待账户服务联调。素材来源、兼容边界见 [视觉资产](docs/olume/VISUAL-ASSETS.md)。

**TapDB 统计长期禁用。** 桌面启动不加载统计入口，桌面/移动端保留的入口也会直接返回；用户开关、环境变量或项目配置不能恢复采集。SDK 与原实现保留，便于后续合并；长期规则见 [AGENTS.md](AGENTS.md)。这条约束不影响必要的登录、模型或业务服务请求。

## 开发

使用 `.nvmrc` 锁定的 Node.js 22.22.3 和 `packageManager` 锁定的 pnpm 10.33.2。依赖保留锁文件版本；开发前阅读 [AGENTS.md](AGENTS.md)。

```sh
pnpm install --frozen-lockfile
pnpm --filter desktop typecheck
pnpm build:bundles # 仅源码构建，不启动应用或执行打包发布钩子
```

不要使用旧 OLume 的 Bun 安装流程覆盖本仓依赖。真实桌面启动、打包安装验收按维护者批准的验证范围进行。

构建与分层验证、原生模块 ABI 注意事项见 [构建验证](docs/olume/BUILD-VALIDATION.md)。

## 服务边界

客户端 → OLUME 账户与通道服务 → 网关适配器 → New API / One API。中国大陆与 Global 账户池维持隔离；尚未配置的社交入口和云能力不会以虚构地址代替。

独立服务位于 `apps/account-service`，当前支持已有通道账户授权、会话管理与推理代理；实现与测试不等于已部署。运行约束、模型目录及待完善能力见 [账户服务说明](docs/olume/ACCOUNT-SERVICE.md)。

## 开源说明

基于 [Cindy](https://github.com/makecindy/cindy)（Apache-2.0）。保留 [LICENSE](LICENSE)、[NOTICE](NOTICE) 与第三方声明；锁定来源及改动记录见 [源码基线](docs/upstream-parity/BASELINE.md)。
