# 账户与名片密钥固定管理入口（2026-11-02，未安装）

本候选在 `2f58581b7784acccfbb3cbbeab52d2aecce43442` 的固定账户 wrapper 上只增加 `identity-key-init`、`identity-key-check`、`identity-key-rotate`。保持 `(olume)` 执行身份、固定 Node/配置/current、停机及 V5 检查，复用 B 的 CLI 和原账户实例锁。没有更改账户/密钥算法、cloud.env、根工作树、共享运维 helper、已上传 TURN 候选或真实主机。

**这是管理入口候选，未安装、未初始化实际密钥。** 精确 0.1.13 发布物不包含 identity-keys.mjs；四个账户命令继续可用，三个密钥命令在执行子进程前拒绝。随后已补验总控 clean 0.1.14 发布物：完整 manifest、实际入口门禁和真实名片 CLI 通过，详见末节；这仍不代表服务器安装或真实初始化。不能通过改 manifest 把合成测试副本当成发布物。

## 固定源码与行为映射

正式上游基线沿用已核验的 `makecindy/cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。公开客户端的 RS256/JWKS 合同来自 `docs/provider-sharing-contract.md`、`apps/desktop/src/main/device-link/providerShareApi.ts`；私有 auth-server/密钥运维源码未公开。本 wrapper 是 OLUME 运维边界，所有新增行为标记 `intentional-divergence`，不声称从私有后端移植。

实际复用 B `c0c9fa82c` 的 `services/device-link/identity-keys/{cli.ts,operations.ts}`，根整合 HEAD `62c278e9dbc24e725de8a7e57eb884b28f8aa46d` 上这两文件 SHA 与 B 相同；根当时还有未提交整合。密钥生命周期本身的完整映射见 [B 报告](identity-key-lifecycle-2026-11-02.md)，本批不重新实现密钥生成、加密、轮换或锁。

| 行为 | 实现及验证 | 状态 |
| --- | --- | --- |
| 三条精确管理动作 | `olume-account-admin.py:KEY_OPERATIONS` → current/identity-keys.mjs → identity-keys-cli.mjs → B operations.ts 的 init/check/rotate | `intentional-divergence` |
| 同版代码、固定配置 | current_release 同时核对 operations 与 identity-keys 两组入口/bundle 的 manifest SHA；两个入口均必须为对应固定单行 import | `intentional-divergence` |
| 停机、V5 与锁竞争 | 原固定 systemctl show → 原账户 CLI preflight → 再查停机/锁 → B CLI 自行获取同一 lockDirectory；不清遗留锁、不重试、不自动启服 | `intentional-divergence` |
| 无任意参数/路径/数据输入 | argv 只有一个完整动作；密钥动作终端无需输入，非终端 stdin 必须 EOF；子进程 stdin 固定 /dev/null | `intentional-divergence` |
| 脱敏结果 | 仅 operation/status/kid/revision/previousKeys；严格字段、UUID、整数及上限；disabled 只允许 check；原 stderr 丢弃 | `intentional-divergence` |
| 旧 0.1.13 兼容 | 真实发布物四项账户操作回归通过；没有密钥入口时拒绝密钥命令，保留账户功能 | `intentional-divergence` |
| 安装、Linux sudo/systemd、实际密钥初始化 | 本次只准备候选与控制台步骤 | `not-started` |

## 执行合同

固定路径与身份继承 [账户委派报告](account-admin-delegation-2026-11-02.md) 和 [0.1.13 路径修订](account-admin-013-2026-11-02.md)：数据位于 `/var/lib/olume-cloud/data`，上级 HOME 与 data 归 olume:olume，上级祖先仍由 root 控制。配置固定 `/etc/olume-cloud/cloud.env`、root:olume 0640；Node 固定 `/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node`。真实/有效 UID/GID 都必须为 olume；Python isolated；拒绝环境覆盖、任意解释器/配置路径、bootstrap/restore/delete 等命令。

sudoers 仅增加三条完整路径/参数，合计七条，仍只授予 `(olume)`；没有 root、通用 Node/Python/shell、任意参数、systemctl 或配置编辑权限。密钥命令不改变 cloud.env，启动缺 key 时仍由原服务保持分享关闭，不因安装 wrapper 而自动初始化。

密钥输出 `ready` 必须有有效 UUID kid、1..9007199254740991 的整数 revision、0..8 的整数 previousKeys。`check` 也可以只输出 operation/status=disabled。无原始 JSON、异常、配置路径、密钥或私钥输出通道；错误只返回原固定错误码，部分公共执行错误沿用 `ACCOUNT_*` 名称。输出失败/超时/信号中断可能发生在原子提交之后，不等于回滚，不能据此自动重复 rotate。`check` 沿用原 CLI，会执行密钥有效性自检及原有过期公钥清理，不能当作纯字节只读快照。

正常维护调用形式如下，仅在停机、冷备、干净新版发布物验收完成后，由总控根据实际目标选择一项；本报告不执行这些动作：

```sh
sudo -n -u olume /usr/local/libexec/olume-account-admin identity-key-check < /dev/null
sudo -n -u olume /usr/local/libexec/olume-account-admin identity-key-init < /dev/null
sudo -n -u olume /usr/local/libexec/olume-account-admin identity-key-rotate < /dev/null
```

## 精确候选、首次安装与回退

为避免改动已上传的 TURN 文件，使用全新、独立暂存目录。总控先准备两个精确文件到 `/home/olume-admin/account-key-admin-candidate-20261102/`，统一安排控制台安装；本专项没有上传它们。当前脚本仅供 wrapper/规则均不存在、业务 current 为下列两个精确已验产物之一的首次安装。若已切换其他 current 或已安装旧 wrapper，应停止并重制有对应前后哈希的安装候选，不放宽检查或盲改版本参数。候选 wrapper/sudoers 哈希未随补验改变。

| 暂存文件 | SHA-256 |
| --- | --- |
| wrapper.py（`deploy/alicloud/olume-account-admin.py`） | `31cb7e62ced870031c168fb55990b892ec3a66553d1a96562d678d1a7f374207` |
| sudoers（`deploy/alicloud/olume-account-admin.sudoers.example`） | `55182c35d22805687ba4c66f1f2f8c628acb329c9fdbeb2082c6dd2266f80d21` |
| 已核验 0.1.13 的 release.json | `62599c95bc7f24eb12016a9673de78d2822d529ade56bad81f1ffbc4a1c16de2` |
| 已核验 0.1.14 的 release.json | `77235595941d64c2e13288e2330b2e492ea8b483a33bd2e3b427aa50b4470451` |

以下由维护者 root 控制台一次执行，不恢复 olume-admin 的宽 sudo，不运行任何账户或密钥操作，也不自动停止/启动服务。文件先复制到新建 root 私有目录再核对 SHA，避免用户可写暂存文件在校验后被替换；sudoers 最后启用。

```sh
(
  set -eu
  PATH=/usr/sbin:/usr/bin:/sbin:/bin
  export PATH
  umask 077
  test "$(id -u)" = 0
  account_stage=/root/olume-account-key-admin-20261102
  test ! -e "$account_stage" && test ! -L "$account_stage"
  for target in /usr/local/libexec/olume-account-admin /etc/sudoers.d/olume-account-admin /etc/sudoers.d/.olume-account-admin.new; do
    test ! -e "$target" && test ! -L "$target"
  done
  account_release=$(readlink -f /opt/olume-cloud/current)
  case "$account_release" in
    /opt/olume-cloud/releases/0.1.13-fd6e5e210)
      account_manifest=62599c95bc7f24eb12016a9673de78d2822d529ade56bad81f1ffbc4a1c16de2 ;;
    /opt/olume-cloud/releases/0.1.14-08ec661e4)
      account_manifest=77235595941d64c2e13288e2330b2e492ea8b483a33bd2e3b427aa50b4470451 ;;
    *) exit 1 ;;
  esac
  printf '%s  %s/release.json\n' "$account_manifest" "$account_release" | sha256sum -c -
  /usr/sbin/visudo -c
  install -d -o root -g root -m 0700 "$account_stage"
  install -o root -g root -m 0600 /home/olume-admin/account-key-admin-candidate-20261102/wrapper.py "$account_stage/wrapper.py"
  install -o root -g root -m 0600 /home/olume-admin/account-key-admin-candidate-20261102/sudoers "$account_stage/sudoers"
  printf '%s\n' \
    '31cb7e62ced870031c168fb55990b892ec3a66553d1a96562d678d1a7f374207  /root/olume-account-key-admin-20261102/wrapper.py' \
    '55182c35d22805687ba4c66f1f2f8c628acb329c9fdbeb2082c6dd2266f80d21  /root/olume-account-key-admin-20261102/sudoers' | sha256sum -c -
  /usr/bin/python3 -I -c 'import ast,pathlib; ast.parse(pathlib.Path("/root/olume-account-key-admin-20261102/wrapper.py").read_text())'
  /usr/sbin/visudo -c -f "$account_stage/sudoers"
  install -o root -g root -m 0755 "$account_stage/wrapper.py" /usr/local/libexec/olume-account-admin
  install -o root -g root -m 0440 "$account_stage/sudoers" /etc/sudoers.d/.olume-account-admin.new
  mv -T /etc/sudoers.d/.olume-account-admin.new /etc/sudoers.d/olume-account-admin
  if ! /usr/sbin/visudo -c; then
    rm /etc/sudoers.d/olume-account-admin /usr/local/libexec/olume-account-admin
    /usr/sbin/visudo -c
    exit 1
  fi
  printf '%s\n' 'ACCOUNT_KEY_WRAPPER_INSTALLED_NO_DATA_OPERATION_RUN'
)
```

中断或失败可能留下 root 暂存/已复制文件，应检查现场，不能因为脚本没输出成功就认为没写入，也不能盲目重跑。全局 sudoers 验证失败时只移除本次两个目标，不改既有共享规则。Ubuntu 实际 sudo 版本及输入日志设置尚未验收；不得为通过检查放宽路径所有权。

完整安装后的回退先确保没有正在执行的维护命令，再核对本次精确安装哈希；先撤销独立 sudo 委派、验证全局规则，再移除 wrapper。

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
    '31cb7e62ced870031c168fb55990b892ec3a66553d1a96562d678d1a7f374207  /usr/local/libexec/olume-account-admin' \
    '55182c35d22805687ba4c66f1f2f8c628acb329c9fdbeb2082c6dd2266f80d21  /etc/sudoers.d/olume-account-admin' | sha256sum -c -
  rm /etc/sudoers.d/olume-account-admin
  /usr/sbin/visudo -c
  rm /usr/local/libexec/olume-account-admin
  printf '%s\n' 'ACCOUNT_KEY_WRAPPER_DELEGATION_REMOVED'
)
```

