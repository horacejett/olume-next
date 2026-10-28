# 临时演示分支状态

日期：2026-10-28（Asia/Shanghai）；分支 `codex/olume-demo-cloud`，起点 0.0.7 / `390e92f0c793091780f4475128237a8fd1e0653d`。目标：2026-10-29 OLUME 桌面与维护者已有 Cindy 手机 App 演示。

实际目录 `/Users/horacejett/Documents/OLume-next-demo-cloud` 是原生 Git worktree，不是 Codex managed worktree。聊天默认 cwd 仍可能为旧仓，必须显式传工作目录。旧仓只读；主仓与其他分支不改。完整授权见 [交接正本](DEMO-HANDOFF-2026-10-28.md)，历史评估里的“只评估/必须自有云”由这次分支例外取代；主线台账不在本分支维护。

## 已实施候选（当前根/desktop 0.0.9）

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

## 待验收（不宣称已完成）

1. 已确认中国大陆实机联调并进入已登录工作台；重启后登录保留，未提取密码或 token。
2. 同账号控制和远程桌面开关已开启，重启后保留；系统 UI 显示录屏/辅助功能已授权。手机发现并选中 `OLUME Demo PC CN` 仍待确认，目录中的 iPhone 当前离线。
3. 明确模型与费用上限后，使用演示目录创建一个任务，验证流式结果、权限响应、取消、重试。
4. 如演示屏幕：维护者授权录屏与辅助功能；验证实际画面、鼠标/键盘、停止控制。
5. 现场网络断开/恢复和桌面退出/重启后重连；需要跨网时再测手机蜂窝网络 ICE/TURN。
6. 只记录结果和无敏感内容截图。手机 App 自身遥测不受本仓控制；不能称全链路无统计或云端完全隔离。

当前结论：代码候选 `75995d867` 已 DCO 提交并推送。维护者已确认中国大陆实机联调；18:17 独立桌面启动返回 `DESKTOP_DEV_VERDICT=ready`，正常登录后进入工作台。本机 `OLUME Demo PC CN` 在远程连接页显示已连接，控制开关初始为关闭；手机发现、远控授权及画面/输入仍待验证。没有收费调用或修改旧生产。

0.0.9 追加修正本机版本说明硬编码品牌，保留其他设备实际客户端名称。19 项行为测试与单页 Light/Dark 2 项检查通过并目检。初始进程曾退出（原因未确认），按标准 demo 入口恢复后再次 ready；登录、设备身份及控制开关保留。当前没有实际手机画面/输入成功证据。
