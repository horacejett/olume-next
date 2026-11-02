# 固定账户管理委派候选（2026-11-02，尚未安装）

本批仅新增 `deploy/alicloud/olume-account-admin.py`、独立 sudoers 示例、专项测试和本报告。未修改既有 olume-admin、备份 wrapper、共享 sudoers、账户算法、runtime、版本或真实主机。固定管理入口仍是待安装候选，不能据此宣称真实账户开通/停用已经可用。

## 基线与调用链

2026-11-02 21:08:28（Asia/Shanghai）再次从官方 GitHub 核验最新正式 [v0.1.121](https://github.com/makecindy/cindy/releases/tag/v0.1.121)，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，发布日期 `2026-10-30T06:31:54Z`。公开客户端没有账户服务端 sudo 管理实现。本 wrapper 属 OLUME 运维扩展，状态 `intentional-divergence`，不声称移植私有后端。

现有账户基线是 `42366fed9191d7bca3e645af1ac079a19214491d` 的 V5；密码、状态、迁移与恢复合同见 [V5 报告](account-status-v5-2026-11-02.md)。源码映射：

| 行为 | 复用链/新增边界 | 状态 |
| --- | --- | --- |
| 受控四操作 | 新 wrapper → current 的 operations.mjs → operations-cli.ts → account-lifecycle.ts → account-status/passwords/store | `intentional-divergence`：仅限制委派范围，没有第二套账户算法 |
| 同版发布与配置 | 沿用已有备份 wrapper 的安装身份、路径、current/manifest 摘要核验模式；本批独立文件，不引入运行时跨文件导入 | `intentional-divergence` |
| 停机与实例锁 | 固定 systemctl show 只读确认 inactive/dead/MainPID=0 → 原 CLI preflight(V5) → 再确认停机 → 原 CLI 独占 service.lock | `intentional-divergence`：不自动停服/启服或清锁 |
| 输入/输出 | wrapper 只检查严格字段、UTF-8/UTF-16 长度边界、JSON/UUID；原 CLI 负责 trim、密码强度/哈希、唯一性、状态与原子提交 | `intentional-divergence`：秘密只经 stdin 管道传入，输出仅固定结果字段 |
| 真实 Ubuntu 安装与 sudo 验收 | 需要用户控制台安装两个固定文件；本批没有通用 root 权限，也未请求恢复该权限 | `not-started`（未安装/未实测） |

## 固定安装与权限合同

| 路径 | 必须满足 |
| --- | --- |
| `/usr/local/libexec/olume-account-admin` | root:root 0755；Python shebang 为 `/usr/bin/python3 -I`；父目录及系统 Python/标准库可信 |
| `/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node` | 固定 root 控制的可执行文件，不使用调用者 PATH 或 NODE_OPTIONS 选择 Node |
| `/usr/bin/systemctl` | 固定 root 控制可执行文件，仅调用 show olume-cloud.service 的四项只读属性 |
| `/opt/olume-cloud/current` | root 拥有软链，限定实际 `releases/<ASCII id>`；ROOT 及父目录 root 控制 |
| current 指向的 release | root/olume-admin 控制，不可组写/其他用户写，不允许继续经软链；manifest name=olume-cloud、nodeMajor=22、sourceDirty=false、40 位 sourceCommit |
| `operations.mjs` 与 `apps/account-service/src/operations-cli.mjs` | 摘要必须匹配 release.json；前者必须是固定单行 import，不能重定向到其他脚本 |
| `/etc/olume-cloud/cloud.env` | root:olume 0640，单硬链接普通文件、父目录 root 控制；wrapper 只查元数据，由原 CLI 读取配置 |
| `/var/lib/olume-cloud` 与 state.enc | 目录归 olume:olume 且无组/其他用户写；state.enc 为 olume:olume 0600 单硬链接普通文件；与固定服务配置对应 |

root 管理的配置是原服务和 CLI 的共同输入。wrapper 额外检查固定数据目录的锁，原 CLI preflight/操作继续核对配置实际数据目录和同一个实例锁；不在 Python 重写 .env 或状态解密规则。文件读取采用大小限制与 O_NOFOLLOW；current 为唯一允许的受控软链。管理员作为既有发布者仍能发布 olume 应用代码，摘要是完整性检查，不把可写 release 当作独立的发布者认证或防篡改存储。

真实/有效 UID 都必须是非 root 的 olume，真实/有效主 GID 都必须是 olume；运行平台 Linux 且 Python isolated。root、其他 UID/GID、额外 argv、任意路径、bootstrap、restore、check、任意 Node/Python 或 Shell 均不能作为公开命令传入。运行环境含 `OLUME_*`、`NODE_*`、`PYTHON*`、`LD_*`、`DYLD_*` 时拒绝；其他环境值不传给子进程。子进程仅用固定 PATH/LANG/LC_ALL、cwd=/、shell=false、独立进程组。

sudoers 只把以下四条完整路径/参数授予 `(olume)`，没有通配符或 `(root)`：

```sudoers
Cmnd_Alias OLUME_ACCOUNT_ADMIN = /usr/local/libexec/olume-account-admin account-create, \
    /usr/local/libexec/olume-account-admin account-revoke-sessions, \
    /usr/local/libexec/olume-account-admin account-disable, \
    /usr/local/libexec/olume-account-admin account-enable
Defaults!OLUME_ACCOUNT_ADMIN env_reset, secure_path="/usr/bin:/bin", !log_input, !log_stdin
olume-admin ALL=(olume) NOPASSWD: NOSETENV: NOLOG_INPUT: OLUME_ACCOUNT_ADMIN
```

管道中的密码不能进入 sudo I/O 输入日志，故仅对此命令别名关闭输入日志，保留普通命令审计和其他授权。`log_input`/`log_stdin` 的关系依据 [sudo 官方手册](https://www.sudo.ws/docs/man/1.9.14/sudoers.man.pdf)；本地 1.9.17p2 已验证语法，真实主机最终有效配置仍须验收。

## 执行与错误合同

只接受非 TTY stdin，整个 JSON 最多 4096 字节，读取最多等待 30 秒。拒绝重复 key、额外字段、数组/空值、非标准 JSON 常量、无效 UTF-8、畸形 UUID、类型不符和超长输入。create 只接收 `{login,password,displayName}`；另三项只接收 `{accountId}`。不落盘输入，不把密码放在 argv/env，不转发原始 stderr。

服务必须明确 loaded/inactive/dead/MainPID=0；active、activating、failed、未知单元或遗留锁均拒绝。原 CLI preflight 必须报告 checked/stateCheck=checked/schemaVersion=5/migrationRequired=false/无 blockingIssues；wrapper 不授予迁移或自动修配置能力。V4 需先由总控受控升级为 V5，再停机维护。两次状态检查之间 current 已捕获为同一真实 release 路径；第二次检查之后如服务竞争启动，由原 CLI 的独占锁再次拒绝并发，操作员仍应串行维护。

只输出 operation/status/accountId/region，以及对应 revokedSessionCount/accountStatus。严格核对操作名、UUID、区域、目标 UUID、计数和状态值，拒绝未知输出字段；空、畸形、超量、非零退出都失败，不把 CLI 返回文本直接抄给终端。每个子进程最多 30 秒，stdout 同样最多 4096 字节，stderr 丢弃；超时或 SIGINT/SIGTERM 清理本次进程组，TERM 后必要时 KILL，不删除锁或恢复旧状态。SIGKILL/断电不保证清理。

输出丢失、超时或中断可能发生在原子提交之后，因此失败不是“已回滚”的证明。wrapper 不自动重试或自动启服；操作员须核对状态/锁再继续。重复 create 不覆盖原账户/密码，重复状态操作和撤销沿用原 CLI 合同。

安装后的维护调用形式（本批没有执行）：

```sh
sudo -n /usr/local/sbin/olume-admin stop olume-cloud
sudo -n -u olume /usr/local/libexec/olume-account-admin account-create < /secure/operator-input.json
# 其他操作只传 {accountId}，按需要选择其中一项：
sudo -n -u olume /usr/local/libexec/olume-account-admin account-disable < /secure/account-id.json
# 确认操作结果与锁正常释放后，再使用已有固定 start 入口。
```

## 用户控制台的一次性安装步骤（尚未执行）

前提：总控已把包含这两个候选文件的 clean V5 云发布包置为 current，根 full-backup 也已完成 V5 集成。用户通过已有云控制台进入 root 会话，核对固定运行时、配置/数据权限与 sudo 版本。下面只安装新 wrapper 和新的独立规则，不替换既有共享文件，不创建通用 sudo。

先复制到 root 私密暂存目录并校验**暂存副本**，再安装，避免从管理员可写发布目录边校验边安装。若哈希或语法检查失败，立即停止；最终全局检查失败时只移除本次新建规则。

```sh
(
  set -eu
  test ! -e /etc/sudoers.d/olume-account-admin
  test ! -L /etc/sudoers.d/olume-account-admin
  install -d -o root -g root -m 0700 /root/olume-account-admin-review
  install -o root -g root -m 0600 /opt/olume-cloud/current/deploy/alicloud/olume-account-admin.py /root/olume-account-admin-review/wrapper.py
  install -o root -g root -m 0600 /opt/olume-cloud/current/deploy/alicloud/olume-account-admin.sudoers.example /root/olume-account-admin-review/sudoers
  printf '%s\n' \
    '34f856690cd851b1dd0f4fe1556261bc94bf08fd331cdb69e9ddf67c70f87dc6  /root/olume-account-admin-review/wrapper.py' \
    'fb909fbfabda9163bf2418f5f54e69b954dd378c7ffdc2b2594771e51e7a4632  /root/olume-account-admin-review/sudoers' | sha256sum -c -
  /usr/sbin/visudo -c -f /root/olume-account-admin-review/sudoers
  install -d -o root -g root -m 0755 /usr/local/libexec
  install -o root -g root -m 0755 /root/olume-account-admin-review/wrapper.py /usr/local/libexec/olume-account-admin
  install -o root -g root -m 0440 /root/olume-account-admin-review/sudoers /etc/sudoers.d/olume-account-admin
  if ! /usr/sbin/visudo -c; then
    rm /etc/sudoers.d/olume-account-admin
    /usr/sbin/visudo -c
    exit 1
  fi
)
```

安装后由第二个 olume-admin 会话先做不含秘密的负例：root 身份运行、restore、附加路径、任意 Node 应拒绝；服务在线时四操作拒绝。再在停机窗口对明确授权的测试账户验收四操作和服务恢复，核验 sudo 输入日志未记录载荷。本批没有真实安装、停服或创建测试账户；实际安装必须由用户控制台完成，不能凭当前普通 SSH 权限继续。

## 验证结果

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" python3 -I -B deploy/alicloud/test_olume_account_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-account-admin.sudoers.example
pnpm exec tsc -p tsconfig.json
git diff --check
```

macOS / Python 3.9.6 / Node 22.22.3 / visudo 1.9.17p2：17 项测试通过（无跳过），sudoers 语法与根 TypeScript 检查通过。首次测试发现示例换行错误，修复后语法与测试通过。code-simplifier 复核限定新 wrapper/测试，按安装检查、有限输入、固定子进程和结果校验分函数；保留原 CLI 唯一账户实现，未改公共 helper 或增加依赖。

其中 16 项使用真实管道/子进程/超时/信号/文件/权限/链接，模拟安装 UID/所有权、systemd 与 CLI 输出；1 项实际构建独立 V5 产物并由真实 Node 调用 bootstrap、四项管理命令，验证重复创建、原实例锁拒绝与密文不泄露密码，仅模拟主机安装/停机检查。实际测试不是 root 安装、Linux systemd 或 sudo 委派实测。

覆盖额外 argv/命令、错误 UID/GID/root、环境注入、current 越界/链接、dirty/摘要/入口不符、配置/数据权限、严格 JSON/字段/大小/TTY/输入超时、在线/未知/失败服务、遗留锁和预检后出现的锁、V4/blocked 拒绝、固定参数/干净环境、错误 stdout/伪成功/错 UUID/区域/计数/状态、超时与中断子进程清理。未验证：Ubuntu 真实用户身份、系统目录权限、systemctl 输出、sudo 全局规则及 I/O 日志、真实账户维护和客户端登录结果；Windows 不支持此 Linux 运维 wrapper。
