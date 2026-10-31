# OLUME 云服务开发交接

维护者 2026-10-31 确认：云能力优先，先本地开发，取得新机器后部署；服务与客户端独立迭代、同步 GitHub、多线并行；发现品牌遗漏同步更新客户端。

## 源码与验证

客户端位于 `/Users/horacejett/Documents/OLume-next`、`codex/olume-foundation`；桌面 0.0.15 品牌与首次启动批次已合入，根0.0.30 `a868fcadc` 已核实远端。本次根0.0.31仅更新云服务交付台账，不改客户端端点。

服务位于 `/Users/horacejett/Documents/OLume-cloud`，同一私有 GitHub 仓库的 **`codex/olume-cloud@b16c5c44cfd2536aa239979b0025be2ce17764dd` / 0.1.2**，远端精确SHA已核实。服务树独立package、锁文件、版本和构建，没有客户端/移动工程；保留来源历史，不能整体merge回客户端。客户端旧account-service只作来源快照。

A/B/C首批均已集成：账户0.0.10包含共享鉴权/设备原子撤销与产物；Device Link有目录、同owner/region中继和重连；伙伴支持文本直接房间、当前设备主力接管、执行租约、镜像与历史。统一宿主使用同一身份库和端口，并具备构造失败与停机清理。详见服务分支 [集成验收](https://github.com/horacejett/olume-next/blob/b16c5c44cfd2536aa239979b0025be2ce17764dd/docs/INTEGRATION.md)。

根/服务/协议 typecheck 全通过，13文件174项通过（含固定真实客户端函数互操作），真实独立Node产物smoke通过，覆盖PKCE、WS登录/注销、HTTP模块分派、SSE取消、重启和未鉴权连接停机。测试仅使用loopback、合成身份/文件、假网关，不联系生产。

已生成 **`/Users/horacejett/Documents/OLume-cloud-releases/0.1.2-b16c5c44c`**，`release.json` 标记 sourceCommit为上述SHA、sourceDirty=false、Node22，50个文件散列全部复核，含依赖许可证且无node_modules。源码WIP的smoke已通过；最终干净产物另完成构建/散列检查，未把WIP运行日志篡写为最终SHA实测。服务器拿到后须在目标环境复验。

这仍不是完整自有云：附件/头像对象、伙伴账户资料同步、指定远端主力/群聊、手机授权/远控、TURN及其他云服务未完成；Linux/反代/TLS、全服务恢复和生产尚未验。账户backup/restore仅覆盖账户密文。未启动Electron或手机，正式未切端点，旧生产保持原状。

## 并行归属

| 线 / 原会话 | 工作树与分支 | 独占内容 |
| --- | --- | --- |
| A / 下一代 OLUME 在线服务迁移 | `OLume-cloud-worktrees/account`，`codex/cloud-account` | apps/account-service，docs/account-deployment.md；产物、运行/停止/恢复、完整鉴权 |
| B / 旧版 OLUME 数据迁移方案 | `OLume-cloud-worktrees/device-link`，`codex/cloud-device-link` | services/device-link，docs/device-link.md；目录/WS/同 owner 中继/撤销清理 |
| C / 下一代 OLUME 客户端云能力边界 | `OLume-cloud-worktrees/companions`，`codex/cloud-companions` | services/companion-cloud，docs/companion-cloud.md；伙伴/主力机/租约/1:1 聊天/附件 |
| D / 新旧 OLUME 大功能对齐 | `OLume-next-worktrees/feature-parity`，`codex/formal-client-fixes` | 客户端随包内核、原生身份、登录/菜单/设备展示及品牌遗漏 |

目录均在 `/Users/horacejett/Documents/`。A/B/C 是服务初版上的原生 Git 工作树；App 默认 cwd 未变，命令显式使用实际目录。A 选文件迁入现有候选，旧工作树保留。总控独占根版本/CHANGELOG、公共状态、服务锁文件、共享身份和宿主接线，候选检查后串行整合并同步。

## 接线与下一步

1. A/B/C首批接线、统一身份验证、部署候选和D品牌批次已完成。下一次恢复先核对本文件、服务分支 docs/PROJECT-STATE.md、Git与会话状态，不再重复首批开发。
2. 优先补伙伴附件/头像对象与账户资料同步，沿真实消费者验证权限、重试和恢复；随后补远端主力的可信设备目录资格。
3. 手机授权回跳、自有手机配置、WebRTC/ICE/TURN、系统权限分别核验；协议函数测试不能写成真实手机远控成功。
4. 新机器到位后核对独立区域、域名/TLS、数据卷、密钥/网关、测试账号、容量和回退路径，按服务deploy/README.md执行具体部署；不动旧生产DNS、账户、密钥、额度和更新源。
5. 市场、Registry、OAuth broker、语音、支付、推送/日志、存储、更新/OTA等逐项独立交付；TapDB永久禁用。REA已核验官方仓库，此批直接追踪公开客户端合同，未安装或运行，不声称取得私有服务端源码。

## 品牌修复边界

D 已完成本轮登录/加载/菜单/设备展示、内置模型标志和随包资源修复，正式桌面 typecheck 通过，专项494项通过、1项原有Pi在线smoke跳过，80个Chromium组合通过；具体命令、旧资产来源和未验证项见 [R03](iterations/formal-client-fixes.md)。全仓及移动品牌审计仍非全部关闭。用户内容、远端自报信息、版权引用和内部协议保留真实语义；正式分支不引入演示云配置。类型、定向行为和适用的 Chromium 组件验证按完整批次执行，不自行启动 Electron。
