# 固定冷备份委派候选（2026-11-02）

新增 `deploy/alicloud/olume-cloud-backup.py`，安装目标 `/usr/local/libexec/olume-cloud-backup`。它只接受 `create`，以 `olume` 身份调用 current 指向的同版 `full-backup.mjs create`，随后 `verify`；两步都成功且统计一致才返回成功。原冷备份算法、服务数据、版本和构建器未修改。本专项未登录服务器、读取真实凭据或安装 sudoers。

此能力属于 OLUME 运维扩展，实施状态 `intentional-divergence`，不是 Cindy 私有后端移植。固定读取链为 root-owned current → 真实 release / release.json → 同版 full-backup.mjs → 原账户 operations 校验/加密与 verify。来源及数据合同沿用 [完整冷备份报告](full-backup-2026-11-02.md)；总控已在后续构建器将工具纳入 release，本 wrapper 明确拒绝没有该文件和摘要的旧产物。

## 固定安装合同

| 路径 | 所有权/权限与用途 |
| --- | --- |
| `/usr/local/libexec/olume-cloud-backup` | root:root 0755，父级 root 控制；shebang `/usr/bin/python3 -I` |
| `/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node` | 固定 root 控制的可执行文件，不能用调用者 PATH/NODE_OPTIONS 选择运行时 |
| `/opt/olume-cloud/current` | root 拥有的软链；ROOT 及父级 root 控制，只允许 `releases/<合法 ASCII id>` 或对应绝对路径 |
| `releases/<id>` | 实际目录不得再经软链，目录/文件由 root 或 olume-admin 控制，不可组写/其他用户写；运行用户 olume 不可写 |
| `/etc/olume-cloud/cloud.env` | root:olume 0640；wrapper 只核验文件元数据，配置由原 CLI 读取 |
| `/etc/olume-cloud/cold-backup.key` | **olume:olume 0400 或 0600**；原 CLI 拒绝组读，不能改成 root:olume 0640 来绕过。父目录由 root 控制 |
| `/var/backups/olume-cloud/encrypted` | olume:olume 0700；父级 root 控制且不可组写/其他用户写，例如 `/var/backups/olume-cloud` 为 root:olume 0750 |

以上文件拒绝软链、硬链接、特殊文件和宽权限；current 是唯一允许的受控软链。wrapper 不创建或修复安装目录，不写 cloud.env 或密钥。Node/Python 的运行时依赖由可信系统安装维护。

sudoers 新增独立规则，不放进 `(root)` 的 `OLUME_ADMIN` 列表：

```sudoers
Cmnd_Alias OLUME_COLD_BACKUP = /usr/local/libexec/olume-cloud-backup create
Defaults!OLUME_COLD_BACKUP env_reset, secure_path="/usr/bin:/bin"
olume-admin ALL=(olume) NOPASSWD: NOSETENV: OLUME_COLD_BACKUP
```

安装候选及全局配置均须经 visudo 检查；root、错误用户/组、额外参数、restore/verify、任意路径都被 wrapper 再次拒绝。`olume-admin` 不能经这条规则执行任意 Node、Python、shell 或 root 程序。原管理员拥有发布 olume 应用代码的能力仍存在；manifest 校验用于完整性，不是发布者身份认证或不可变产物提升。

## 操作与失败语义

总控使用已有固定 helper 串行停服，再执行：

```sh
sudo -n /usr/local/sbin/olume-admin stop olume-cloud
sudo -n -u olume /usr/local/libexec/olume-cloud-backup create
# 仅在备份成功且确认锁正常释放、维护操作结束后恢复原服务：
sudo -n /usr/local/sbin/olume-admin start olume-cloud
```

wrapper 本身不调用 systemctl、检查/删除源锁、恢复数据或删除备份。原 CLI 仍按独占锁拒绝运行中服务与遗留锁。未来备份必须持续停机执行，不以 wrapper 成功代替维护窗口约束。

每次生成 `cold-<UTC时间>-<随机UUID>` 作为 backupId，仅在固定 encrypted 目录下新建候选；不接收输出目录，不复用或覆盖已有候选。current 在预检时解析为固定真实 release，create 和 verify 使用同一绝对工具路径。读取 release.json，拒绝 dirty/错误 Node major/包身份，核对 full-backup.mjs SHA-256；原 CLI 继续核对 operations 和业务 bundle。

子进程使用固定干净环境、`cwd=/`、关闭 stdin、无 shell；不继承 HOME、NODE_OPTIONS、动态库或业务变量。原 stdout 仅在匿名私密临时文件中解析，stderr 丢弃；对外只输出固定字段 `operation/status/backupId/verified/files/bytes`，不转发额外 JSON 字段、路径、配置、密钥或原始异常。

- create 非零退出：`BACKUP_CREATE_FAILED`，不继续 verify。
- verify 非零退出：`BACKUP_VERIFY_FAILED`，保留已生成的候选。
- 两者都附原进程整数 `cliExitCode` 和安全 backupId；wrapper 总体退出 1，不透传原始错误文本。原 CLI 当前失败退出码为 1。
- 空/畸形/超量 stdout、无效计数：`INVALID_BACKUP_RESULT`；create/verify 计数不一致：`BACKUP_RESULT_MISMATCH`。均不宣称备份完成。
- 每步上限 1 小时；超时或正常 SIGINT/SIGTERM 时终止本次独立子进程组，先 TERM，5 秒后仍未退出则 KILL。返回 `BACKUP_TIMEOUT` 或 `BACKUP_INTERRUPTED`，不自动删除原 CLI 遗留的锁或残缺候选。SIGKILL/断电不保证清理完成。
- 预检失败没有执行 Node；只输出固定错误码。任何失败后均由总控检查现场，wrapper 不自动启动服务或回滚二进制/数据。

## 验证

```sh
python3 -I -B deploy/alicloud/test_olume_cloud_backup.py
python3 -I -B deploy/alicloud/test_olume_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-admin.sudoers.example
pnpm exec tsc -p tsconfig.json
```

macOS / Python 3.9.6：新 wrapper 14 项编排测试通过；原 helper 43 项回归及 sudoers 语法、根 TypeScript 检查通过。新测试使用真实子进程、匿名临时文件、权限与链接，模拟 root 安装身份和 Node CLI 输出；不是完整备份内容验证。已有 full-backup 原测试与总控 Ubuntu 恢复证据保持独立，不重复声称本 wrapper 已通过真实 sudo/UID 执行。

覆盖固定用户/参数、current 越界/链接、release digest/dirty、配置/密钥/目标权限、同版 create → verify、唯一目标、环境清理、失败码与脱敏、空结果/假成功拒绝、超时进程清理以及原锁/候选保留。code-simplifier 复核限定新增 wrapper/测试，采用已有独立 CLI，不复制加密、锁或恢复实现。

未验证项：Ubuntu 实际 `(olume)` sudo 执行、目录所有权与密钥可读性、同版真实备份 create/verify、第二管理会话的最终收权。总控完成这些检查后再撤销准确的 bootstrap 授权文件；本批没有提供 restore 委派。
