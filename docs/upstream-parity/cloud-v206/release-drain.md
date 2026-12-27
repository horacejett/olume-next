# 独立 BOT 首次交接、同库回退与在途工作检查

后续进展见[新版发布器、管理锁与失败恢复](guarded-cli.md)。本文保留当轮验收范围及当时的入口限制。

2026-12-27，全部为本地隔离验证。主服务和独立 BOT 分别固定版本，未部署。公开 [v0.1.206 的桌面和手机连接合同](realtime.md) 没有云端切换实现。本批复用云仓已有的 `452b4eedad`、`f2710ab4e5`、`5eb76b7b0c` 及其原测，沿用现有 SQLite、授权桥、WS、冷恢复和同库发布脚本。补齐控制断连竞态、不同版本的账户服务及旧进程首次交接演练。未增加依赖。

## 精确基线

本批对照整合者只读核实的线上运行版本。主服务的 `current` 指向 `0.1.49-75d9fe63`。独立 BOT 安装目录只有剪裁后的运行文件，五个入口及程序文件与本地重建包对应文件的哈希一致。表中的摘要来自重建的完整 `release.json`，只有主服务直接和在线清单比对。

| 角色 | 固定 Git 提交 | 文件数 | 清单 SHA-256 |
| --- | --- | ---: | --- |
| 主服务 | `75d9fe634da11c5ba50120cfc4d7b6aa4af73e07` | 185 | `544022b09bffd6ede2e00285fcd31ca58218e455bc91ad32b4024b04fee5e91c` |
| 独立 BOT | `66dd629d0d5595d43170efc6369b413349464b55` | 204 | `be319e1daf723539aa8f53395c6fec2f3da9042d9df699641ee2e162859aa42d` |
| 加入排空前的候选 | `7ae31da5b09bf6afd7ac0a5bc983281aa595e80c` | 210 | `75e83a3b47eb2636d398a9398013cbb29139bce14a3388d44423eb88a3bf87aa` |
| 合入排空的 0.1.55 候选 | `4cbdccb18a147fb2d547e8569990219414c7c207` | 210 | `54897c35e791bdccb83f991e45e644f113c916d4c0f09d0ef99b5c1b3eb3d162` |

历史记录中的 `f787524baf` 与当前账户服务差七个文件。旧主服务同版冷恢复 34 项、新候选同版 34 项、从真实主服务版本升级候选再冷恢复 37 项通过。Ubuntu 24.04 arm64、Node 22.22.3 普通用户在独立回环网络中复验。主服务保持运行，旧 BOT 切至 `7ae31da5b0` 再退回，健康与原登录身份各 75 次通过。两份数据库保留原 inode，新回复及附件可在回退后读取，旧版可以继续写入。该轮故意保留租约来核对兼容性，不能据此安排带任务切换。

## 固定候选 4cbdccb18a 的验收

四份清单的 `sourceDirty` 均为 false，逐文件复核 SHA-256。相比实际主服务，候选新增 25 文件、变化 19 文件，无删除。与 `7ae31da5b0` 相比只有独立 BOT、存储 CLI、统一宿主与完整备份四个打包文件变化。后续只调整演练和文档，未将新的源码提交号混作已验证产物。

- 类型检查和 74 文件 661 项回归通过。macOS 与 Ubuntu 的发布器定向测试各 21 项通过。仅覆盖安装脚本合成场景。
- 主服务同版与从 `75d9fe63` 升级的基础冷恢复分别通过 34、37 项。再用[设备联验](../../../apps/account-service/scripts/deployment-shared-task-smoke.mjs)复跑，同版 36 项、升级 39 项。合成桌面从未打开整机远控。恢复后带来源任务保持 `desktop` 且已关闭。原登录失效，同机重新登录保留选机版本 1 且没有主机资格。用版本 0 选机收到 409，版本 1 重新确认后变为 2，旧租在选机前后均无法续期。未调度真实插件。
- 最初选择的本机验收实例只有配置，发现需重新下载系统镜像后终止，改用现成 Ubuntu 24.04.4 arm64 独立实例。以下六组分别用新建的纯回环网络运行。每组保持账户 PID 不变，两份数据库 inode 不变，全部成功。完成后删除临时目录并恢复原停机状态。

| 主服务 | BOT 路径 | 验收重点 | 健康和持原登录身份各通过次数 |
| --- | --- | --- | ---: |
| 历史 `f787524baf` | 历史原四参模式，升级 `66dd629d0d` 后回退 | 历史话题、附件兼容 | 61 |
| `75d9fe63` | 旧 → 候选 → 旧 | 带租约兼容、附件回退 | 72 |
| `75d9fe63` | 旧 → 候选 → 旧 | 首次交接、失败恢复 | 119 |
| `75d9fe63` | 全部候选 | 同版排空、失败恢复 | 1545 |
| `4cbdccb18a` | 旧 → 候选 → 旧 | 首次交接、失败恢复 | 121 |
| `4cbdccb18a` | 全部候选 | 同版排空、失败恢复 | 1532 |

首次交接起初误将新握手断言套在旧版上。复核 `66dd629d0d` 后明确旧版必须缺失心跳字段，新版必须报告 20 秒。同版排空因 WS 存活拒切后等待 29 秒，跨过心跳期限，原连接仍能订阅并确认。首次交接或同版排空时，错误的合成授权桥均未激活候选。测试脚本只在恢复有效进程后重新放行。

## 进程内交接

