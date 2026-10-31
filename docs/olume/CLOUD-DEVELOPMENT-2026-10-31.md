# OLUME 云服务开发交接

维护者 2026-10-31 确认：云能力优先，先本地开发，取得新机器后部署；服务与客户端独立迭代、同步 GitHub、多线并行；发现品牌遗漏同步更新客户端。

## 源码与验证

客户端位于 `/Users/horacejett/Documents/OLume-next`、`codex/olume-foundation`，本轮协调基线 `53ff7082bd52481f3724e633eee6d7cfb0dac713`。服务位于 `/Users/horacejett/Documents/OLume-cloud`、同一私有 GitHub 仓库的 `codex/olume-cloud`，首版 `c47b3a077279cf18fec3f968a356e0d94a04d13b` / 0.1.0，远端 SHA 已核实。服务树只含账户服务、必要协议/模型包与目录工具，独立 package/锁文件/版本/构建，保留来源历史，不能整体 merge 回客户端。两根均保留 LICENSE/NOTICE/DCO。

客户端旧 account-service 保留为来源快照，后续服务变化在服务树维护，内部协议包标识不作展示替换。服务独立安装、根与共享包 typecheck、7 文件 / 119 项账户回归通过。首次提取缺少模型测试引用的目录工具，已补回原版源码/声明后重跑，未排除失败用例。头像测试使用固定客户端提交的 30 图 SHA-256 fixture，无需安装桌面工程。

这些证据不代表设备中继、云伙伴或部署完成。A 正修复真实合成停机演练的问题，B/C 实施新后端，D 客户端候选独立验收。未上线、未读真实凭据或数据、未启动 Electron。

## 并行归属

| 线 / 原会话 | 工作树与分支 | 独占内容 |
| --- | --- | --- |
| A / 下一代 OLUME 在线服务迁移 | `OLume-cloud-worktrees/account`，`codex/cloud-account` | apps/account-service，docs/account-deployment.md；产物、运行/停止/恢复、完整鉴权 |
| B / 旧版 OLUME 数据迁移方案 | `OLume-cloud-worktrees/device-link`，`codex/cloud-device-link` | services/device-link，docs/device-link.md；目录/WS/同 owner 中继/撤销清理 |
| C / 下一代 OLUME 客户端云能力边界 | `OLume-cloud-worktrees/companions`，`codex/cloud-companions` | services/companion-cloud，docs/companion-cloud.md；伙伴/主力机/租约/1:1 聊天/附件 |
| D / 新旧 OLUME 大功能对齐 | `OLume-next-worktrees/feature-parity`，`codex/formal-client-fixes` | 客户端随包内核、原生身份、登录/菜单/设备展示及品牌遗漏 |

目录均在 `/Users/horacejett/Documents/`。A/B/C 是服务初版上的原生 Git 工作树；App 默认 cwd 未变，命令显式使用实际目录。A 选文件迁入现有候选，旧工作树保留。总控独占根版本/CHANGELOG、公共状态、服务锁文件、共享身份和宿主接线，候选检查后串行整合并同步。

## 接线与下一步

1. A 提供 `CloudAuthenticate`：固定 owner、可信 region、会话/设备 ID、JWT 与会话较早到期时间；完整签名、issuer/audience、存储撤销验证，不能仅 decode JWT。
2. B 用此函数验证设备发现、hello 设备绑定、同 owner/region 路由及撤销/到期/重连，按原信封透明转发端点 payload。
3. C 用相同身份完成真实路由和持久化，附件按实际进度列支持范围，未知能力明确拒绝。
4. 总控组合单实例宿主，做真实客户端库与合成 HTTP/WS 集成验证，补部署模板、预检与恢复清单。
5. 新机器到位后核对资源、域名/TLS、网关/存储/TURN、测试账号和具体部署动作，不动旧生产 DNS、账户、密钥、额度和更新源。

手机授权回调仍需验证，目前账户仅有桌面 loopback 证据。画面/输入还涉及 WebRTC、ICE/TURN、系统权限与两端安装，不能把 WS 测试写成手机远控成功。市场、Registry、OAuth broker、语音、支付、推送/日志、存储、更新/OTA 等仍有缺口；TapDB 永久禁用。REA 已核验官方仓库，可作辅助，本批先直接追踪公开客户端合同，未安装或运行。

## 品牌修复边界

D 同步核对登录/加载/菜单/设备展示、图标和随包资源。用户内容、远端自报信息、版权引用和内部协议保留真实语义；正式分支不引入演示云配置。类型、定向行为和适用的 Chromium 组件验证按完整批次执行，不自行启动 Electron。
