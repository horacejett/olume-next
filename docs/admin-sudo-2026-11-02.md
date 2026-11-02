# 新机最小运维 sudo 候选（2026-11-02）

本报告覆盖 `deploy/alicloud/olume-admin.py`、sudoers 样例与合成测试，包含固定 TURN issuer 开关增量。专项未安装到服务器，未修改真实 sudoers、unit、配置、当前链接或临时管理员权限。总控须在基础服务配置完成、另一个管理通道可用且逐项验收通过之后，再撤销原引导 sudo；本报告不是已经收权的证明。

## 权限边界与固定接口

安装目标为 root:root 0755 的 `/usr/local/sbin/olume-admin`，所有父目录由 root 控制。Linux shebang 固定 `/usr/bin/python3 -I`，忽略用户 Python 环境与模块目录；不接受配置文件路径、环境变量、可执行文件路径、shell 片段或测试开关。固定子进程环境只含 PATH、C locale 与禁用 pager/颜色/密码交互的 systemd 变量。helper 唯一 root 子进程是 `/usr/bin/systemctl` 和 `/usr/sbin/nginx`，均先检查二进制及父目录归 root 且不可由其他用户写入。

| 命令 | 授予的能力 | 不授予的能力 |
| --- | --- | --- |
| `status olume-cloud` / `status olume-turnserver` / `status olume-turn-firewall` | 返回固定 unit 的 LoadState / ActiveState / SubState | 无 pager、journal、任意 unit 或配置/秘密回显 |
| `start` / `restart` 加固定 `olume-cloud` 或 `olume-turnserver` | 重启已审核固定 unit；停止状态下也可启动 | 不能选择别的服务，不能修改 unit、传入参数或 daemon-reload |
| `stop olume-cloud` / `stop olume-turnserver` | 停止固定 unit | 不停止其他业务、不清锁、不改启动策略 |
| `nginx-test` | 固定 `/etc/nginx/nginx.conf` 语法检查 | 不接受 `-c/-p/-g/-s` 等额外参数、不修改配置 |
| `nginx-reload` | 检查成功后 reload 固定 nginx.service | 不安装模块、不写配置、不重启其他服务 |
| `activate-cloud <release-id>` | 校验新产物，停 cloud，原子切 current，以固定 unit 启动并检查本机健康；失败停机并保留审计信息，等待恢复审核 | 不部署 TURN 程序、不执行 root 发布脚本、不修改 env/数据、不任意复制或 chown |
| `configure-turn enabled` / `configure-turn disabled` | 只修改固定 `/etc/olume-cloud/turn-issuer.json` 的 enabled 布尔；重启 cloud 并检查健康，失败恢复原配置并停机待审核 | 无任意路径/JSON/secret 参数，不修改 cloud.env、URL、TTL、共享密钥、binary、数据或防火墙 |

防火墙 unit 仅开放状态读取，`start/stop/restart olume-turn-firewall` 全部拒绝；不能传完整 unit 名或其他 unit。TURN 的已审核 systemd 依赖仍由 root 固定配置，不允许操作员编辑依赖或防火墙规则。

release-id 严格为 ASCII `[A-Za-z0-9][A-Za-z0-9._-]{0,95}`，单个参数，无斜杠、空白、路径穿越或 shell 字符。所有入口还在 helper 中按参数数量和枚举二次校验。sudoers 逐条列出命令，只有 activate 的单个 release-id 使用锚定正则；`NOSETENV`，没有 `NOPASSWD ALL`、通用 root shell、Python/Node、编辑器、cp/chown 或任意 systemctl 规则。

**发布权限意味着可以执行 `olume` 身份的应用代码。** 发布者能替换应用，也就能访问这个身份已有的数据/配置权限；本方案不声称隔离发布者与应用秘密。它防止该发布权限扩张为 root。manifest 与摘要用于检查结构、意外损坏、缺失/多余文件，不是代码作者认证或签名。发布者可改代码后重算 manifest；可信构建来源/审核仍由发布流程保证。

## 安装前的目录和 unit 合同

