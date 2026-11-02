# 市场审核受限管理入口候选（2026-11-03）

当前已完成本地 wrapper/sudoers 候选与 20 项验证，未安装 sudoers、未运行生产审核。A 仅维护新 `deploy/alicloud/olume-market-admin*`、对应测试和本报告；根负责持久 CLI 打包、版本、Nginx 与最终管理员安装。现有账户七项管理、备份 helper 和公共文档不改。

## 固定协议与来源

基于 C 未提交 WIP，HEAD `00fdcd5cbbab25e36b80343bffd27872e048ebcb`；02:27 锁定 `review-cli.ts` SHA-256 `69a50d6b54382544a4cdf475ac32ba829390ec02fb44feb987751697421e1a76` 与 `review-control.ts` SHA-256 `3ea55bca5cad0a0af7af4b526acdbf9361b1a42ffb5a5e2996f4322878f094fb`。这是 OLUME 自有本机控制合同，不声称来自私有上游审核后台。持续变化的市场其他 WIP 不改变此清单。

CLI 现合同：`node <review-cli> <absoluteDataDir> [commandFile]`。缺省只列 pending；有文件时解析严格 ReviewCommand，经固定数据目录中的 `review.sock` 发送 JSON。服务仅监听私有 Unix socket，目录必须由服务 UID 拥有且无组/其他权限；socket 0600；单请求最大 65536 字节、5 秒，响应有界。actor 由本机 UID 加前缀记录，不是用户会话的管理权限。

## 拟冻结的委派命令

wrapper 只接受下面一个 argv 动作；所有业务参数从有界 JSON stdin 取得，不接受文件、数据目录、Node 选项、脚本、环境文件或 socket 路径。未知字段、重复 JSON key、非有限数值、额外 argv 均拒绝。actor 由 wrapper 固定生成，调用者不能自报。

| wrapper 动作 | JSON 输入字段 | 控制合同 | 权限 |
| --- | --- | --- | --- |
| pending | 可选 after、limit(1–10) | action=pending | 只读 |
| inspect | pluginId、releaseId | action=inspect | 只读 |
| approve | pluginId、releaseId、expectedRelease、reason(nullable) | action=review, decision=approved | 写 |
| reject | 同上，reason 必须非空 | action=review, decision=rejected | 写 |
| list | pluginId、releaseId、reason(nullable) | action=listing | 写 |
| unlist | pluginId、reason(非空) | action=listing, releaseId=null | 写 |
| revoke | pluginId、releaseId、expectedRelease、reason(非空) | action=revoke | 写 |
| grant-submit | pluginId、accountId | action=submit-permission, ownerId=accountId, allowed=true | 写 |
| revoke-submit | pluginId、accountId | action=submit-permission, ownerId=accountId, allowed=false | 写 |

pluginId 使用实际存储 `c` + 24 位小写字母数字；release/account 使用 UUID。expectedRelease 为 inspect 返回的精确 `{releaseId,sha256,displayUpdatedAt}`，releaseId 必须与请求相同；SHA 为 64 位小写 hex，时间为服务生成的 UTC ISO 毫秒值。不能以 membershipId 代替内部 accountId 授予 submitter。

只读、写操作分别定义 sudoers Cmnd_Alias，但均只允许 `olume-admin ALL=(olume)` 的精确动作；不允许 root、通配参数、任意 Node/Python/shell、restore、服务启停、上传包或直接改 JSON。批准与上架是独立动作，wrapper 不连做、不自动重试写请求。写请求超时/断线时结果可能未知，先 inspect/pending 核对实际状态。

## 发布、身份与路径边界

候选固定安装路径：

