# 市场审核受限管理入口候选（2026-11-03）

当前处于协议冻结/本地候选阶段，未安装 sudoers、未运行生产审核。A 仅维护新 `deploy/alicloud/olume-market-admin*`、对应测试和本报告；根负责持久 CLI 打包、版本、Nginx 与最终管理员安装。现有账户七项管理、备份 helper 和公共文档不改。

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
- 拟议根打包入口：`market-review.mjs`，内容仅导入 `./apps/account-service/src/market-review-cli.mjs`；实际 bundle 由根构建器提供，新增路径应保持这个约定或在整合时一次明确同步。

必须核对 current 的 release.json 为干净发布、Node 22、真实 40 位 sourceCommit，manifest 本身的 SHA 与 root 批准记录匹配；entry/bundle SHA 与该清单一致，已安装 root CLI 副本与 bundle SHA 相同。**不从管理员可写的发布目录直接执行 Node 代码**：即使校验成功，检查后替换仍可能绕过；固定 root 拥有的 CLI 副本用于消除这条路径。current 切换到未批准发布时关闭管理入口，不能自动相信新 manifest 的自报散列。

wrapper 实/有效 UID/GID 必须为 olume，sudo 发起者为 olume-admin；固定目录逐层拒绝可写上级、符号链接/硬链接与不符属主。data/socket 由 olume 拥有，market 目录 0700、socket 0600。子进程清空环境，固定 cwd，无 shell，无 NODE_OPTIONS/LD/PYTHON/OLUME 覆盖。已验证 JSON 从匿名私有临时文件作为子进程 stdin 传给固定 `/dev/stdin` 参数，不接收任意命令文件路径。

## 验证计划与未完成项

下一步在不改 C 工作树的前提下实现 parser、发布/UID/path 校验、固定 invoke 与 sudoers 候选，并用合成目录、真实子进程及 Unix socket 验证。要覆盖错 argv/字段/身份/权限、错误或变化的发布 SHA、symlink/hardlink、恶意环境、过大输入输出、超时/断线、只读与写动作隔离、精确 revision、不可用 socket以及固定 CLI 的实际协议互操作。

当前 root CLI bundle 路径和最终发布 SHA 尚未生成，因此不填造可用批准记录，不生成可直接执行的生产 installer。最终管理员安装将与根 Nginx 精确 `/api/plugin-uploads` 限额候选一起审阅。安装脚本如需 shell，所有安全 guard 必须单独检查并立即失败，不用 `test A && test B` 依赖 `set -e`。