- `/opt/olume-cloud` 与现有 `current` 链接须由 root 控制。父目录不可组写/其他用户写；`current` 只能指向 `releases/<合法 id>` 或该位置的绝对路径。不能把整个 `/opt/olume-cloud` 授予 olume-admin 写入。
- `/opt/olume-cloud/releases` 及其发布子树可由 root 或 olume-admin 所有。其他用户不可写，不允许 setuid/setgid/sticky 位、symlink、hardlink、FIFO/设备等特殊文件；服务用户 olume 不应拥有发布文件。允许发布者上传新目录，不做 root 递归 cp/chown。
- helper、sudoers、Python/标准库、systemctl、nginx、Node、unit 与它们的父目录须是可信 root 安装内容。helper 不从发布目录读取管理代码。不要把 `.py` 直接留在可写 releases 后授予 root 执行。
- cloud unit 文件固定 `/etc/systemd/system/olume-cloud.service`，有效 User/Group 均为 `olume`（实际 UID/GID 必须非零），`WorkingDirectory=/opt/olume-cloud/current`，ExecStart 必须精确为现有 `/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node --env-file=/etc/olume-cloud/cloud.env /opt/olume-cloud/current/start.mjs`。要求 `NoNewPrivileges=true` 或 `yes`，无额外 AmbientCapabilities/SupplementaryGroups。
- turn unit 文件固定 `/etc/systemd/system/olume-turnserver.service`，有效 User/Group 均为 `olume-turn`（按总控已运行的专用身份修正；拒绝旧 `turnserver/turnserver` 合同），ExecStart 是 `/opt/olume-turnserver/` 下 root 控制的 `turnserver` 程序。参数来自 root 审核的 unit，操作员不能传入。
- 两个 unit 均不允许 drop-in、未 reload 的配置、额外 ExecStartPre/Post/Condition/Stop/Reload 等 Exec 指令；不接受 `+`、`!` 等逐命令提权前缀。root 负责审核并安装最终 unit，然后 daemon-reload。本批不修改现有 unit。若新 TURN unit 需要其他身份、路径或 hook，先明确用途并审查合同再更新 helper，不能为了让检查通过开放任意命令。
- nginx 配置树及文件链接目标由 root 控制；配置目录链接拒绝，常规 sites-enabled 的文件软链可用。外部模块、证书、日志、所有 include 与 nginx.service 仍须由安装者审核并保护，helper 不解析完整 nginx 配置依赖，也不替代对 root 配置的信任。
- `/run/olume-admin.lock` 由 helper 以 0600 创建，flock 串行管理操作；现有恶意链接、其他 owner、宽权限或锁占用均拒绝。它不代替云数据 service.lock，不会删除数据锁。

## activate 行为与故障边界

1. 校验有效 unit 与可信执行路径；服务处于 activating/deactivating 等中间状态时拒绝。
2. 对新 release 做只读校验：name=olume-cloud、Node 22、正常三段版本、40 位源码 SHA、sourceDirty=false；manifest 拒绝重复键。逐文件 SHA-256 与文件集合必须完全一致；入口须是构建器固定的 cloud import，并存在统一服务/运维 bundle。
3. 使用已打开的目录句柄和 `O_NOFOLLOW` 逐级读文件，拒绝目录/文件链接、跨设备子树、非普通文件、共享硬链接和读取期间变化；限制最多 1 万目录项、512 MiB 内容、1 MiB manifest/入口。不会跟随发布者换出的 symlink 去读取树外 root 文件。
4. 停止 cloud，在 root 控制的父目录生成随机临时链接，`os.replace` 原子替换 current 并 fsync。启动只调用固定 systemd unit，因此 Node 由 `User=olume` 运行；没有 root Node 或 root 运维脚本预检。
5. 检查固定 `127.0.0.1:8787/healthz`（不跟随重定向，响应限制 4 KiB）及 unit active。它是启动存活检查，不代表账户、模型、WS 或 TURN 全链路验收；原有部署 smoke 仍要单独执行。
6. 停机/切换/启动/健康检查抛出异常时，只尝试停止当前 cloud；保留 current 当时实际指向及 previous 目录，不切回或重启旧 loader。已确认停机返回 `ACTIVATION_FAILED_REVIEW_REQUIRED`，停机失败返回 `ACTIVATION_FAILED_STOP_UNCONFIRMED`。固定错误 JSON 包含 previousRelease、attemptedRelease、currentRelease、phase 和 stopConfirmed。
7. 操作前在 root 控制的 `/opt/olume-cloud/activation-state.json` 原子记录 prepared 信息，成功后记录 active，失败后记录 review-required，权限 0600；失败记录也写不出时，错误 JSON 增加 recordWriteFailed，原准备记录仍供审核。记录不包含密钥或数据内容，也不删除任一 release。

重复 activate 当前 id 返回 unchanged，不隐式重启；需要启动已停止的当前版本，使用固定 start/restart 命令。日志仅为 JSON 操作状态/版本/SHA 或固定错误码，子进程 stderr 不转发，以免配置秘密进入输出；详细系统诊断通过受控管理通道进行。

**没有跨版本 schema 兼容证明，因此没有自动旧版本回滚。** 新程序可能已经写入群聊等旧 direct-only loader 无法读取的状态；即使只是健康检查失败，也不能假定数据未变化。总控根据完整冷备份、实际写入及兼容证据单独决定修复、前进或恢复；helper 不覆盖数据、不清数据锁、不自动读取旧快照。