撤销委派不终止已经启动的维护命令，不删除 keyring，不回退已经原子提交的 key/revision/账户代次；不能将其视为密钥事故恢复。全量恢复仍由既有受控新目录恢复流程处理，本 wrapper 不新增恢复能力。

## 验证证据与保留缺口

macOS arm64 / Python3.9.6 / Node22.22.3 / pnpm10.33.2。账户回归使用原始 clean `0.1.13/fd6e5e210182bb9b6dbcf858797b7e95c9ec8eb0` 发布副本，核对全 manifest。名片测试用根整合工作树只读构建到本工作树 `.codex-audit/identity-key-admin/dirty-integration-release`，明确 `sourceDirty=true`，真实 current 门禁会拒绝它；仅在真实 CLI 生命周期测试中模拟安装/停机检查。未修改 manifest 使其伪装干净。

构建时根 HEAD 为 `62c278e9dbc24e725de8a7e57eb884b28f8aa46d`；相关源码、入口和 bundle 精确 SHA 存在本地 `.codex-audit/identity-key-admin/fixture-evidence.json`。测试 CLI bundle SHA：`258656a22556f9b303ffe56c6afeca5ec5630e6481466035b193e85ea520b25a`；入口 SHA：`f41c73d2856c2c63f7c162387d5f33caf15c2dbaa727246b152a249c089cdbe4`。这些是本地整合证据，不是生产安装哈希或未来发布物身份。

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  OLUME_ACCOUNT_TEST_RELEASE=/private/tmp/olume-cloud-0.1.13-fd6e5e210 \
  OLUME_IDENTITY_TEST_RELEASE=/Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/identity-key-admin/dirty-integration-release \
  python3 -I -B deploy/alicloud/test_olume_account_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-account-admin.sudoers.example
