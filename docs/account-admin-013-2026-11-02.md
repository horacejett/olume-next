# 账户 wrapper 与 0.1.13 兼容性修订（2026-11-02）

**候选已验证，未安装。禁止直接安装旧 `ec399b817`。** 旧 wrapper 把 `/var/lib/olume-cloud` 当数据目录；正式部署使用 `/var/lib/olume-cloud/data`，上层是 olume 的 HOME。只把 DATA 加上 `/data` 仍会因旧 `trusted_path(DATA.parent)` 要求 HOME 归 root 而失败。本次修正这两处合同，没有修改账户算法、根工作树、共享运维 helper 或 sudo 范围。

现在只允许固定 HOME 与 data 两层归 olume:olume、不可组写/其他用户写，上级 `/var/lib` 及其祖先仍须 root 控制；所有层均检查真实类型，拒绝软链。状态与额外锁检查指向 `data/state.enc`、`data/service.lock`。root 管理的配置仍由原 Node CLI 解析，Python 不读取密钥或解密账户库。

## 精确兼容证据

只读根 **0.1.13 / `fd6e5e210182bb9b6dbcf858797b7e95c9ec8eb0`** 的入口、账户 lifecycle、status、preflight、config；检查时根 HEAD 为文档提交 `2861453085cbd74b95306eea5de791a6840b2636`，这些文件与 fd6e5e210 无差异。使用既有 `/private/tmp/olume-cloud-0.1.13-fd6e5e210` 的精确发布物副本测试，核对 version/sourceCommit/sourceDirty=false 和 manifest 的每项 SHA；未重新编造该发布物或接触真实数据。

| 合同 | 0.1.13 证据与结论 |
| --- | --- |
| 发布入口/摘要 | `operations.mjs` 仍为固定单行 import；wrapper 的 current/manifest/两个入口 SHA 校验通过 |
| preflight | 原 CLI 返回 V5、无迁移、checked/stateCheck=checked，符合原 wrapper 条件 |
| 四操作 | 真实 Node 执行 create → disable → revoke-sessions → enable，输出字段与 wrapper 白名单一致；重复创建与已有实例锁仍拒绝 |
| 账户授权代次 | 根 `account-status.ts` 保留 `max(now, previous+1)` 与 restore 防回退；wrapper 透传同版 CLI，不维护第二份代次或修改结果合同 |
| 实际目录 | 修复固定 `HOME/data`；新增测试真实走祖先检查，允许 service-owned HOME，拒绝可写上级及错放 HOME 根的 state |
| 委派 | sudoers 未变，只 `(olume)` 四个完整命令；无 root、通用 Node/Python/shell、restore、任意配置路径或新增 systemctl 权限 |

采用状态为 `intentional-divergence`：OLUME 运维边界修复，复用现有 V5 CLI；不声称来自公开上游账户服务端。

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  OLUME_ACCOUNT_TEST_RELEASE=/private/tmp/olume-cloud-0.1.13-fd6e5e210 \
  python3 -I -B deploy/alicloud/test_olume_account_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-account-admin.sudoers.example
