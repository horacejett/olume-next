# 2026-11-16 模型通道和手机网页反馈

| 反馈 | 证据与处理 | 当前范围 |
| --- | --- | --- |
| 官方通道已连接，余额不可用 | 旧设置读取三池账本 `/api/model-access/balance`；自有云未部署这套账本。`apps/desktop/src/main/billing/index.ts` 改为个人账户只读 `/api/olume/balance`，服务端读取已绑定账户的 New API 额度及对应公开单位规则。旧账本权限保持独立，金额为 0 仍正常展示。 | 桌面 0.0.43、云 0.1.39 候选；公网账户金额未复验。 |
| DeepSeek 选项使用拉伸的 OLUME 图标 | `ModelSelector.tsx`、`UnifiedModelRow.tsx` 和 `ScheduleChips.tsx` 区分服务商与模型。通道栏保留方形 OLUME 标记，DeepSeek 使用已有模型品牌映射。 | 候选组件回归；未用新安装包验收。 |
| 官方 DeepSeek V4 Flash 请求返回 422 | 桌面日志证实版本旧请求的外层 `INFERENCE_FAILED`，未取得该次上游具体错误。`pi-gateway-model-catalog.ts` 给云目录实际返回的裸 ID 复用现有 `deepseek/deepseek-v4-flash` 协议配置，保持精确模型 ID、模型能力及思考开关。 | 已检验裸 ID 与已有配置的协议选型一致，需重新验证实际账号的流式请求、含思考历史的下一轮。 |
| H5 设备详情白屏，首页看不到 PC BOT | 在 0.1.14 从真实设备管理路由复现缺少原生 `requireNativeViewManager` 导致的页面错误。移动仓 `upstream/pilot/DeviceInformationRoute.web.tsx` 复用设备信息和授权状态，浏览器使用 Web 组件。`scripts/pilot/routes.mjs` 仅为同账号、在线、已授权的电脑开放 BOT 目录和资料读取，继续拒绝该目录的写入。 | 从 H5 首页「BOT」可查看；设备详情可打开及进入任务。真实 PC/手机复验、完整桌面远控另计。 |
| Cindy 隐私政策、用户协议、App 备案号、统计开关 | 移动仓 `upstream/product/apply.py` 清除上游协议入口默认值、移除 App 备案号和统计界面，从初始化函数切断 TapDB、身份和事件上报。未核验自有正式协议地址前隐藏两条入口；网站备案如需展示只使用已核验的 OLUME 网站信息。 | `0.1.15 af347e4` 候选已验证，线上旧版不会因推送源码自动改变。 |

## 验收与接续

- Desktop `pnpm typecheck` 通过；Vitest 的 billing IPC、Pi 官方目录和模型图标三个测试文件共 105 项通过，包含零余额、固定路径、DeepSeek 裸 ID 和通道/模型图标回归。
- H5 `pnpm typecheck`、Expo H5 产物构建、8 项 H5 测试通过。Playwright 对最终产物使用合成已授权设备，验证设备详情显示、首页 BOT 列表，以及设置不出现统计、App 备案号和 Cindy 协议入口。检查 Web JS 不含已知旧备案号、TapDB 标记和上游协议 URL。原生手机包未发布。
- 云 `pnpm --filter @olume/account-service typecheck`，账户 HTTP 等 51 项测试通过；固定 `d857e8c0a805981e5e9355799ec8f937deeff7ed` 用 `pnpm build:release` 生成 152 个载荷。`node apps/account-service/scripts/deployment-smoke.mjs --cloud --release <云39产物> --from-release <云37产物>` 通过 36 类回环合成验收，含旧状态直接升级、SkillHub 审核下载和冷备恢复。已确认远端准确提交。
- H5 独立发布包 `olume-h5-m-0.1.15-af347e4.tar.gz` 已上传并预检；包 SHA-256 为 `2ebee6394f426e2ca6a21a9a8addfa05e7187bff641db38d2723832ca3af7f93`。恢复阿里云管理员会话后激活 m 的专用服务；先后比较公网启动脚本摘要、匿名会话和设备/BOT 页面，异常恢复上一独立 drop-in。公网当前仍为 H5 0.1.14；旧 H5、新云及旧 New API 均未因本轮 H5 暂存改变。
- 云仍为 `0.1.37-8ae6f561`。新包和正反两份针对固定版本的 SkillHub 批准脚本已上传到新机 `/home/olume-admin/cloud39-d857e8c0-stage/`，远端散列一致。用原有管理通道安装候选并复核 manifest；重启前做并校验冷备，串行切换并恢复匹配的审核批准。然后验 `pending`、`pending-visibility`、两个 H5 回跳、自有余额；失败时复用固定云37与对应批准回退。桌面实际账号金额、刷新和 DeepSeek 思考续轮都通过后再产出候选安装包。

| 云 0.1.39 暂存文件 | SHA-256 |
| --- | --- |
| `release.tgz` | `4486591a25b34639739e44ddf0ca29519bbbd6b6e6f871dfa6a66e6245e0c70b` |
| `approve-cloud39.sh` | `a9614ec343732c558cf52de5819d72593568b9978bcf7c47dadd9d484c9739a6` |
| `restore-cloud37-approval.sh` | `ae49e7e344b0fba91d139c7b1ca7c1d9fb660ff0f9baad28fbb1d9c8a212da22` |
