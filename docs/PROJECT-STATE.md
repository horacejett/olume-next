# 云服务状态

**2026-11-02当前执行**：持续云对齐与新阿里云部署已授权。最新正式v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`已锁定；设备协议与独立relay已直接引入，不能等同整应用已升级。新Ubuntu的c.olume.cn已启用独立账户/设备/伙伴宿主，olume-admin管理、olume运行；TLS/续期、实际发布包 Linux smoke、HTTPS账户与WSS验证通过。引导sudo收窄与全数据恢复仍待完成。持续heartbeat olume每30分钟接续；批次验收提交不是停点。

最后核验：2026-11-02。当前源码 **0.1.6**，账户包 **0.0.14**；已部署 **0.1.5 @e9f1b6d8e**，独立分支 `codex/olume-cloud`。客户端位于 `codex/olume-foundation`，不互相整体 merge，不共享发布版本。

本批正本：[11月2日集成验收](INTEGRATION-2026-11-02.md)、[新服务器执行记录](alicloud-deployment-2026-11-02.md)。移动认证、账户资料、伙伴对象和可信主力资格已接线；HTTPS账户canary覆盖真实PKCE、独立密码、资料、refresh/logout、模型明确503，以及Nginx WSS和设备撤销。临时device清理完成，没有Electron/手机UI或真实模型验收。

0.1.6 增量：A `ca83a7dbc` → `48be2cc69` 可信回环反代来源，统一runtime已接线；B `9a8d0863d` → `dd0a2e667` 独立8443模板；C `09b170e2` → `860f986eb` Range/HEAD/ETag/取消、原头像发布入口及保守回收。新批最终检查/部署结果在验收记录追加。A继续全数据冷备份，B继续TURN，C继续群聊，D继续手机入口与自有域名。

新增 v121 设备协议与测试证据见 [源码映射](upstream-device-link-2026-11-02.md)。clean 0.1.5已在新Ubuntu逐文件验散列、独立smoke并实际启用，服务重启后健康恢复；后续源码不能借用它的部署证据。

## 0.1.2 历史完成与证据（本轮增量见上述正本）

| 线 | 已集成 | 仍需推进 |
| --- | --- | --- |
| A 账户 | 独立密码/PKCE/会话、网关绑定、模型代理、预设头像、独立构建/运维 CLI、共享鉴权及设备原子撤销 | 手机登录完整入口、公共注册/找回/MFA、生产网关联调 |
| B 设备 | 目录、WebSocket、presence、同 owner 中继、分片/重连与移除设备撤销 | TURN/WebRTC、跨 owner 分享/APNs、手机实际远控 |
| C 伙伴 | 资料 JSON、当前设备主力 CAS、文本直接房间、镜像/历史、租约/取消和 WS 回放 | 附件/头像对象、账户资料同步、指定远端主力、群聊 |
| 总控 | 同端口统一宿主、根实例锁、构造失败和停机清理、Node 22 独立产物/部署模板 | 新服务器的 TLS/反代、卷耐久性/容量、防护与全数据恢复验收 |

根及所有服务/协议 typecheck 通过；13 文件 / 174 项通过，设置 `OLUME_CLIENT_SOURCE` 执行真实客户端函数的互操作项。独立发布产物子进程 smoke 通过，包含真实编译 bundle 中的设备 hello、伙伴 auth、注销、未鉴权连接停机及大于账户正文阈值的模块路由。完整命令、映射、保留差异见 [集成验收](INTEGRATION.md)。没有把合成模型执行或协议函数调用写成真实手机/桌面验证。

客户端同期已合入桌面 0.0.15 的品牌/首次启动批次，根 0.0.30 `a868fcadc7b739cda1716daca9d88f46e75f497f` 已核实 GitHub；客户端端点和旧版生产未切换。

## 下一步优先顺序

1. 完成0.1.6类型/行为/发布包验收，再部署可信代理与Range；按新实例实际证据更新客户端端点。保留avatarRetention默认retain。
2. 继续手机原入口、TURN、群聊及完整冷备恢复；协议互操作不是手机可用证明。8443独立证书relay必须由真实主人初始化，不能留合成owner作为正式身份。
3. 收窄新机引导sudo、验证全数据恢复/回退和容量；新机器上线不授予旧生产切流权限。
4. 公共 Registry、技能/插件市场、托管语音、OAuth broker、账单支付、IM 桥、更新/OTA 等逐项单独实施。用户自配服务不等于缺失自有后端；TapDB 永久不开发。

A/B/C 对应工作树 `../OLume-cloud-worktrees/account`、`device-link`、`companions`，当前分支 `codex/cloud-mobile-auth` / `codex/cloud-upstream-relay` / `codex/cloud-media-parity`。首批由总控串行 cherry-pick，不用整体 merge。后续恢复先核对实际 HEAD、工作区与专项是否还在运行。

## 来源与历史

基线由正式客户端 `53ff7082bd52481f3724e633eee6d7cfb0dac713` 提取，来源和许可证见 [SOURCES](SOURCES.md)。0.1.0 `c47b3a077`：账户及4个协议/模型包，安装/类型和119项测试通过；0.1.1 `0954f9d47`：同基线增加原版 DeviceLinkClient 以验证互操作。后续A/B/C提交和当前集成见验收记录；历史统计不代替当前结果。