- wrapper：`/usr/local/libexec/olume-market-admin`，root:root 0755，Python isolated 模式。
- Node：`/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node`，root 管理。
- 已批准 CLI 副本：`/usr/local/libexec/olume-market-admin-cli.mjs`，root:root 0644。根从已审发布 bundle 复制，wrapper 不生成或更新该文件。
- root 批准记录：`/etc/olume-cloud/market-admin-release.json`，root:olume 0640，固定 schemaVersion、release 名、sourceCommit、manifestSha256；无调用者提供的路径。
- 当前发布：root 拥有的 `/opt/olume-cloud/current` symlink，仅能指向 `/opt/olume-cloud/releases/<单段合法release>`，须与批准记录相同。
- 市场数据：`/var/lib/olume-cloud/data/plugin-market`；仅其固定 `review.sock`，不读取账户配置/密钥。
- 根已确认打包入口：`market-review.mjs`，内容仅导入 `./apps/account-service/src/market-review-cli.mjs`；实际 bundle 由根构建器提供。

必须核对 current 的 release.json 为干净发布、Node 22、真实 40 位 sourceCommit，manifest 本身的 SHA 与 root 批准记录匹配；entry/bundle SHA 与该清单一致，已安装 root CLI 副本与 bundle SHA 相同。**不从管理员可写的发布目录直接执行 Node 代码**：即使校验成功，检查后替换仍可能绕过；固定 root 拥有的 CLI 副本用于消除这条路径。current 切换到未批准发布时关闭管理入口，不能自动相信新 manifest 的自报散列。

维护影响：**每次 current 更新（包括只改其他云模块的版本），原批准记录都会使全部九个管理动作关闭，包含 pending/inspect**。发布流程需在管理员批准后安装对应 root CLI 副本、更新精确 release/commit/manifest SHA 批准记录，并确认服务实际运行该版，才能恢复管理通道。任一步尚未匹配时保持关闭，不自动更新批准、不执行发布目录副本、不回退旧 CLI。此限制只影响委派管理入口，不会由 wrapper 停止正常云服务或修改市场状态。回滚 current 同样需明确匹配的批准记录与数据兼容性审阅；不能用恢复旧批准记录绕过业务恢复边界。

wrapper 实/有效 UID/GID 必须为 olume，sudo 发起者为 olume-admin；固定目录逐层拒绝可写上级、符号链接/硬链接与不符属主。data/socket 由 olume 拥有，market 目录 0700、socket 0600。子进程清空环境，固定 cwd，无 shell，无 NODE_OPTIONS/LD/PYTHON/OLUME 覆盖。已验证 JSON 从匿名私有临时文件作为子进程 stdin 传给固定 `/dev/stdin` 参数，不接收任意命令文件路径。

此外通过固定 `systemctl show olume-cloud.service` 核对 active/running，使用 `/proc/<MainPID>/{cwd,exe,status}` 确认当前在线进程确实运行已批准发布、固定 Node 与 olume UID/GID；输入结束后再次 preflight，避免输入期间切版。wrapper 不启动/停止服务。数据目录依据 `docs/alicloud-deployment-2026-11-02.md:44` 和 runtime 的 `path.join(config.dataDirectory, 'plugin-market')`；总控已更正早先 HOME 根路径口误，本候选没有读取实际 `.env`。

## 验证计划与未完成项

实现落点：`deploy/alicloud/olume-market-admin.py`、`olume-market-admin.sudoers.example`；测试为 `test_olume_market_admin.py` 与仅用于测试的 `olume-market-admin-test-server.ts`。未添加任何 CLI 业务逻辑旁路，原 CLI 的 commandFile 参数使用固定 `/dev/stdin` 即可，无需修改 C 文件。

20 项测试全部通过、无跳过，包含：九动作映射与只读/写隔离、拒绝自报 actor/路径/额外和重复字段、精确 revision 与原因上限、账户 UUID 不接受 membership 文本、输出审阅和摘要、真实 invalid-argv 执行、真实 visudo 语法、实际 symlink/hardlink/可写文件拒绝、发布清单被修改或被自行重算仍不能绕过 root 批准/固定副本、UID/平台/sudo/环境与私有 socket 校验、在线进程 UID/Node/发布核对、匿名 stdin/清空环境、输出限额、真实管道输入限额、超时杀死本次子进程组、执行前切版拒绝且不重试，以及真实 Node 22 CLI→真实审核控制 socket 的九动作往返。

