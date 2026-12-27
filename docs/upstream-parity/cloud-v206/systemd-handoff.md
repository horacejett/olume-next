# 两版站点、systemd 交接与可恢复备份

后续进展见[新版发布器、管理锁与失败恢复](guarded-cli.md)。本文保留当轮验收范围及当时的入口限制。

2026-12-27。仅对独立 Ubuntu 回环中的合成环境执行。线上站点、服务、安装材料、用户目录和恢复计时器均未访问或修改。验收沿用[固定发行清单](release-drain.md)和[停签及停接方案](legacy-nginx.md)，不重建已确认的候选包。

## 两种站点原件

[生成器](../../../deploy/alicloud/bot-handoff-site.py)只接受下表两种精确组合。缺片段不能被当作旧站点。两版都完整保留原先的账户、模型和裸路径路由。测试程序同时对照三份固定运行包，分别是 `75d9fe63` 主服务、`66dd629d0d` 独立 BOT 及 `4cbdccb18a` 候选。

| 站点 | 原件 SHA-256 | 交接候选 SHA-256 |
| --- | --- | --- |
| 独立 BOT 初装、无桌面 include 和片段 | `340752fc3d6dbf750ff02bba5651d094c15f659a82f9bbc9adfe6f568defab49` | `be260691ee665ddb4e8f16b4504e14229089648aae063da3b989f9ed6e684144` |
| 含桌面 include 及已批准 4 MiB/s 片段 | `ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00` | `21d4f553deee979fba95e3de43feb22f5e90bcffabfc2e2ec6c6dae6e37654b6` |

临时 Nginx 配置只在 127.0.0.1:18793 接收 HTTP。合成测试不依赖站点证书、DNS、日志或桌面安装包。正式 Nginx 的测试和重载权限未进入此脚本。

## 运行及拒切条件

[隔离宿主](../../../scripts/bot-systemd-rehearsal.py)仅接受私有临时目录、Linux 普通 UID、仅回环的网络命名空间和精确的三份清单。入口由[发布包演练](../../../scripts/bot-sqlite-release-smoke.mjs)调用。最初用既有同库兼容流程写入合成历史消息、附件和执行回执。两卷停写后再独立启动以下阶段。临时单元均使用随机前缀和调用者 UID，有运行时间上限，退出后回收。

1. **可读备份**　复用[双卷快照](../../../deploy/alicloud/olume-split-backup.py)的 `capture_volume` 排除过期 JSON、锁和临时登录目录。采用候选 `full-backup.mjs` 的独立工具能力，以精确的旧账户发布包和 `--snapshot-data` 创建加密备份。核验五个文件，包含账户数据、账户配置、两份 BOT SQLite 及附件。损坏副本与用另一版账户包恢复均须失败。正确归档必须通过完整校验、同版空目录恢复、撤销原登录会话和新旧 BOT 两份 `bot-storage.mjs check`。临时恢复目录随即清理。归档路径、设备号、inode、ctime、长度、权限和所有者组成后续复核依据，文件指纹不能替代读取及恢复。
2. **真实单元与多 worker**　systemd 以普通 UID 启动 Nginx、旧账户入口、旧 BOT 和只返回匿名 401 的合成模型入口。绑定单元文件、运行用户、PID、启动时刻、cgroup、InvocationID、命名空间与作业状态。复用[原多进程退场检查](../../../deploy/alicloud/bot-cutover-deployment.py)。两个 worker 中保持一个 WS 握手，旧代不能全部退场时明确拒切。测试端主动断开后才等待旧代全部消失，检查新代数量、复原站点，再重新启用交接站点。每次替换临时站点都执行 `nginx -t` 并向本轮主进程发送 HUP。
3. **异常挂起**　仅对本轮临时 BOT 进程的 pidfd 发送 SIGSTOP。确认 systemd 仍显示 active 时，进程状态检查和 250 毫秒就绪检查均无法通过。SIGCONT 后同一 PID 恢复。另用单元测试检查正在排队的作业、进程代次变化、异常控制 PID、意外 drop-in、迟到的就绪回执等。
4. **管理锁与原库切换**　[检查模块](../../../deploy/alicloud/bot-release-guard.py)持有与既有管理入口相同机制的非阻塞排他文件锁。临时锁文件不接触正式管理锁。签发关闭后要求单调时钟和墙钟均经过 306 秒。五个 BOT 入口停接后复查连接、七类任务、授权桥、服务代次、SQLite 身份和写锁。保留 11 秒额外静默期。票据等待及停接的用户影响与[上一轮](legacy-nginx.md)一致。
5. **失败与回退**　复用[同库发布器的实际切换函数](../../../deploy/alicloud/switch-bot-sqlite-release.py.template)。演练仅映射临时目录、单元和普通 UID。新增停机前复核在写入 pending 前及实际停止之前运行，重入时也必须再次复核。故障分支置于现有停启和回退代码之外。这样第二次检查拒绝时不会误停原服务。错误候选用合成失配授权配置，预期保持未就绪并回到原版本。之后再验证正向切换、显式回退与旧代证明失效。

