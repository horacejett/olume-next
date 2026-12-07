# 独立 BOT 的 SQLite 切换与回退

本流程从已验收的独立 JSON worker 开始。首次从账户宿主拆出 BOT 仍走独立的登录与 WebSocket 连续性验收。SQLite 操作只管理 `olume-bot.service`、它的发布指针、环境文件和存储目录。原账户和模型继续提供服务，Nginx 仍指向既有 BOT 入口。切换期间 BOT 暂时不可用。 [首次拆分](bot-worker-isolation-2026-12-07.md)

## 固定材料与入口

- 编排器从精确新发布和上一阶段已部署的独立 BOT 安装材料生成。工作包包含固定的旧管理脚本、旧清单及新 worker、SQLite 工具的摘要。实际执行前核验旧安装目录、现役 unit、Nginx 独立路由和当前发布身份。新包的 BOT 入口和迁移入口均按发布清单核验。 [编排器](../deploy/alicloud/prepare-bot-worker-install.py)
- 使用 `prepare-bot-worker-install.py sqlite-transition <新发布目录> <已部署拆分材料目录> <输出目录>` 生成第二阶段。恢复包使用与实际账户发布一致的版本目录名。 [恢复包生成](cloud-self-recovery-2026-12-07.md#生成与新账户发布对应的恢复包)
- 管理者将校验过的根私有材料置于 `/root/olume-bot-sqlite-<新版本>`，使用隔离 Python 运行该目录下固定安装器的 `apply` 或 `rollback`。操作持有现用生命周期锁，两个方向分别记录进度，另一个版本无法接管已暂停的事务。 [安装器](../deploy/alicloud/install-bot-sqlite.py.template)
- 切换时先禁止 BOT 自动启动并停写，在同卷复制 BOT 完整树。使用新版离线 CLI 建两份 SQLite 库、检查数据与文件所有者，再把原 JSON 树归档并替换为经验证的副本。最后更新 BOT 发布与存储配置并以实际 BOT 端点复核就绪。启动失败可重跑同一动作。
- 回退时复制并验证当前最新 SQLite 树，用离线 CLI 导出最新 JSON，再切回旧 worker。旧 JSON 和本次最新 SQLite 树均保留于 root 私有目录。执行中断后通过持久 systemd 停写门禁保护目录，使用同一安装器、同一动作继续；两个版本的归档各自保留。需要足够空间容纳完整副本，归档只用于本机版本回退。验收加密冷备和异机恢复仍按全云发布流程处理。

## 隔离 Ubuntu 实测

- 完整 TypeScript 检查及 17 项部署测试通过。已部署前序 `0.1.47-1b19af8c8` 工作进程和候选 `0.1.49-cd985f5c5` 使用真实 Ubuntu、systemd、Nginx、HTTPS。阶段包的摘要 `f9c2161679ecf2298dc18830c98d9939c73fef0d97d9d695853a92a13e62d7dc`，固定安装器摘要 `49f64d5826e16fff10206490168d53ff5e5d93b0b2f0d10004806f7126d250c1`。
- 人工注入首次数据目录重命名之后的进程中断。真实 systemd 拒绝提前启用 BOT。随后只重跑原安装器完成切换。SQLite worker 合成写入后执行 SIGKILL，重启可读，继续写入并成功封存媒体。两次执行回退均通过，旧 worker 可读切换前及 SQLite 两次写入的文字和媒体全部字节，PKCE 登录、已鉴权 WebSocket 和回退后的新增写入通过。复制的合成环境中，账户、模型进程与 Nginx 文件摘要保持。
- 从回退前保留的两份 SQLite 和七件媒体做独立合成加密冷恢复。新版本 181 个发布文件全部按清单校验。备份、校验和恢复各覆盖 11 个文件及 341,103 字节。恢复后的两库与七件媒体摘要分别匹配。该次运行使用隔离账户快照和密钥，只作为整包的备份合同验收。真实站点首次拆分与异机备份目标仍待各自验收。
