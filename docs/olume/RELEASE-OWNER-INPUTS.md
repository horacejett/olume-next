# 正式发布需要维护者提供的输入

2026-11-15 实查。已有独立云试验账号、国内与国际 New API 端点、Developer ID 证书及阿里云受限 SSH。配置迁移研发只需源码和合成数据。密码、私钥和真实旧数据保留在各自可信环境。

| 需要的输入或动作 | 具体形式 | 接到后由工程侧完成 |
| --- | --- | --- |
| 国内新版云维护时间 | 北京时间起止，例如 `11 月 16 日 00:30–01:00，仅 c.olume.cn`。`c.olume.cn` 是下一代当前服务，窗口中会重启，旧 OLUME 的服务和更新源保留 | 核对线上版本、当前配置和冷备；演练独立恢复，先让云35沿用现有模式，再验登录、设备、对象和群。现有 SSH 能创建并校验冷备、启停和激活固定发布、试验反代重载 |
| 阿里云管理员操作 | 线上实际服务使用 `/etc/olume-cloud/cloud.env`，现有受限 SSH 无权改。到维护窗口时，在新服务器管理员控制台执行工程侧核对过 SHA-256 的配置和安装命令，或提供当时可用的管理员控制台会话 | 按当前既有配置制备具体差异，启用时逐项核验，保留一份恢复配置。先独立试用入口验证指定账号。公开账户旧站兼容和推理是实例级开关，对 `c.olume.cn` 应用前核对影响。旧 API 账号和额度已经用于授权试验，可继续沿用 |
| 国内 H5 域名 | 在 `olume.cn` 权威 DNS 增加 `h5` CNAME 指向 `c.olume.cn.`，或明确委托只改这一条记录。该子域实查未解析 | 校验 DNS、申请单独证书，应用固定版本的独立站点和精确回跳，实测手机/同账号桌面。现有证书的 `c.olume.cn` 保留 |
| Apple 公证 | 回复构建 Mac 已有的 `notarytool` 钥匙串 profile 名。未配置时，按 Apple 文档在同一台 Mac 创建，例如命名 `OLUME`，完毕只回复名称。Team ID `VJJ8TCBAJV`，本机已有 Developer ID 证书 | 核验 profile，正式包功能验收后签名、公证、装订并检查 Gatekeeper。 [Apple 公证文档](https://developer.apple.com/documentation/security/customizing-the-notarization-workflow) |
| 正式发行地区与下载地址 | 回复 `国内先发` 或 `国内+国际同发`，以及新版独立下载/更新地址。国际同发还需确定国际部署目标与 IP、端点域名（候选 `c.olume.ai` 和 `h5.olume.ai` 当前均未解析）。若选 OSS，私下配置新版专属 bucket、区域、前缀与写入授权 | 按确认范围准备一套真实端点、安装包与更新源，核对公开下载和旧服务隔离。本地签名 DMG 可在发行存储准备前完成。国际 H5 仍需单独实现地区支持与验收 |

工程侧持续推进的路径、已有验收、暂存归档和旧版影响详见 [正式产品验收](FORMAL-RELEASE-ACCEPTANCE.md)及[新版云计划](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud35-domestic-canary-2026-11-15.md)。