pnpm exec tsc -p tsconfig.json
```

**19 项通过，12.431 秒，无跳过**；sudoers 语法、根 typecheck 通过。实际 CLI/加密文件/进程/管道/信号/锁测试在临时目录，主机 UID/所有权、systemd 安装状态模拟；不是 Ubuntu root/sudo 或真实账户操作验收。code-simplifier 复核保持两个固定目录的直接循环，无通用路径配置、缓存或新依赖。

## 固定候选与一次性安装

总控先把两个精确文件准备到 `/home/olume-admin/account-admin-candidate-20261102/`，再统一发出控制台操作，不让用户猜目录，也不要求业务 current 内包含 wrapper。下表哈希覆盖候选文件本身：

| 暂存文件 | SHA-256 |
| --- | --- |
| `wrapper.py`（本仓 `olume-account-admin.py`） | `aa894085ad940f3872ce17d53e2d81ba71820386334c2bf1ed04926c24858a3c` |
| `sudoers`（本仓 `olume-account-admin.sudoers.example`） | `fb909fbfabda9163bf2418f5f54e69b954dd378c7ffdc2b2594771e51e7a4632` |

下列只适用于首次安装：原目标/规则必须不存在，current 必须仍为已核验的 0.1.13 路径。升级到其他 current 时先重新审查 CLI 合同；本命令不会自动停服务或进行账户操作。安装前需确认服务器 sudo 支持当前已验证语法；root 控制的运行时、配置、HOME/data 权限由 wrapper 每次检查，不能为通过测试而 chmod 放宽。

```sh
(
  set -eu
  PATH=/usr/sbin:/usr/bin:/sbin:/bin
  export PATH
  umask 077
  test "$(id -u)" = 0
  account_stage=/root/olume-account-admin-20261102
  test ! -e "$account_stage" && test ! -L "$account_stage"
  for target in /usr/local/libexec/olume-account-admin /etc/sudoers.d/olume-account-admin /etc/sudoers.d/.olume-account-admin.new; do
    test ! -e "$target" && test ! -L "$target"
  done
  test "$(readlink -f /opt/olume-cloud/current)" = /opt/olume-cloud/releases/0.1.13-fd6e5e210
  /usr/sbin/visudo -c
  install -d -o root -g root -m 0700 "$account_stage"
  install -o root -g root -m 0600 /home/olume-admin/account-admin-candidate-20261102/wrapper.py "$account_stage/wrapper.py"
  install -o root -g root -m 0600 /home/olume-admin/account-admin-candidate-20261102/sudoers "$account_stage/sudoers"
  printf '%s\n' \
    'aa894085ad940f3872ce17d53e2d81ba71820386334c2bf1ed04926c24858a3c  /root/olume-account-admin-20261102/wrapper.py' \
    'fb909fbfabda9163bf2418f5f54e69b954dd378c7ffdc2b2594771e51e7a4632  /root/olume-account-admin-20261102/sudoers' | sha256sum -c -
  /usr/bin/python3 -I -c 'import ast,pathlib; ast.parse(pathlib.Path("/root/olume-account-admin-20261102/wrapper.py").read_text())'
  /usr/sbin/visudo -c -f "$account_stage/sudoers"
  install -o root -g root -m 0755 "$account_stage/wrapper.py" /usr/local/libexec/olume-account-admin
  install -o root -g root -m 0440 "$account_stage/sudoers" /etc/sudoers.d/.olume-account-admin.new
  mv -T /etc/sudoers.d/.olume-account-admin.new /etc/sudoers.d/olume-account-admin
  if ! /usr/sbin/visudo -c; then
    rm /etc/sudoers.d/olume-account-admin /usr/local/libexec/olume-account-admin
    /usr/sbin/visudo -c
    exit 1
  fi
  printf '%s\n' 'ACCOUNT_WRAPPER_INSTALLED_NO_ACCOUNT_OPERATION_RUN'
)
```

校验发生在 root 私有副本上；用户可写暂存文件之后的变化不能替换已校验内容。首次 wrapper 无有效委派前安装，sudoers 最后原子启用；中途失败留下的文件不表示安装成功，不能盲目重跑。保留原系统及共享 sudoers，不授予管理员执行上述通用 root 命令的长期权限；这里只由维护者控制台执行一次。

## 回退与未验证项

安装不改变账户数据。回退先确保没有正在执行的账户维护，再核对精确安装文件并移除本次独立委派和 wrapper：

```sh
(
  set -eu
  PATH=/usr/sbin:/usr/bin:/sbin:/bin
  export PATH
  umask 077
  test "$(id -u)" = 0
  test ! -L /usr/local/libexec/olume-account-admin
  test ! -L /etc/sudoers.d/olume-account-admin
  printf '%s\n' \
    'aa894085ad940f3872ce17d53e2d81ba71820386334c2bf1ed04926c24858a3c  /usr/local/libexec/olume-account-admin' \
    'fb909fbfabda9163bf2418f5f54e69b954dd378c7ffdc2b2594771e51e7a4632  /etc/sudoers.d/olume-account-admin' | sha256sum -c -
  rm /etc/sudoers.d/olume-account-admin
  /usr/sbin/visudo -c
  rm /usr/local/libexec/olume-account-admin
  printf '%s\n' 'ACCOUNT_WRAPPER_DELEGATION_REMOVED'
)
```

撤销委派不会撤销已经原子提交的账户操作，也不会终止已启动的命令；不能把安装回退当作数据恢复。实际账户维护仍须停机窗口、冷备、明确目标和原 CLI 独占锁，执行结果及启动恢复由总控另行留证。

未验证：Ubuntu 用户/目录实际元数据、当前 sudo 全局配置和输入日志关闭效果、真实 systemctl 输出、真实账户维护、真实客户端登录/撤销。没有读取实机配置/密钥、登录服务器、创建实际账户或部署本候选。
