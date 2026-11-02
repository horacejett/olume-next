# SkillHub 受限管理入口候选（2026-11-03）

**源码及隔离验收完成，未安装系统规则、未切 current。** wrapper 20/20、安装器 7/7、固定 schema3 fixture 严格类型检查通过。现有 market26 文件、OAuth 配置/宿主/备份均未修改。

实施前固定：C schema3 `af4c2071c8f0ce964be457b74ccc0b5077da1533`；成熟市场 wrapper/安装器取根 `bb8fb7687423de5296d946600f62239e11fb0dce`。文件来源散列见 [sources](skillhub-admin-wrapper-sources.json)，均为本项目 Apache-2.0 代码。固定原消费者仍为 Cindy v121 `727afb1ad6902176e2ec55254154b900c489a998`。这不是私有上游管理后台移植。

| 行为 | 来源 → 本批适配 | 实施前状态 |
| --- | --- | --- |
| 固定 UID、调用者、环境、可信路径、current/manifest/CLI 指纹、实际服务 PID、超时/限额 | market admin 成熟边界 → 独立 skillhub admin 路径 | not-started |
| 六类 JSON 命令、版本/可见性 CAS、审核 actor | C review-control/review/management → 严格 stdin，只允许六个固定动作，actor 固定 | not-started |
| 只读清单及写回执 | C 控制器实际返回 → 核验及安全输出 | not-started |
| 初次安装 | 市场固定散列安装器 → 独立 wrapper/CLI/批准记录/sudoers，不碰 market26 | not-started |
| 后续版本 | 新发布仍固定 SHA/current/CLI；root 显式批准后，仅更新封存 CLI 和批准记录 | not-started；不得自动信任上传目录 |
| 验收 | 移植成熟 BDD，再接固定 C CLI/真实 socket 与安装脚本的隔离替身 | not-started |

仅准备源码、生成器、候选与测试；不安装系统规则、不授予通用 root/解释器、不切 current、不修改根共享配置/备份或 Nginx。首次 wrapper/sudoers 安装和每版 CLI/批准记录更新分离，减少重复安装范围；不能为了省去批准而让 olume-admin 可写产物自行升级为受信执行代码。实际 Linux/上线验收仍单列。

## 当前映射与边界

| 已实施行为 | 文件与方式 | 最终状态 |
| --- | --- | --- |
| 同 UID、固定调用者/路径、实际 PID/node/cwd、二次 preflight、current 与批准清单、封存 CLI、进程组/超时/输入输出限额 | `deploy/alicloud/olume-skillhub-admin.py` 直接保留成熟 market 实现，仅更换独立资源和错误前缀 | `adapted-port` |
| pending/inspect/review 及三项 visibility 命令 | wrapper `parse_input` 对照固定 C discriminated union；UUID、safe integer 修订、分页、4096 UTF-16 单元 reason、decision、重复键及额外字段检查 | `adapted-port` |
| 输出合同 | wrapper `safe_result` 验证 C 的实际字段/类型和请求关联；写操作仅返回核验摘要，不转发额外字段 | `adapted-port` |
| sudoers | `olume-skillhub-admin.sudoers.example` 仅四个读动作、两个写动作，调用者 olume-admin、目标 olume，无通配/任意参数/root | `adapted-port` |
| 首次固定载荷安装 | `prepare-skillhub-admin-install.py` 沿用市场 root staging、精确 current、SHA 核验、visudo 和失败清理；独立路径及明确输出目录 | `adapted-port` |
| 后续发布更新 | 显式前版候选与当前已安装摘要一致才可更新；wrapper/sudoers 字节必须不变，只换 CLI/批准记录，失败恢复前版 | `intentional-divergence`（增加独立、受控的更新方式） |
| 原安全 BDD + 实际 C CLI/control/repository | `test_olume_skillhub_admin.py`、固定 Git 对象构建器和合成服务器 | `adapted-port`；20 项通过 |
| 安装器执行 | `test_skillhub_admin_install.py` 在私有临时目录真实执行生成的 Shell，系统路径/UID/visudo 为明确替身 | `adapted-port`；7 项通过 |
| 正式发布产物及系统安装 | root 后续将本批放进干净发布包，再生成固定候选并单独批准 | `not-started`，未操作线上 |

独立系统路径：

- wrapper：`/usr/local/libexec/olume-skillhub-admin`；封存 CLI：`/usr/local/libexec/olume-skillhub-admin-cli.mjs`。
- 批准记录：`/etc/olume-cloud/skillhub-admin-release.json`（root:olume 0640）；规则：`/etc/sudoers.d/olume-skillhub-admin`（root:root 0440）。
- 只连接 `/var/lib/olume-cloud/data/skillhub/review.sock`，要求真实目录 0700、socket 0600、均为 olume UID/GID。
- 固定 Node 22.22.3 Linux x64 与 `olume-cloud.service`；current 必须是 root 创建的链接，精确匹配批准 release/sourceCommit/manifest SHA。发布目录中的 CLI 和入口仍核对，但仅执行 root 所有的封存副本，不执行管理员可写路径。

输入为 stdin JSON；不接收 actor/action/数据目录/脚本路径覆盖。两种 pending 在 TTY 下允许缺省只读 `{}`，其余需要管道。允许最多 64 KiB 输入、4 MiB 子进程输出、10 秒预算；使用匿名私有文件作 stdin，避免管道写满绕过超时；不重试写操作，stdout/stderr 不输出子进程原错误。