真实协议测试控制器仅记录合成命令并返回合成资料；不连接账户、市场持久正本或实际审核。主机 UID、root 安装属性、systemd/proc 正向边界在 macOS 以合成安装/属性模拟；**Ubuntu 主机实际委派及最终发布包尚未验证**。文件 I/O、子进程、超时、输入/输出和 Unix socket 均真实运行。最初 fixture 直接使用 macOS `/tmp` 别名且中间目录继承 wheel 组/可写 umask，预检按设计拒绝；修正夹具规范路径、主组及 0700 后通过，未放宽生产规则。第一次协议试跑误用了本机 Node 26，最终全 20 项已改用明确 Node 22.22.3 重跑。

实际命令（在 A 工作树，两个 bundle 均由固定 C 快照生成，无新依赖安装）：

```sh
pnpm exec esbuild .codex-audit/plugin-market-review/snapshot-fixed/services/plugin-market/review-cli.ts \
  --bundle --platform=node --target=node22 --format=esm --outfile=.codex-audit/market-admin/review-cli.mjs
# server.ts 是已跟踪 test-server.ts 的副本，仅把 import 绑定到同一冻结控制模块。
pnpm exec esbuild .codex-audit/market-admin/server.ts \
  --bundle --platform=node --target=node22 --format=esm --outfile=.codex-audit/market-admin/server.mjs
OLUME_MARKET_TEST_CLI=/Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/market-admin/review-cli.mjs \
OLUME_MARKET_TEST_SERVER=/Users/horacejett/Documents/OLume-cloud-worktrees/account/.codex-audit/market-admin/server.mjs \
OLUME_MARKET_TEST_NODE=/Users/horacejett/.cache/olume-next-tools/node-v22.22.3-darwin-arm64/bin/node \
python3 -I deploy/alicloud/test_olume_market_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-market-admin.sudoers.example
```

最终日志 `.codex-audit/market-admin/tests-final.log`：20 tests / OK；测试 bundle 来自 review-control/CLI 的上述固定散列。根合入后可将 build 输入直接换为正式 `services/plugin-market/review-cli.ts` 和 `deploy/alicloud/olume-market-admin-test-server.ts`，用最终 release 的 bundle 再验。code-simplifier 有限复核保留纯输入映射、发布核验、主机核验、子进程执行与输出投影分工；沿用账户 helper 的明确校验方式，不抽出共享模块影响已安装的账户入口。没有通用 shell 或新依赖。

当前 root CLI bundle 路径和最终发布 SHA 尚未生成，因此不填造可用批准记录，不生成可直接执行的生产 installer。最终管理员安装将与根 Nginx 精确 `/api/plugin-uploads` 限额候选一起审阅。安装脚本如需 shell，所有安全 guard 必须单独检查并立即失败，不用 `test A && test B` 依赖 `set -e`。

## Ubuntu umask 002 的合成权限修正

根报告云25最终 bundle 的 Ubuntu 检查为 19/20，`test_root_approval_pins_manifest_and_installed_cli_not_self_reported_hash` 在读取合成 manifest 时被 `FILE_NOT_APPROVED` 拒绝。A 在 macOS 显式设置 `umask(0o002)` 后复现同一失败；原因是测试写入的 entry/bundle/installed CLI/manifest 继承了组写权限。仅为这四个合成文件显式设置 0600，批准记录仍为原有 0640，生产 wrapper 与 sudoers 未修改。code-simplifier 复核保持直接的两处 chmod，不增加权限绕过或通用 fixture 框架。

同一 umask 002 下，本地实际 Node 22.22.3、CLI/control socket 的完整 20/20 通过、零跳过。证据：`.codex-audit/market-admin/umask-002-before.log` 与 `umask-002-after.log`。本次 A 未在 Ubuntu 重跑；该平台的最终 bundle 复验仍由根完成。
