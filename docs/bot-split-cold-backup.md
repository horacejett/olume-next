# 独立 BOT 与账户的统一冷备

此入口用于已启用 SQLite 的独立 BOT。它使用现有备份密钥和加密格式，在一次停写内采集账户及 BOT 两份 SQLite 数据库、媒体与其他持久文件。账户与 BOT 恢复运行后才加密和验证。模型进程及 Nginx 无需重启。采集期间登录、设备端点和 BOT 短暂停用，需按线上维护流程选择时间。

## 安装与执行

1. 构建干净提交的云发布包，核对 `release.json` 和 `full-backup.mjs` 的 SHA-256。管理员将这两个文件放到 root 管理的 `/opt/olume-cloud/split-backup-tools/<tool-id>/`，将本仓 `deploy/alicloud/olume-split-backup.py` 固定安装为 `/usr/local/libexec/olume-split-backup`。备份工具可以独立更新，无需改账户和 BOT 的发布指针。正式运行先校核两服务的发布 ID 与摘要，再确认磁盘容量及恢复计时器。
2. 在当前受控管理员通道执行 `/usr/bin/python3 -I /usr/local/libexec/olume-split-backup create <account-id> <account-release-json-sha256> <bot-id> <bot-artifact-json-sha256> <tool-id> <tool-release-json-sha256>`。账户清单位于 `/opt/olume-cloud/current/release.json`，首次转换的 BOT 清单来自 `/root/olume-bot-sqlite-<bot-id>/artifact.json`，同库更新的清单来自 `/root/olume-bot-release-<bot-id>/artifact.json`。固定工具核对实际文件与原 SQLite 转换锚点。不用为此增加通用远程登录权限，也不要把可写目录里的脚本交给提权入口。
3. 确认命令返回 `verified: true` 及备份 ID、文件数和字节数。归档位于 `/var/backups/olume-cloud/encrypted/<backup-id>`。按现有流程复制到异机，并在空目录验证归档及恢复。备份密钥走既有独立保管路径。

## 失败与恢复

- 入口持有 `/run/olume-admin.lock`。确认两个服务用户均无运行进程，并确认 SQLite 没有活动 journal、WAL 或 SHM，才开始复制。原目录始终留在原位。快照复制预算 45 秒，磁盘不足立即停止本次采集，启动并验证两服务。留给服务的磁盘空间至少 256 MiB。加密与校验只有在登录、BOT、模型授权桥与模型健康端点均恢复后开始。
- 普通失败和可处理的中断会启动并复核原服务。进程被强制杀死或服务未能恢复时，root 私有快照区保留本次操作记录。核对同组三个发布 ID 和摘要后，用相同参数将 `create` 换为 `resume`，重启并核验原服务，清理这次临时快照，再重新执行备份。完成标记和验证均符合现有加密备份格式。磁盘与异机备份留存按现有政策维护。
- 归档包含最新两份 SQLite 与媒体，也保留账户配置和账户状态。短期登录流、瞬时锁、审核 socket、已被 SQLite 取代的两份旧 JSON 索引不会进入归档。恢复到空目录之后，保持账户与 BOT 分进程，先将恢复的 `data/companions` 交由独立 BOT 的专用用户，并用对应版本的 `bot-storage.mjs check` 检验两库。只有明确需要回到 JSON 版本时，才按现有离线转换流程从本次恢复的 SQLite 生成当前 JSON。不得直接启动任何旧 JSON 读取端。

本入口的加密归档覆盖账户与 BOT 数据及账户冷备合同中已有的配置。独立 BOT 的 root 安装材料、模型服务配置和反向代理仍按现有基础设施恢复流程保管。 [异机恢复](two-host-cold-restore-2026-12-07.md) · [SQLite 切换](bot-sqlite-transition-2026-12-07.md)

## 隔离验收

- 代码检查和 4 项专项测试通过。独立工具为 `0.1.49-2851361d0a`，发布清单 SHA-256 为 `fb34c1bbd6c4003862adbbdd4dd069d76ffc43b6a349609fbda53a26d2141925`，固定入口 SHA-256 为 `12bc91151179e0d35d9df231e9b1c6419b4d32f204bbad08bec893a2f0cc422b`。
- 2026-12-07 在隔离 Ubuntu 与真实 systemd 验证。使用账户 `0.1.49-f787524b` 和 SQLite BOT `0.1.49-f787524ba`，采集、双进程恢复及加密验签合计 949 毫秒。模型模拟服务进程保持运行，账户与 BOT 重启并通过四项本机探测。合成备份包含 16 个文件共 405,154 字节。恢复到空目录后，两份 SQLite 与 12 件媒体的 SHA-256 全部一致，BOT 存储检查通过。
- 在同一隔离环境检查生命周期锁竞争。已持锁时，两服务 PID 保持。模拟强制中断后留存一份部分快照，摘要错误的命令未动两服务，原参数的 `resume` 恢复两服务并清理暂存。以上为隔离环境证据，深圳正式备份回执另行登记。

2026-12-08，深圳独立 BOT 更新至 `0.1.49-66dd629d0` 后，将固定工具替换为 `a9da206f2f`，脚本 SHA-256 `a2ed4c95d161c44a60a76eeb6bcd5259accaa1fdf68ec91640e1e379401984ea`。两次安装器格式共 8 项测试在 macOS 与 Ubuntu 均通过。仅按只读入口核对现行 BOT 清单、载荷与 SQLite 转换锚点，登录、BOT、模型 PID 保持。原工具留作回退。完整生产冷备尚待独立维护窗口。
