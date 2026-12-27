# 独立 BOT 同库发布器的保守切换与恢复

2026-12-27，仅限离线验收。新生成的安装器接入管理锁、固定材料、备份读取、入口停接、停机复核和中断恢复。现有安装器和运行服务未改。未访问生产站点、凭据、用户或真实 IM。未新增 sudo 委派、服务、定时器、依赖或网络管理接口。

## 交付材料与准入

沿用[三份固定包](release-drain.md#精确基线)和[两版精确站点](systemd-handoff.md#两种站点原件)。本轮只改管理工具，候选 BOT 仍为 `0.1.55-4cbdccb18`。在受控构建目录使用[原构建器](../../../deploy/alicloud/prepare-bot-worker-install.py)生成独立安装目录。

```sh
python3 -IB deploy/alicloud/prepare-bot-worker-install.py sqlite-release \
  "$candidate_package" "$previous_bot_stage" "$new_bot_stage"
```

输入包括前次已批准的私有 `artifact.json`、原安装脚本及 `worker/start-bot-worker.py`。输出另存，审核生成器给出的 `artifactSha256` 与 `installerSha256`。管理程序把五份受信任源码固化在[生成脚本](../../../deploy/alicloud/switch-bot-sqlite-release.py.template)中，保留原来严格的 `artifact.json` 字段及最小 worker 目录。管理源码不会交给业务服务执行。原先已经安装的脚本不会自动升级。

[12 月 8 日台账](../../bot-sqlite-release-2026-12-08.md#固定发布入口)中的前版安装清单 SHA-256 为 `e5b7d225749bac1320ee77525b45d4fad2922576fdeeaefb454215e90f597a75`。以 `40fd65f62e` 原始模板及这一摘要重建的脚本 SHA-256 与台账中的 `1bcf81c83f8033e80055519d10b1f5f5bf5c70fc3a029d63e7b74eda21036c04` 一致。实际安装前仍须逐件比对原始拆分目录、SQLite 转换锚点、前版材料与当前程序，回环使用的合成清单不能上传或替代它们。

正式操作仅由现有授权管理员在固定根私有目录 `/root/olume-bot-release-0.1.55-4cbdccb18/` 内用 `/usr/bin/python3 -I` 调用绝对路径 `switch-bot-sqlite-release.py`。只接受下表单一参数，不提供自定义目录、服务名、免检或跳过等待选项。

| 参数 | 行为 |
| --- | --- |
| `check-apply`、`check-rollback` | 持锁核对原件、落盘或核验候选 worker，按对应方向验证批准记录和双卷可读性，检查服务及站点。不替换站点，不停服务。会写入候选目录和私有临时试恢复目录。 |
| `apply` | `0.1.49-66dd629d0` 切换到 `0.1.55-4cbdccb18`。包含全部重新检查。 |
| `rollback` | 候选退回前版。仍然核准备份并完成全程停签、停接及两版同库检查，保留新写入。 |
| `recover` | 只处理本次安装目录中已有的 `handoff.json`。重查当前程序、进程、数据库和精确站点，复原站点后才清除记录。 |

### 备份准入

切换前单独安排[双卷冷备](../../bot-split-cold-backup.md)及影响确认。创建冷备会短暂停写账户与 BOT。发布器不会自动创建冷备或借用其他切换的备份证明。已有冷备未恢复、没有私有批准记录、未完成同版试恢复，均无法进入停签。应核对快照时效、剩余磁盘、外部留存以及快照后授权变化。

在安装目录分别准备 root 独占的 `approved-apply.json` 或 `approved-rollback.json`，建议权限 0600。JSON 顶层仅含下表字段。每个方向需独立核准，时限需覆盖完整操作。有效期内同向重试仍会重新读取和复核。

| 字段 | 要求 |
| --- | --- |
| `action`、`source`、`target` | 对应 `apply` 或 `rollback` 及双方短发行 ID，方向与当前指针一致 |
| `accountRelease`、`accountManifest` | 当前实际主服务 ID 和 `release.json` 的 SHA-256。基线为 `0.1.49-75d9fe63`，须复核当前指针 |
| `toolRelease`、`toolManifest` | 已批准独立双卷工具 ID 和 `release.json` 的 SHA-256，核对 `full-backup.mjs` |
| `backupId`、`backupManifest` | 已审阅的 `split-cold-YYYYMMDDTHHMMSSZ-` 加 32 位小写十六进制标识，以及该归档 `manifest.enc` 文件的 SHA-256 |
| `validUntil` | UTC 截止时间，整数 Unix 秒 |

[守卫](../../../deploy/alicloud/bot-guarded-switch.py)在普通读取进程中清空补充组，再由账户 UID/GID 在私有目录里执行 verify、同版空目标 restore、会话撤销与两版最小 BOT 包的 SQLite 检查。密钥内容不进入命令行或批准记录。临时恢复目录在正常和可处理的异常退出时清除。强制中断后须由账户管理员复核和清理可能遗留的 `verified-restore-*` 私有副本。停机前再核对文件身份、加密清单摘要和批准有效期。

## 用户影响与失败处理

1. 全程持 `/run/olume-admin.lock` 的非阻塞排他锁，核对原 SQLite 配置、BOT 单元、原始站点及可选桌面下载片段。当前同库工作进程必须对应批准目录、两把写锁和两份 SQLite。检查进程、cgroup、运行代次、单元作业及就绪状态，BOT 必须保留 `Restart=on-failure`。
2. 在私有 `handoff.json` 写入原站点、方向、worker 数和两库身份。安装精确交接站点，执行 Nginx 配置检查及平滑重载。旧 worker 全退场后，已有票据仍可使用，媒体新签发暂时返回 503。按单调时钟及墙钟真实等待 306 秒。长连接阻碍旧 worker 退出会使本次操作失败。
3. 随后五条 BOT 路径暂停接入。静默至少 11 秒，要求端口空闲、七类工作全部为整数零、无 SQLite 附属事务文件且前后代次不变。Linux inotify 只允许本次移除 `admit` 的事件。即使文件在同一时钟刻度内创建又删除，也拒绝放行。写入 pending 前和实际停机前各复核一次。停接还要覆盖校验、停启、重连和恢复站点的时间。
4. 正常切换只停止独立 BOT。若候选健康失败，原切换函数核验旧版后原卷启动来源程序。自动重启会使旧的进程证明失效。确认运行程序、授权桥和两份原库后，再把 Nginx 恢复为逐字节相同的原件，等待交接 worker 全部退出并核对入口。账户和模型不随发布器重启。
5. 进程中断后先核对私有记录。若指针已替换但服务未启动，`recover` 只在入口确实关闭、两库身份一致、没有写者且旧版检查通过时切回来源程序。若已经启动，须证明所选版本当前真实就绪。未知站点、旧 worker 残留、服务状态不清、数据库不匹配均保留记录。按当前门禁状态，可能继续停签或停接。排除异常后重试 `recover`，不可手工删除门禁或直接替换指针。

现有旧进程没有内部所有在途授权的计数。慢存储、超长调度暂停和本机旁路仍须独立排除。正式窗口还需核对真实用户及组、单元与资源限制、Nginx 日志和 TLS、管理锁权限、冷备工具与归档、恢复定时器以及整机重启行为。此次未验证整机重启，也没有进行真实站点切换。

## 隔离复验

使用 Ubuntu 24.04.4 arm64、systemd 255、Nginx 1.24.0 和 Node 22.22.3。先按[原回环步骤](systemd-handoff.md#本地复验)准备本轮私有目录与独立网络。新增测试入口如下。

- `--systemd-preflight` 另测旧进程 SIGKILL 后真实自动重启，以及在已停服务和变更指针后模拟管理进程中断。两库身份错误时保留 503，恢复正确记录后来源服务重新就绪。
- `--systemd-original` 和 `--systemd-desktop` 实测两种站点的 306 秒和 11 秒等待、迟到拒切、错误授权激活回退、正向及反向切换，最后在故障分支复原原件。
- `--systemd-cli-apply` 以含桌面更新片段的站点执行正向事务。`--systemd-cli-rollback` 以原始站点执行回退事务。两次调用生成器固化的事务与切换函数，映射临时路径、普通用户、独立单元和回环 HTTP。正式固定路径和 root 入口的拒绝分支另外测试。

[权限演练](../../../scripts/bot-installer-permissions.py)仅用于一次性 Ubuntu 验收环境。另带 `f787524baf` 的完整原转换包，清单 SHA-256 为 `8dac7f511dc6911d6e32299151d47e6e182a4fef2e7067d7e59a97e37e3fdd6e`，并在受控源码目录导出 `git show 40fd65f62e:deploy/alicloud/switch-bot-sqlite-release.py.template` 为 `legacy-switch.template`。四份固定包按 `release-` 加十位提交前缀命名。本次在 `/tmp/olume-cli.XXXXXX` 私有目录操作。长等待期间将脚本生成的合成 `encrypted` 和 `synthetic.key` 私有副本置于 `synthetic-proof/`，验收后连同临时目录删除。只在核对过源码的专用临时机上运行以下命令。程序拒绝常规主机目录，未注册任何 sudoers 规则。

```sh
sudo -n unshare -mn -- /bin/bash -ec '
  ip link set lo up
  mount -t tmpfs -o mode=0700,size=200M olume-synthetic /root
  mount -t tmpfs -o mode=0755,size=300M olume-synthetic /run
  exec env -i PATH=/usr/sbin:/usr/bin:/bin python3 -IB scripts/bot-installer-permissions.py
'
```

实际测试先用与临时机账户无关联的数字 UID，账户工具恢复失败。改用有本机主目录记录的普通测试用户后，同版空目录恢复及两个最小 worker 的核验均通过。独立 UID 无法读取其私有归档。另实测生成的固定 CLI 拒绝锁竞争、权限过宽、前置目录可写和前置清单被替换。运行服务的临时单元仍为同一普通用户，模型为匿名拒绝模拟入口。具体权限验收和回环事务是分开的，无法代替生产站真实权限核对。

## 自动回归

云仓类型检查和六个服务测试文件的 82 项通过。使用[回环步骤](systemd-handoff.md#本地复验)中的 Python 命令，Ubuntu 63 项全部通过，macOS 通过 62 项并跳过 Linux 专用内核事件测试。首次仅核对目录 ctime 时，Ubuntu 曾在同一时钟刻度内漏掉一次创建后删除。补上 inotify 后，真实内核事件测试验证预期移除可通过，瞬时重放或缺少事件均会拒绝。

两条按方向提交的回环均实测 `guardedSwitch: true`。每条独立执行 306 秒停签和 11 秒停接，核对 `done` 记录、当前指针、旧 worker 退场、就绪与原路由恢复。另两条故障回环均实测 `switchedAndRestored: true`。四次回环均用两名 Nginx worker，五文件归档可恢复。预检单独得到 `recoveredInterruptedSwitch: true`。已清理临时单元及两个合成工作目录。

## 2026-12-28 真实负载下的交接检查

- 旧 BOT 进程持续占用一个 CPU 核，间隔一秒读取计数增加约 306 MB，物理磁盘读取计数没有变化。可见就绪端点偶发超过 3 秒。两次串行检查都在停机前中止。[空轮询优化](../../bot-group-polling-2026-12-26.md)已包含在候选中，具体负载收益仍需在线核对。
- 管理脚本采用一次 curl 并行检查同一组七个只读入口，所有地址、状态和退出码须匹配。总时限仍为三秒。转发旧程序的检查最长三秒，交接站点本地拒绝与恢复后的入口复查仍为一秒。若停接时还有本机连接，仅在七项计数为零、无待收数据、无新握手、服务代次与双库元数据不变时额外等待最多三秒。连接归零后才开始完整的 11 秒静默检查。306 秒原票据等待、停机前两次事务复查和回退校验不变。
- Ubuntu 24.04 上 48 项通过。本机 47 项通过，Linux inotify 跳过 1 项。测试包括真实 curl 多路会合和单路挂起失败。原有全长交接与回退演练使用上批工具，未把这批测试计作新的全长演练。
- 复用现网旧清单生成的 0.1.55-4cbdccb18 候选，artifact SHA-256 为 `9c52354028f439286917e8bd1676af543f6fe2c671d3ec6d0d602b4f0ad27f97`，新安装器 SHA-256 为 `62febfa52c34478f4fbe66ad89e2350b61f7c144f02d5caa2baae480e3652ffb`。仅管理脚本变化，部署载荷逐字节相同。正式工具通过冷备与空目录试恢复核验，未替换原数据库。