## 本地复验

云仓根目录，Node 22.22.3、pnpm 10.33.2。纯 Python 验收在 macOS 与 Ubuntu 均可运行。

```sh
python3 -IB deploy/alicloud/bot-handoff-site.py original-candidate | shasum -a 256
python3 -IB deploy/alicloud/bot-handoff-site.py candidate | shasum -a 256
(
  cd deploy/alicloud
  python3 -B -m unittest test_bot_guarded_switch test_bot_release_guard test_bot_handoff_site test_bot_worker_install \
    test_bot_cutover_deployment test_bot_cutover_drain test_olume_split_backup
)
unset NODE_USE_ENV_PROXY
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/full-backup.test.ts \
  services/bot-worker.test.ts services/bot-worker-drain.test.ts services/bot-auth-bridge.test.ts \
  services/companion-cloud/execution-preflight.test.ts services/companion-cloud/media.test.ts
```

以下命令只在专用 Ubuntu 验收机的独立网络命名空间中以普通用户运行。只启用回环，使用临时私有 HOME 和 TMPDIR。需要隔离机具备创建及停止本轮随机命名 transient service 的权限。代码仅通过 `sudo -n systemd-run` 和 `sudo -n systemctl stop` 管理这些单元。应用与测试本身均不以 root 身份运行。演练只接受表中站点对应的固定包，不得映射实际生产目录。三个目录均按照[构建步骤](release-drain.md)从干净的固定源码生成。

```sh
account_sha=75d9fe634da11c5ba50120cfc4d7b6aa4af73e07
bot_sha=66dd629d0d5595d43170efc6369b413349464b55
release_sha=4cbdccb18a147fb2d547e8569990219414c7c207
for mode in --systemd-preflight --systemd-original --systemd-desktop --systemd-cli-apply --systemd-cli-rollback
do
  node scripts/bot-sqlite-release-smoke.mjs \
    "$bot" "$release" "$bot_sha" "$release_sha" "$release" "$release_sha" \
    "$mode" --account-release "$account" "$account_sha"
done
```

`--systemd-preflight` 现包含异常重启及中断后恢复演练。其余四种模式分别进行完整等待，覆盖故障恢复或按明确方向提交。独立的预检结果不能充当正式切换证明。

## 实测证据

- macOS 与 Ubuntu 的 [发布器测试](../../../deploy/alicloud/test_bot_release_guard.py)、站点、旧安装器、退场与双卷备份合计各 53 项通过。云仓类型检查和六文件 82 项回归通过。
- 预检在隔离 Ubuntu 成功生成包含合成附件的五文件归档。错误恢复版本与损坏副本均拒绝，空目录恢复后两版 BOT 均可核验。持有一个未认证的测试 WS 时，旧 worker 无法立即退场，预检按超时拒切。主动释放测试连接后重新读取新旧代次，站点退回原件再切向候选。SIGSTOP 时 systemd 仍报告 active，进程状态及就绪请求各自拒绝放行，SIGCONT 后同一进程恢复。首次验收进度行与最终结果混用标准输出，导致外层 JSON 解析失败。将进度行改至标准错误后重跑通过。
- 旧站点与含桌面更新引用的站点分别在独立网络和临时目录运行，两次都得到 `switchedAndRestored: true`。每次真实等待 306 秒及 11 秒。写入 pending 后故意拒绝第二次复核，原进程未被停止。下一次同动作重试注入错误授权配置，候选就绪为 503，发布函数恢复来源版并记录 recovered。随后正确切到候选、显式回退旧版，两次记录 done。两个数据库文件的设备号及 inode 不变，账户和合成模型进程代次保持。前一代证明在切换及退回后均失效。站点恢复到本轮回环原件，五个入口不再停接。确认无残留临时单元，删除临时工作目录后恢复专用实例原停机状态。

## 适用边界

- 本轮在 Ubuntu 24.04.4 arm64、systemd 255 和 Nginx 1.24.0 运行。临时单元映射到同一普通用户。真实宿主的不同服务 UID、文件所有权、起停守卫、资源限制、恢复定时器与整机重启均待另行验收。临时单元未设自动重启，真实 BOT 单元的 `Restart=on-failure` 必须纳入后续编排。
- 新增检查以库函数供隔离宿主调用。现有安装器 CLI 仍使用原固定材料、原管理锁和原站点校验，未接入新检查链。未提供跳过正式站点摘要、预装材料、固定用户或管理权限的命令。含桌面 include 的站点仍会被原安装器拒绝。正式接入还须审查固定安装清单及批准软件包，在管理锁内核验实际站点、两卷备份与恢复策略，建立中断后的持久化复核和失败撤回流程。
- 可读备份只针对本次生成的合成归档。不能推断生产备份的时效、恢复时间和权限，也无法恢复快照后的改密、停用、撤权、下架等决策。真实旧进程仍无内部在途请求计数，异常慢存储、未完成写入、长时间调度暂停及其他本机旁路需要独立核验。