发布目录仍可由发布者修改，校验只能证明读取时的快照，不能把可写目录称为不可变/签名产物。若需要防恶意发布者的持久完整性，另建 root/CI 控制的不可变产物提升流程，不能在这里加入对任意上传路径的 root 递归复制。

SIGKILL、断电或主机失联不能保证停机与失败记录完成；current 的替换是原子的，重连后先查看 current 和固定 unit 状态，结合 prepared 审计记录及数据兼容性确定恢复，不能直接重启旧版本。所有数据恢复由独立工具和恢复流程处理，不自动清理现场。

## 固定 TURN issuer 开关

`configure-turn` 为 OLUME 自有运维扩展，状态 `intentional-divergence`，没有上游配置管理器移植。映射为 `services/server.ts` 的 `OLUME_TURN_CONFIG_FILE` → `services/device-link/turn.ts` 的 enabled 开关 → helper `configure_turn` / `read_turn_config` / `replace_turn_config` → `TurnConfigTests` 13 项行为测试。配置业务校验继续由 cloud 的原入口完成，不在 root helper 重写 URL、TTL 或 secret 校验器。

安装前由总控确保以下固定条件，helper 不创建或修复这些资源：

- `/etc/olume-cloud` 为 **root:olume 0750**，`turn-issuer.json` 为 **root:olume 0640**，所有父级均由 root 控制且不可组写/其他用户写；拒绝任何路径软链、文件硬链接及非普通文件。文件上限 16 KiB，必须是无重复键、无 NaN/Infinity 的 JSON 对象，且已有 enabled 为布尔值。
- root 预先将 `/etc/olume-cloud/cloud.env` 改为 root:olume 0640，并显式配置 `OLUME_TURN_CONFIG_FILE=/etc/olume-cloud/turn-issuer.json`。helper 不读取或修改 cloud.env；总控须验证实际环境引用，不能把健康检查当成引用正确的证明。
- URL、TTL、sharedSecret 已由 root 审核并与固定 coturn 部署匹配；生产 TURN unit 使用 `olume-turn/olume-turn`。只有总控完成获准的公网网络验收后才调用 enabled，unit active 本身不能证明公网可用。

两个参数均为 sudoers 精确枚举，没有通配 JSON 或配置文件路径：

```sh
sudo -n /usr/local/sbin/olume-admin configure-turn enabled
sudo -n /usr/local/sbin/olume-admin configure-turn disabled
```

操作先核对 cloud 和 TURN 的固定 unit 合同；cloud 处于过渡状态时拒绝，enabled 额外要求 TURN active。disabled 在 TURN 已停止时仍可用。所有修改在已有全局运维 flock 内执行；直接读取固定目录 fd 下的普通文件，不跟随链接。配置已是目标值时返回 unchanged，不重写或重启。

变更时只更改 enabled，保留其他 JSON 字段和值；JSON 排版可能统一为缩进格式。root 在同目录以 O_EXCL/0600 创建临时文件，完整写入后设置 root:olume 0640、fsync，再相对已打开的目录 fd 原子替换固定文件并 fsync 目录。只删除本次临时文件，不写其他配置或审计副本。成功后仅 restart 固定 cloud 并执行现有 loopback 健康检查，返回 status，不返回配置内容。

写入/重启/健康检查失败时，尝试原子恢复**原始配置字节**，随后停止 cloud。不会恢复二进制、数据或自动重启旧 loader。恢复与停机均成功返回 `TURN_CONFIG_FAILED_REVIEW_REQUIRED`；任一未确认返回 `TURN_CONFIG_FAILED_RECOVERY_UNCONFIRMED`，仅附 `restoreConfirmed` / `stopConfirmed` 布尔。预检失败尚未写入，不停止现有服务。日志、错误和 stdout 均不包含 URL、TTL、sharedSecret 或原始异常内容。

SIGKILL、进程被终止、断电或存储故障可能阻止配置恢复/停机；本能力没有跨进程恢复框架，也不声称在这些情况下自动恢复。总控通过独立管理通道核对实际配置和固定 unit，按错误状态审核恢复。失败后的配置与停机状态不能通过一次 unchanged 推定已恢复运行。

## 总控安装与收权顺序

下列步骤是候选操作说明，本专项没有执行。需要现有可信管理通道，源文件先进入 root 控制的审核暂存目录，核对提交与文件 SHA-256；不要从可变发布树直接执行或安装未经核验的 root 代码。

```sh
# 由现有可信管理通道执行；目录为已核验的 root 暂存位置。
install -o root -g root -m 0755 /root/olume-review/olume-admin.py /usr/local/sbin/olume-admin
visudo -c -f /root/olume-review/olume-admin.sudoers.example
install -o root -g root -m 0440 /root/olume-review/olume-admin.sudoers.example /etc/sudoers.d/olume-admin
visudo -c
sudo -l -U olume-admin
```

