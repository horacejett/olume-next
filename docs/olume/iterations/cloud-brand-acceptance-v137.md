# OLUME 正式端到端核验

比较基线为上游正式版 `v0.1.137`，commit `2bd4acad80376fd06e33b0b6fd12efe7733042bb`，Apache-2.0，许可证 blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。上游 main 为 `a2ecfc269f99992f862f071d952620bddef23dda`，仅用于核对身份。正式桌面、云及 H5 按实际入口、合同、开关和证据逐项核验。需要跨端联合发布的事项以两端真实构建为准。 [上游固定源码](https://github.com/makecindy/cindy/tree/2bd4acad80376fd06e33b0b6fd12efe7733042bb)

## 本轮定位与修复

- **BOT 注册一条失败中断整轮。** [桌面注册](../../../apps/desktop/src/main/maker-ipc/chatServer.ts) 原本让单条云端注册拒绝中断后续主力登记。现仅隔离单档案参数错误与已停用记录，账号、限流及连接失败仍终止本轮。云名称上限由 160 对齐桌面的 200。两端使用合成设备和帐号验收。现场同账号同步失败的唯一原因仍未确定。 [云候选](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/upstream-parity/cloud-acceptance-v137.md)
- **移动网页白屏。** H5 0.1.17 用实际 Expo Web 产物复验首次连接、未授权、离线、直开设备详情、刷新、移除设备、503 后重试和 BOT 会话。390×844 Chromium 未复现用户现场白屏。已确认独立的发布竞态，0.1.15 到 0.1.16 有 11 个旧 JS 哈希从当前根消失，跨版本保持打开的标签加载旧分块可获 404。下一步针对两份构建切换验证重载恢复和兼容资源。H5 的实时变更订阅为空，不能承诺在线 BOT 自动刷新或跨账号协作。 [H5 证据与入口](https://github.com/horacejett/olume-mobile/blob/76683893a3d9e7e63541f6a8380a62c701067d9b/docs/MOBILE-PARITY.md#0117-h5-正式构建与-bot-同步边界)
- **品牌进入运行产物。** 插件附带 Skill、学习命令、Codex 私有链接、模型/IM/语音和权限提示改用 OLUME。市场新版请求头与云端新对象采用 OLUME 标识，历史请求和对象仍可读。H5 0.1.16 的公开脚本打入 36 类上游服务地址和镜像；0.1.17 在构建源排除原始清单，50 项实际文本资产通过出站域名检查，隔离 Chromium 录得 0 次跨源请求。H5 仍有 `.invalid` 兼容占位名称、测试样例链接和覆盖后使用的旧素材路径。上游署名、第三方真实发行者和旧协议输入未改。 [H5 构建验收](https://github.com/horacejett/olume-mobile/blob/76683893a3d9e7e63541f6a8380a62c701067d9b/docs/HTTPS-H5-AUTH.md#构建产物域名验收)

## 正式路径逐项状态

| 能力 | 已有证据 | 缺项与复验 |
| --- | --- | --- |
| 同账号两台桌面看 BOT | 云目录可向同账号另一设备返回 actor。桌面以主力电脑显示远程或离线项。主动接管且云档案完整时，在接管机创建本地实体。 [显示](../../../apps/desktop/src/renderer/features/bots/companionCloudPresentation.ts) · [接管](../../../apps/desktop/src/main/companion-cloud/runtime.ts) | 同一候选用 A、B 复验新建、改名、离线、恢复、接管、再次登录。国际独立随包端点为空。 |
| BOT 档案和会话 | 已有姓名头像、简介、人格、系统提示、单文件记忆、`SKILL.md`、待办、例行定义、部分工作台、可见会话及合规附件。 [档案](../../../apps/desktop/src/main/companion-cloud/host.ts) · [会话投影](../../../apps/desktop/src/main/companion-cloud/mirror.ts) | 缺 v137 `companion.capabilities.v1`、Skill 附件、V2 项目规则与自动化及 `companionStore`。当前小资料走 60 KiB preferences，大资料可跳过，完整接管可拒绝。逐项验证写入、断线回退、冲突和授权。 [上游上传](https://github.com/makecindy/cindy/blob/2bd4acad80376fd06e33b0b6fd12efe7733042bb/apps/desktop/src/main/companion-cloud/uploader.ts) |
| H5 和跨用户协作 | H5 可读取授权在线桌面、BOT 目录和部分会话。云群及共享任务已有合成访问隔离。 | H5 缺实时订阅及跨账号实际协作验收。群需双账号验证加入、撤权、两台主力不同时在线和附件可达。 |
| 登录、模型、资料、账单 | 云 0.1.42 有国内独立云与国际 New API 模型通道专用账号证据。桌面官方余额独立于支付。 | 国际独立随包登录和业务端点仍空。注册、找回、MFA、账号删除、自定义账户头像、账单支付须独立验收。 [国内清单](../../../config/endpoint.json) · [国际清单](../../../config/endpoint.global.json) |
| SkillHub 与插件市场 | 个人市场目录、实际下载、小包投稿及审核已有历史证据。新旧市場合同通过本地回归。 | 新版双端先云后桌面。实际安装包复核浏览、下载、审核撤回、大包、组织发布及跨区。 |
| 群/插件短链、自动化 Webhook、AgentNet | 已有长邀请、供应商分享、共享任务及旧 DeviceLink/TURN。 | v137 的短链、自动化 Webhook、AgentNet 正式端点与宿主缺失。核对上游消费者和公开 relay 源码后逐项接。 [上游端点](https://github.com/makecindy/cindy/blob/2bd4acad80376fd06e33b0b6fd12efe7733042bb/config/endpoint.json) |
| 文件、群附件与弱网 | 云端有设备中继预签名文件和群媒体对象两条路径。 | 缺 v137 新直传消费者、双账号现场上传重试和撤权。H5 文件能力另验。 |
| 语音、OAuth、官方 IM | 云语音与 OAuth 有可选服务和授权门。用户自配 IM 为独立能力。 | 正式桌面语音/OAuth、Telegram/X/Slack Hook 端点为空，飞书官方中继未接。缺实际平台闭环证据。 |
| 更新、反馈和通知 | 既往签名安装包与回环更新有记录。 | 正式下载更新/CDN、反馈提交、移动 OTA 及 v137 交互通知缺实证或端点。APNs 必须配置对应的 Apple 应用。 |

## 交付状态

桌面与云 TypeScript 检查、桌面两批 1015 与 281 项测试通过，两项桌面条件测试未执行。云定向 159 项和本地真实源码跨端 10 项通过。H5 类型检查、18 项 Node、2 项 Python、实际 Web 产物与隔离浏览器通过。三个候选均未切换生产。新市场版本头的桌面候选须在云 0.1.43 验收后交付。最新旧安装包的系统文件关联仍待重打后实机验收；整套云功能不满足完整对标条件。