- [只读 CLI](../../../services/bot-storage-cli.ts) 的 `work-counts` 用一次 [SQLite 只读事务](../../../services/companion-cloud/execution-preflight.ts)统计排队、执行中、请求停止、租约过期、停止时过期、延期、到期七类工作。只输出计数，退出码 0 表示快照全零，2 表示有工作，1 表示不可用。拒绝 WAL、锁冲突、错误身份或无法解析的状态。不删除写锁。一次空闲快照无法阻止下一刻领取。
- [独立入口](../../../services/bot-worker-server.ts)只在无外部网络的 Linux 普通用户、SQLite、显式 `--isolated-drain` 和 Node 父子进程 IPC 同时成立时允许演练。常规启动不开控制接口。新进程初始只接受存活检查，授权桥与空闲检查成功后才可激活。启动仍会执行原有对象清理，不能用于只读核验。
- [暂停控制](../../../services/bot-worker-drain.ts)每次转换都换代。授权返回后，[领取逻辑](../../../services/companion-cloud/model.ts)在新租约发放前复核暂停。重复回执、心跳、交付、停止及取消保留原校验。新消息仍能排队。暂停 30 秒自动恢复。父进程消失时，已暂停的原进程恢复领取，待激活的新进程立即撤销原代，迟到的授权结果不能将其放行。
- 提交前核对已接收 TCP、仍未结束的请求、WS、对象传输与未到期票据、两份库和目录的身份、写锁及工作计数。忙或不可用立即恢复。核对单调时钟和代次后同步关闭监听，进程正常退出且离线检查通过后才交接。已连接的客户端并不证明服务器已接收连接。半个请求头回归首次重跑暴露此时序差异，改为等待服务端实际收包后核验拒切。[控制原测及竞态](../../../services/bot-worker-drain.test.ts)与[计数原测](../../../services/companion-cloud/execution-preflight.test.ts)共 11 项连续八轮通过。

## 旧版本的限制

旧 BOT 没有进程内控制。既有账户切换代理只处理签发等指定路由，不能透传群聊 WS。本批新增[合成回环入口](../../../scripts/bot-loopback-ingress.mjs)，只向本机固定 BOT 端口透传测试连接。暂停后新请求收到 503，原连接得到保留。旧连接、运行任务和停止待确认任务均拒绝切换并恢复入口。确认取消且计数全零后，在入口仍关闭时停旧进程，校验原库，启动候选并先确认授权桥，失败则保留关闭状态，直到原版成功重开。旧 `ready` 实测只含 `actorId`，新端才有 `heartbeatSeconds: 20`。

轻量模拟限定独占流量且从未签发对象票据。后续[独立 Nginx 首次交接](legacy-nginx.md)补测了真实临时票据、停接、代次互锁与回退。旧进程仍无法证明没有断连后的授权请求或绕过测试入口的流量。正式切换前需解决这些观测缺口、系统等待队列和可读备份。不得以重复读零、强关连接或手动删锁替代。没有实机网络、真实 IM、生产代理及 systemd 全链证据。

## 复验命令

使用每个固定提交的干净工作树和冻结依赖，Node 22.22.3 与 pnpm 10.33.2。构建目录为源码树之外的全新绝对路径。各自执行构建后用含 `--device-continuity` 的最新演练脚本验证固定候选。省略此参数可跑基础组，支持未实现选机的历史产物。历史源码变量与[心跳复验](realtime.md)一致。

```sh
unset NODE_USE_ENV_PROXY
pnpm install --offline --frozen-lockfile
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud \
  services/bot-worker.test.ts services/bot-worker-drain.test.ts services/bot-auth-bridge.test.ts \
  services/runtime.test.ts services/speech-cloud/transport.test.ts services/full-backup.test.ts
python3 -B deploy/alicloud/test_bot_worker_install.py
node scripts/build-release.mjs "$release"
node apps/account-service/scripts/deployment-smoke.mjs --cloud --device-continuity --release "$release"
node apps/account-service/scripts/deployment-smoke.mjs --cloud --device-continuity --release "$release" --from-release "$account"
```

在新的 Linux 网络命名空间只启用回环，以普通用户运行[同库脚本](../../../scripts/bot-sqlite-release-smoke.mjs)。`account`、`bot`、`release` 分别为旧主服务、旧 BOT 和本轮完整候选目录，`*_sha` 必须是对应完整 Git 提交。旧四参数模式仍用于 12 月 8 日的旧话题索引升级演练。以下第一组测兼容性，第二组测首次交接，第三组测新进程之间的暂停、激活和回退。

```sh
script=scripts/bot-sqlite-release-smoke.mjs
node "$script" "$bot" "$release" "$bot_sha" "$release_sha" "$release" "$release_sha" \
  --account-release "$account" "$account_sha"
node "$script" "$bot" "$release" "$bot_sha" "$release_sha" "$release" "$release_sha" \
  --legacy-handoff --account-release "$account" "$account_sha"
node "$script" "$release" "$release" "$release_sha" "$release_sha" "$release" "$release_sha" \
  --isolated-drain --account-release "$account" "$account_sha"
```

## 发布边界

共享任务来源保留、插件选机及租约的服务端新增行为需要更新主服务。[既有主管理器](../../../deploy/alicloud/olume-admin.py) 的 `activate-cloud` 会停启主服务，失败时保留人工复核状态。新 BOT 心跳需要单独切换独立 BOT。仅更新主服务不会改变它。现有 [BOT 产物构建器](../../../deploy/alicloud/prepare-bot-worker-install.py)要求上一版获批安装材料中的 `artifact.json`、固定安装器和启动守卫。材料齐全后才可用以下命令生成独立阶段目录。

```sh
python3 deploy/alicloud/prepare-bot-worker-install.py sqlite-release \
  "$release" "$previous_bot_stage" "$new_bot_stage"
```

[切换模板](../../../deploy/alicloud/switch-bot-sqlite-release.py.template)仍沿用原停启流程，未集成上述隔离演练控制。主服务与 BOT 的生产安装、切换和回退均未执行。