安装前检查本机 sudo >= 1.9.10、Python >= 3.9，且 root 目录/当前链接/unit 合同满足上节要求。不要将发布树递归改为 root，也不要跟随 current 去 chown 其目标。helper 不自动创建用户、准备目录、安装 Node/coturn、调整防火墙或修改系统配置。

保留独立管理会话/控制台，由第二个 olume-admin 会话验证：

```sh
sudo -n /usr/local/sbin/olume-admin status olume-cloud
sudo -n /usr/local/sbin/olume-admin status olume-turnserver
sudo -n /usr/local/sbin/olume-admin status olume-turn-firewall
sudo -n /usr/local/sbin/olume-admin nginx-test
# 在批准的合成维护窗口内，再验证固定 start/stop/restart/nginx-reload 和 activate。
# release-id 使用干净、已核验产物；坏 manifest/链接/失败启动后的停机/审计须在隔离合成实例上演练。
```

全部已授权服务操作可用、基础服务配置完成且恢复通道验证后，总控再编辑**原临时授权的准确文件/规则**，撤销该 olume-admin 的宽 sudo；本候选不会寻找或删除它。最终重新运行全局 visudo、`sudo -l -U olume-admin` 并从第二会话检查固定命令允许、root shell/其他 unit/用户脚本拒绝。仅新增本文件不会覆盖其他 sudoers 或组继承授权，必须核对有效权限后才能声称已经收窄。

未来系统变更须单独列出资源、目的和权限：新 unit/路径、Node 升级、nginx/TLS、TURN 安全组/端口、配置/密钥、helper 自身和备份委派，分别由可信管理员执行已审核变更，或增加新的固定能力并补测试。不能因为一次配置变更恢复长期 NOPASSWD ALL。此样例没有授予任意 root restore；备份 CLI 仍应以 olume 身份运行。若要委派备份，另审查固定 root-owned 备份入口及受限目录的 `(olume)` 规则，不给 Node/root 任意参数权限。

## 验证与来源

本轮核验最新正式上游仍是 Cindy v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`（2026-10-30 发布，Apache-2.0）。本工具属于 `intentional-divergence` 的 OLUME Linux 运维扩展，不移植私有云实现。读取基线为冷备份提交 `b416b681e5ea0caec398cb9ba17feb3961c63d2f`，同时只读核对总控树的固定 cloud unit 与新 TURN 部署合同；没有修改共享 root 文件。

实现依据：Python `-I` 的隔离语义见 [Python 3.12 官方命令行文档](https://docs.python.org/3.12/using/cmdline.html#cmdoption-I)；sudo 参数正则/NOSETENV 见 [sudo 官方手册源码](https://github.com/sudo-project/sudo/blob/main/docs/sudoers.man.in)；systemd 的 User 与逐命令提权前缀见 [systemd.service 官方文档](https://freedesktop.org/software/systemd/man/latest/systemd.service.html)。没有安装依赖。

```sh
python3 -I -B deploy/alicloud/test_olume_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-admin.sudoers.example
pnpm exec tsc -p tsconfig.json
```

macOS / Python 3.9.6 / visudo 1.9.17p2：43 项合成测试通过，sudoers 语法通过，根 TypeScript 检查通过。发布树、SHA、链接替换、TURN 配置 fd 读写/权限与原子替换使用真实 OS 临时文件，systemd/nginx/root ownership 使用模拟边界；没有调用 sudo、真实 systemctl/nginx 或网络服务。另用真实 build-release 构建器验证完整 bundle 的文件合同，合成副本为测试而清除 dirty 元数据，不能拿它作生产发布物。

覆盖命令枚举、额外参数、注入/穿越/Unicode/id 长度、坏/重复 manifest、损坏/缺失/额外文件、静态和 stat/open 间 symlink、hardlink/FIFO、宽权限/setuid、入口变造、unit root 身份/drop-in/提权前缀/hook、固定环境/无 shell、当前链接越界、成功切换及启动/健康/原子切换/停机失败后的不重启旧版、失败审计及停机未确认。TURN 增量覆盖只改布尔、保留其他字段、幂等、固定身份/权限、无效 JSON、错误 unit/未活动 TURN、重启/健康/replace/fsync 失败的原字节恢复与停机，以及恢复失败/停机失败的明确回报。code-simplifier 复核仅新增内容，保留单文件 helper、固定子进程边界和独立产物校验，未增加通用部署或配置管理框架。

尚未实测：Ubuntu 实际 Python/sudo/systemd 版本、root ownership 与 unit 有效配置、真实权限拒绝、真实服务失败后的停机与审计、nginx 配置依赖及 sudo 撤销后的第二会话。总控安装验收前状态为**候选完成，生产收权未执行**。
