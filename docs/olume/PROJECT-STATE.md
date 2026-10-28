# 临时演示分支状态

日期：2026-10-28（Asia/Shanghai）；分支 `codex/olume-demo-cloud`，起点 0.0.7 / `390e92f0c793091780f4475128237a8fd1e0653d`。目标：2026-10-29 OLUME 桌面与维护者已有 Cindy 手机 App 演示。

实际目录 `/Users/horacejett/Documents/OLume-next-demo-cloud` 是原生 Git worktree，不是 Codex managed worktree。聊天默认 cwd 仍可能为旧仓，必须显式传工作目录。旧仓只读；主仓与其他分支不改。完整授权见 [交接正本](DEMO-HANDOFF-2026-10-28.md)，历史评估里的“只评估/必须自有云”由这次分支例外取代；主线台账不在本分支维护。

## 已实施候选（当前根/desktop 0.0.12）

- 0.0.12：安装包补齐全部 Agent 内核，修复首次启动环境初始化失败；30 项回归、签名后内核执行与全新数据目录 GUI 启动通过。新版 DMG 已保存下载目录，本机应用已升级；旧应用有本机备份，未清除用户数据。0.0.11 DMG 停用，完整记录见 [演示验收](DEMO-ACCEPTANCE.md)。

- 0.0.11：加载与登录共用旧版浅色圆环，图标缩至原显示尺寸的 2/3；素材与验证记录见 [视觉素材](VISUAL-ASSETS.md#加载与登录图标00112026-10-28)。
- 2026-10-29 已交付 0.0.11 中国大陆版 ARM64 DMG，源码 `e17dcf838500c82af8f5225c16c26dcee531f804`；位于本工作树 `apps/desktop/release/artifacts/cn/0.0.11/darwin-arm64/`，另复制到下载目录。ad-hoc 签名、未公证；仅数据库 smoke 通过，完整首次启动失败，已由 0.0.12 修复，完整记录见 [演示验收](DEMO-ACCEPTANCE.md)。

- 0.0.8：固定两区业务清单、正常登录回调与条款；复用成熟 Device Link/屏幕远控链。
- 永久 TapDB 禁用保持；新增应用更新/热更硬禁，官方 IM、心跳、反馈不恢复。
- 演示入口强制同区独立命名 profile、isolated-auth、新设备 ID、`OLUME Demo PC` 设备名及被动调度；拒绝共享 profile/CDN 等额外参数，清除继承的模型密钥/端点/profile 环境覆写。
- 29 个桌面源码构建目标通过。类型、测试与 UI 证据见 [验收记录](DEMO-ACCEPTANCE.md)，代码来源及差异见 [矩阵](../upstream-parity/DEMO-CLOUD-2026-10-28.md)。

## 集中验收前准备

```bash
cd /Users/horacejett/Documents/OLume-next-demo-cloud
export PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH
# 维护者确认本次实机验收后，选择与手机相同的一个区域：
pnpm demo:desktop --region=cn
# 或 pnpm demo:desktop --region=global
```

启动器成功必须输出 `DESKTOP_DEV_VERDICT=ready`。数据目录沿用系统 Application Support 下 `OLUMENextCN-dev2-olume-demo-20261029`（cn）或 `OLUMENext-dev2-olume-demo-20261029`（global）；凭据不进入源码目录。此命令可重复使用同一演示 profile；`--isolated-auth` 仅清本沙箱 Codex 授权，不清云账号登录态。现成手机与桌面必须同区同账号。不要打开其他旧工作区、接管主力电脑或绑定正在使用的 IM。

## 当前验收结论

维护者已确认手机发现、画面、点击、输入、重连和退出正常；伙伴合成附件与回复跨端可见。手机范围到此结束，不再要求维护者配合。

桌面已实测：云模型回复、停止后继续、伙伴资料与附件、仅演示伙伴参与的云群聊、技能详情、插件目录与隔离安装、余额/套餐/用量历史、内置云图像生成及预览。实际调用已获授权；没有充值或订阅。完整 27 项结果及限制见 [整体验收](DEMO-CLOUD-VALIDATION.md)。

0.0.10 修复空 heartbeat/CDN 无效请求和可控界面的默认品牌残留。旧 Art 生成入口对当前云图像协议不兼容，保留校验并停用本轮安装的 Art；内置媒体路径成功。TTS 无可用模型，视频无报价，ASR 缺麦克风授权，新的第三方 OAuth/跨账号授权未执行；不能声称所有云功能全量通过。

登录与设备身份恢复已验证；首次桌面退出原因未确认，不能推断崩溃或用户退出。截图/账号资料保留在本机忽略目录，不提交 Git。来源仍为锁定上游 commit，不升级依赖。

本批最终验证：96 项定向回归、desktop 类型、10 项文档合同、16 项双主题 UI 检查通过；标准 demo 入口恢复到 0.0.10 / ready，登录与云历史保留。
