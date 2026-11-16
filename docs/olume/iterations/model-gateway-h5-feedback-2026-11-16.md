# 2026-11-16 模型通道和手机网页反馈

| 反馈 | 证据与处理 | 当前范围 |
| --- | --- | --- |
| 官方通道已连接，余额不可用 | 旧设置读取三池账本 `/api/model-access/balance`。`apps/desktop/src/main/billing/index.ts` 接个人账户只读 `/api/olume/balance`，读取绑定账户的 New API 额度及单位。零余额通过针对性测试。 | 云 0.1.39 已上线，专用测试账号公网 HTTP 200，隔离桌面实际刷新显示人民币。 |
| DeepSeek 选项使用拉伸的 OLUME 图标 | `ModelSelector.tsx`、`UnifiedModelRow.tsx` 和 `ScheduleChips.tsx` 区分服务商与模型。通道栏保留方形 OLUME 标记，DeepSeek 使用已有模型品牌映射。 | 候选组件回归；未用新安装包验收。 |
| 官方 DeepSeek V4 Flash 请求返回 422 | 裸 ID 复用现有 `deepseek/deepseek-v4-flash` 协议配置。实际工作台两次复测又出现 `length`，Pi 回执显示实际输入约 12,700 token，输出只有 1 token。云目录仍为 4,096 上下文，而 Pi 使用该值和安全预留计算实际请求预算。修正为 32,768 上下文和 4,096 输出。 | 公网专用账号通过普通、高思考和续轮 API 请求。隔离 0.0.43 桌面从设置刷新模型，再实际发送高思考首轮和续轮，收到正确答案，无 422 或截断。 |
| H5 设备详情白屏，首页看不到 PC BOT | 在 0.1.14 从真实设备管理路由复现缺少原生 `requireNativeViewManager` 导致的页面错误。移动仓 `upstream/pilot/DeviceInformationRoute.web.tsx` 复用设备信息和授权状态，浏览器使用 Web 组件。`scripts/pilot/routes.mjs` 仅为同账号、在线、已授权的电脑开放 BOT 目录和资料读取，继续拒绝该目录的写入。 | 从 H5 首页「BOT」可查看；设备详情可打开及进入任务。真实 PC/手机复验、完整桌面远控另计。 |
| Cindy 隐私政策、用户协议、App 备案号、统计开关 | 移动仓 `upstream/product/apply.py` 清除上游协议入口默认值、移除 App 备案号和统计界面，从初始化函数切断 TapDB、身份和事件上报。自有正式协议地址待核验，入口暂时隐藏。 | `0.1.15 af347e4` 已上线，实际构建通过两层页面点击及外部请求检查。 |

## 验收与接续

- Desktop `pnpm typecheck` 通过；Vitest 的 billing IPC、Pi 官方目录和模型图标三个测试文件共 105 项通过，包含零余额、固定路径、DeepSeek 裸 ID 和通道/模型图标回归。
- H5 `pnpm typecheck`、Expo H5 产物构建、8 项 H5 测试通过。Playwright 对最终产物使用合成已授权设备，验证设备详情显示、首页 BOT 列表，以及设置不出现统计、App 备案号和 Cindy 协议入口。检查 Web JS 不含已知旧备案号、TapDB 标记和上游协议 URL。原生手机包未发布。
- 云 `pnpm --filter @olume/account-service typecheck`，账户 HTTP 等 51 项测试通过；固定 `d857e8c0a805981e5e9355799ec8f937deeff7ed` 用 `pnpm build:release` 生成 152 个载荷。`node apps/account-service/scripts/deployment-smoke.mjs --cloud --release <云39产物> --from-release <云37产物>` 通过 36 类回环合成验收，含旧状态直接升级、SkillHub 审核下载和冷备恢复。已确认远端准确提交。
- H5 独立发布包 `olume-h5-m-0.1.15-af347e4.tar.gz` SHA-256 为 `2ebee6394f426e2ca6a21a9a8addfa05e7187bff641db38d2723832ca3af7f93`。阿里云任务 `t-sz0738zko7pn11c` 激活 m 专用服务，公网三个启动脚本摘要全部一致。专用账号以公网 HTTPS 完成精确登录回跳、实际 WSS 连接合成电脑、设备目录、会话消息和退出撤权。手机尺寸 Playwright 验设置、设备卡片进入详情与刷新、BOT 卡片进入电脑会话，旧产物同一检查复现详情失败。移动仓 `04a2e98` 将点击和外部请求检查纳入可重复回归。
- 另用手机尺寸 Chromium 直接访问公网 `m.olume.cn`，从入口点到 `c.olume.cn` 登录表并用专用账号回跳，连接实际云 WSS 上同账号的合成电脑。点设备卡片、进详情并刷新，从首页点 BOT 卡片进入其会话并读到合成回复。设置未出现上游备案或统计项。通过网页退出确认后，读原会话返回 401。该浏览器链路只请求 `m.olume.cn` 和 `c.olume.cn`。合成电脑及其会话按本轮标识清理。
- 云 0.1.39 已切换，冷备核验、`pending`、`pending-visibility`、H5 和专用账号余额已通过。macOS 归档中多余的 AppleDouble 文件与 SkillHub 载荷漏传曾触发回切，修正后从目标机提前验整包和正反两个审核载荷。 [云发布复盘](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud39-public-balance-2026-11-16.md)
- 本轮在真实桌面首页额外发现「看看 OLUME 自己的源码」提示所带仓库仍指向上游，0.0.44 修正五种语言。`pnpm typecheck` 与 105 项 CLI/图标/余额回归通过。正式安装包、手机真机和完整写入远控分别保留验收位置。

云服务实际采用 `release-portable.tgz`，发布包及激活脚本摘要维护在 [云上线记录](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/cloud39-public-balance-2026-11-16.md)。