示例仅描述输入，不执行任何系统动作：`inspect` 接受 releaseId、可选 fileOffset/fileLimit；`review` 接受 releaseId、expectedRevision、decision（approved/rejected/revoked）、reason；visibility 变体以 requestId 定位，审核仅 approved/rejected。actor 固定为 olume-admin，C 控制面再记录真实 `local-uid-N:` 前缀。expectedRevision 是全局状态修订，冲突必须重新 inspect，不能自动批准重试。

## 固定构建与验证命令

构建器只读取给定仓库的固定 `af4c2071c8f0ce964be457b74ccc0b5077da1533` Git 对象，忽略其工作树变更；需要该仓库已安装的 zod/gray-matter/jszip 等锁定依赖，不自行安装。生成器会拒绝已有输出目录。下面以真实运行的目录为例，重跑需换一个全新 build 目录：

```sh
node deploy/alicloud/build-skillhub-admin-fixture.mjs /Users/horacejett/Documents/OLume-cloud /Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/skillhub-admin/build3
OLUME_SKILLHUB_TEST_NODE=/Users/horacejett/.cache/olume-next-tools/node-v22.22.3-darwin-arm64/bin/node \
OLUME_SKILLHUB_TEST_CLI=/Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/skillhub-admin/build3/cli.mjs \
OLUME_SKILLHUB_TEST_SERVER=/Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/skillhub-admin/build3/server.mjs \
python3 -B deploy/alicloud/test_olume_skillhub_admin.py
python3 -B deploy/alicloud/test_skillhub_admin_install.py
node node_modules/typescript/bin/tsc -p .codex-audit/skillhub-admin/build3/fixture-tsconfig.json
```

2026-11-03 macOS arm64 / Node 22.22.3：wrapper **20/20，0 skip，2.121 秒**；安装器 **7/7，0 skip，2.765 秒**；严格 tsc exit 0。实际六类命令经构建 CLI→Unix socket→固定 C 仓库执行，覆盖批准、拒绝、撤销、可见性批准、陈旧修订和重复决定拒绝，审核 actor 实际落盘。主机 UID/Linux `/proc`/systemd 用合成边界，文件权限、进程、输入限额、超时终止和 socket/CLI 实际运行。sudoers 本机 visudo 语法通过，不等于已经授予系统权限。

安装器验证初次成功/拒绝覆盖、错误载荷/错误 current、全局 visudo 失败清理、后续只更新两文件（wrapper/sudoers inode 不变）、失败恢复前版、旧批准不匹配/旧 CLI 链接拒绝、dirty/坏摘要/未知规则/错误入口拒绝。它执行的是合成发布载荷，未执行真实 Linux 安装；root 后续需要同 SHA 真实发布包及 Ubuntu 验收。

原始日志：`.codex-audit/skillhub-admin/wrapper-tests-final.log`、`installer-tests.log`、`typecheck-final.log`；构建来源和 bundle 摘要在 `build3/sources.json`。首次以缺依赖的 C 工作树作为依赖根时构建失败；改用已安装依赖的根仓库仍从相同固定 Git 对象构建成功，没有安装包或改原实现。

## 首次安装与版本更新候选

生成准备命令（只写全新输出目录，不安装）：

```sh
python3 -I deploy/alicloud/prepare-skillhub-admin-install.py /absolute/clean-release /absolute/new-install-bundle
python3 -I deploy/alicloud/prepare-skillhub-admin-install.py /absolute/next-clean-release /absolute/new-update-bundle --previous-bundle /absolute/previous-install-bundle
```

必须使用包含本版 wrapper/sudoers、skillhub-review 入口及 bundle 的干净发布包。生成器逐文件核对 release manifest，还要求规则与本版源码一致；输出 artifact.json、四份载荷、固定 `install-skillhub-admin.sh`。上传目录和 root 暂存目录由批准记录摘要派生，脚本不接受运行参数来改变路径/发布/命令。

首次脚本要求四个目标均不存在，安装前后 visudo 校验；失败清除本次新目标。更新脚本要求当前 release 为本次明确批准的版本，且四个已安装文件匹配前一候选摘要。它只写 CLI 与批准记录，最后写批准记录；wrapper/sudoers 不重装。它们若有变化，生成器拒绝将变化夹带进更新，需单独审查新的安装方案。更新中暂时不匹配时 wrapper 关闭；失败保留 root staging 的前版副本并尝试恢复，底层恢复 I/O 也失败时须人工处理，不能承诺任意磁盘故障都自动修复。

每次发布仍需明确批准新的 SHA/manifest/封存 CLI，不能自动信任 olume-admin 上传的文件。这里减少的是重复安装规则的范围，没有新增“自行批准任意版本”的 sudo 权限。脚本本身只作为可审查候选，未上传服务器或给用户下发系统安装命令。本轮没有生成面向实际 current 的安装包。

code-simplifier 复核保留成熟主机边界，独立解析/投影/生成器；不抽通用 root 管理框架，不改既有 market26 规则，不把 Nginx 200 MiB 策略或 OAuth29 工作混入。根版本、公共文档和正式产物由 root 串行维护。
