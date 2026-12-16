# 接入建议和发行判断

> 本页保存立项调研时的结论。维护者已确定独立插件方向。当前实现、替代方案和验证范围以[0.1.0 交付记录](delivery.md)为准。

**推荐做独立 Mac 操作插件。** 把「指给我看」「后台协助」和「随时停止」做成用户能区分的操作。OLUME 内置 Computer Use 已能通过 `cua-driver` 查看应用、窗口、控件并执行点击和输入。Freefall 的增量价值是连续语音、画面标注与原生后台操作。首版只验证指定应用的指引，原有 Computer Use 入口保持不变。以下是建议，未实施。

## 两种接入深度

1. **低成本验证**。用 OLUME 自定义 MCP 连接本机 Freefall 的 Streamable HTTP 服务。仅回环地址并启用 Bearer 鉴权，密钥交给 OLUME 已有安全存储。Freefall Mac App 要有活动会话，MCP 服务也要单独可用。仅安装 DMG 不能视为已经启动 MCP。MCP 设置页只接 HTTP/SSE。现有协议有 9 个工具，包含观察、启动、状态、任务列表、动作、指向、判断、停止和模式切换。只适合专用测试环境。直接配置会让当前 Agent 看到强权限工具。
2. **独立插件产品**。中文面板 → OLUME 审核过的工具 → 随包 `.cjs` 工作进程 → 独立的 Mac 助手。可用现有 `json-rpc-stdio` 封装白名单，或以 JS 代理 `mcp-stdio`，不直接把原生可执行程序当入口。先依赖用户自行安装的受信助手，确认其版本、来源和唯一会话。减少工具返回的屏幕信息，避免大图通过单行标准输出。Node 调用参数上限 256 KiB，标准输出单行 1 MiB。禁止首跑下载即执行或复制用户现有的第三方凭据。
3. **一键安装的条件**。可评估把 [FreefallCore 与 FreefallClient](https://github.com/walidboulanouar/freefall/blob/e92774592e0f7502c630040acdf3fe2df6da1872/app/Package.swift#L39-L66) 提取为签名助手。需要确认 Python 规划服务是否保留、额外模型费用和数据发送范围。原版 [Mac DMG](https://github.com/walidboulanouar/freefall/releases/tag/v0.2.0) 为 151,004,886 字节，约 144 MiB，已超过 OLUME Node 插件 128 MiB 压缩上限，且格式不同。另有限制为 256 MiB 展开、2,048 个条目。未测裁剪后的大小。发布页声明该版未用 Apple Developer ID 签名。插件验签不能替代原生签名及公证。只有要求共用 OLUME 的权限引导、跨驱动输入仲裁、全局悬浮层或由宿主证明任务来源时，再由客户端线评估新增入口。

## 正式交付前须解决

- **可见范围**。上游默认全屏，私密模式可限制一个应用。`dry-run` 只保证不注入操作，观察仍可采集画面。`guide` 不点击也不等于不读屏。使用外部模型可能发送画面、控件文本、任务、语音或安全判断材料。先展示目标应用和接收方，确认后才采集。无法证明目标、进程重启或丢失焦点时停止。不得用 `observe` 作无感探活。上游返回的观察数据没有客户端身份和捕获范围，单靠原 MCP 不能证明私密模式。
- **所有权**。原 MCP 在一个会话上共享状态，`stop` 没有任务 ID，多个客户端连接时拒绝。仅在 Mac 本地明确启动、独立绑定一个助手会话。远程 IM、手机或自动化任务默认不开放。插件停用、取消、用户接管、掉线时停止自己的任务并核验，不干扰用户从 Freefall 自行发起的任务。无法保证归属时只允许合成验证。
- **权限和中文**。按需申请[屏幕录制](https://support.apple.com/guide/mac-help/control-access-to-screen-and-system-audio-recording-mchld6aa7d23/mac)和[辅助功能](https://support.apple.com/guide/mac-help/allow-accessibility-apps-to-access-your-mac-mh43185/mac)，接管需实测输入监控和急停。语音另需麦克风及对应转写配置。平台允许用户关闭上游部分确认，不把它当作 OLUME 强制授权。发送、删除、付款和敏感输入首版不开放。中文语音支持语言选择，快捷指令和中文风险判断需分开验收。
- **回退**。断开本机专用服务、关闭插件即可恢复原入口。保留独立 Freefall 安装和历史。没有新旧数据迁移。不得自动切换到全屏、系统控制或另一套执行器。