pnpm exec tsc -p tsconfig.json
git diff --check
```

**26 项通过、无跳过（26.871 秒）**，sudoers 语法与 TypeScript 检查通过；补充 dirty 实际 current 拒绝断言后，真实名片 CLI 单项重跑通过（3.965 秒）。新增真实测试分别启动 CLI 检查缺 key→初始化→重跑→检查→轮换→重启检查，旧 kid 改变、revision 递增、previousKeys=1；锁竞争和密文损坏均拒绝，文件权限0600，账户 state 与 cloud.env 逐字节不变。边界测试覆盖三条精确 argv、stdin/环境/身份拒绝、缺失/篡改入口、停机/V5、锁竞争、严格结果、超时后不重试不清锁；保留既有账户测试。最初100毫秒超时测试可能在预检阶段触发，已修正该用例为500毫秒，并验证轮换子进程确实启动及遗留合成锁保留。

code-simplifier 复核限定 wrapper 与测试：复用原预检/固定子进程函数，密钥操作用明确三项映射、独立结果白名单；发布物验证用两组固定入口，无通用脚本执行器、重复锁实现或新依赖。根版本、README、AGENTS、CHANGELOG 由总控串行维护。

尚未验证：真实 Ubuntu 安装、sudo 实际生效/输入日志、systemd 元数据、真实名片初始化/轮换、线上 JWKS/客户端和灾备恢复。后续其他 clean 发布物仍应使用 `OLUME_IDENTITY_TEST_RELEASE=<该发布物绝对路径>` 复跑真实 CLI 项及当前发布物哈希门禁；不得把本地 dirty 整合测试报告成上线验收。Windows 不支持此 Linux 运维 wrapper，Linux 实际运行仍待总控。

## 后续 clean 0.1.14 补验

总控产物 `/private/tmp/olume-cloud-0.1.14-08ec661e4` 固定为 `0.1.14 / 08ec661e4ba58fbe22f6855f3a2ac68a8323f84d`、`sourceDirty=false`。逐项核对整个 manifest 的 SHA 全部相符；manifest SHA 为 `77235595941d64c2e13288e2330b2e492ea8b483a33bd2e3b427aa50b4470451`，密钥 bundle 与上节整合测试的 SHA 完全一致。

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  OLUME_IDENTITY_TEST_RELEASE=/private/tmp/olume-cloud-0.1.14-08ec661e4 \
  python3 -I -B deploy/alicloud/test_olume_account_admin.py \
  AdminTests.test_real_key_cli_init_check_rotate_recovery_and_account_config_unchanged
```

真实 Node CLI 单项通过（无跳过）。本次使用干净发布物，在合成安装布局内真实经过 `current_release(identity_keys=True)` 对四个入口/bundle 的摘要检查；随后完成初始化、幂等、检查、轮换、锁/损坏密文拒绝及 state/env 不变验证。UID/主机所有权与 systemd 仍模拟，未接入服务器。首次安装步骤的 current 白名单已精确增加这一个发布路径及其 manifest SHA；两个候选文件和回退哈希保持不变，没有更改任何已上传 TURN 文件。
