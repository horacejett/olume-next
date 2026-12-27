# 独立 BOT 旧进程首次交接的隔离验证

后续进展见[新版发布器、管理锁与失败恢复](guarded-cli.md)。本文保留当轮验收范围及当时的入口限制。

2026-12-27。只验证本地可逆流程。没有连接服务器、生产流量、用户数据或实际 IM。线上主服务、独立 BOT、Nginx、恢复计时器及安装入口均未修改。

后续[临时 systemd 单元与双 worker 验证](systemd-handoff.md)覆盖无桌面引用和有桌面引用两种原件、进程挂起、备份试恢复与停机前复核。本文保留单 worker 验收边界。

## 入口与站点校验

旧发布 `66dd629d0d` 的独立 BOT 监听本机 8793，主服务 `75d9fe63` 和模型入口分别在 8787、8790。两份 SQLite 由独立 BOT 持有。使用[已逐文件核验的原包与候选包](release-drain.md)，候选仍为 `4cbdccb18a`，本次仅改离线演练。桌面和手机 [v206 连接合同](realtime.md) 没有服务端切换流程。

[旧发布器](../../../deploy/alicloud/switch-bot-sqlite-release.py.template)要求现站与当初 BOT 拆分清单的整站摘要一致。[桌面更新上线](../../desktop-updates-2026-12-27.md)增加了一行 include，旧条件如今会拒绝该站点。本批保留原发布器的拒绝行为。严禁临时移除桌面 include、替换原清单或跳过校验。

[离线生成器](../../../deploy/alicloud/bot-handoff-site.py)复用已有的模型、签发观察与 BOT 站点生成函数。重建旧快照时必须排除模板后来补齐的独立 `/api/plugin-uploads` 128 MiB 配置段。只在合成输入中处理这个差异，现网原貌由已批准摘要约束。若改动任何字节均须重新核验。没有向现站增加上传入口。

| 校验对象 | SHA-256 |
| --- | --- |
| 拆分时的原站点 | `340752fc3d6dbf750ff02bba5651d094c15f659a82f9bbc9adfe6f568defab49` |
| 加入唯一桌面更新引用后的站点 | `ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00` |
| 保留 4 MiB/s 的桌面片段 | `a787ca6a646eac88ce5082f292bb7f35cd120acf3ca9f265db614cf839b7817a` |
| 仅供评审的交接站点 | `21d4f553deee979fba95e3de43feb22f5e90bcffabfc2e2ec6c6dae6e37654b6` |

仅增加一个 URI 映射和五处 BOT 入口的标记检查。去掉这些新增行可逐字节得到现站。Nginx 实际运行的是以该候选生成的回环变体，使用单 worker、HTTP 18793、私有临时目录和禁用日志。保留代理头、路径匹配与桌面路径规则。未启动线上 TLS、DNS 或其他站点。

## 维护影响与取消条件

| 交接阶段 | 允许的业务 | 拒绝或退回条件 |
| --- | --- | --- |
| 正常 | 临时目录中 `admit` 和 `issue` 同时存在，五条 BOT 路径均使用原代理 | 标记缺失时按较窄范围处理，不回退到账户服务 |
| 停发新票 | 保留原对象 PUT、GET、头像读取、已上传媒体的 complete、普通消息、既有 WS、邀请页。观测前必须确认旧接入空闲 | `/api/oss/presign-put` 与 `/v1/conversations/<id>/media`、`…/media/<id>` 返回 503。至少 306 秒不能新建上传或另取下载链接。等待期间可撤回，重新开始必须重新计时 |
| 停止接入 | 账户、模型、设备、桌面更新保持原路由 | 五条 BOT 路径均拒绝新请求，含 WS 握手、上传下载、头像和邀请。遇到已接收的连接、运行中或停止待确认任务，本轮撤销停接并恢复原进程，不强断 WS。该阶段仍保持停发新票 |
| 提交前复核 | 现有账户进程继续服务 | 两次读七项工作计数。中间额外等待 11 秒，再查监听、控制代次、程序指针、两份 DB 身份及写锁 PID。旧版无法证明已无迟到请求，此等待仅覆盖正常调度下的合成请求。BOT 停接时间还包括离线查库、启动及健康验证 |
| 切换与回退 | 候选授权桥与就绪验证通过后恢复普通请求，随后验证历史读取。激活失败保留停接。原版回到同两份库后能继续写入 | 旧确认、换锁、改变配置、异常退出或代次不符均不得直接放行。只有确认服务可用才恢复签发。候选已写入的记录需要保留 |

旧版 [签发与校验](../../../services/companion-cloud/objects.ts)的有效期最多五分钟，受账户会话过期限制。对照 `66dd629d0d` 的 `services/companion-cloud/index.ts`，普通请求可能先后两次验证登录、一次资料或设备检查及两次授权复核。[授权桥](../../../services/bot-auth-bridge.ts)每次缺省超时两秒。服务检查关闭、请求中断与响应销毁状态后才提交。文件系统阻塞、调度暂停、进程异常及外部绕行不受这段计时证明覆盖。

[回环入口](../../../scripts/bot-nginx-ingress.mjs)使用双时钟确认静默期。复核 Nginx 主进程、单 worker、账户进程的 PID 与启动代次，以及启动标识、清单和配置。[交接锁](../../../scripts/bot-ingress-lock.mjs)在演练专用目录使用 Node 自带 SQLite 排他事务，独立于两份 BOT 业务库。私有进度文件经刷新、原子替换和目录刷新后再增开放标记。控制者退出可释放锁，同代重取锁后检查原记录与标记，保持停接。绑定变化、文件替换、损坏或不一致时拒绝推进，需复核后再恢复。此锁不能替代生产的 `/run/olume-admin.lock`。

## 复验

在本地 Ubuntu 24.04.4 arm64、Node 22.22.3、Nginx 1.24.0 运行。使用独立进程、全新临时目录、随机生成的合成身份和纯回环网络。宿主无需启动 Electron 或接入真实 IM。按[构建步骤](release-drain.md)准备固定包。以下命令在云仓运行，`account`、`bot`、`release` 为三个完整发行目录。

```sh
python3 -IB deploy/alicloud/bot-handoff-site.py candidate | shasum -a 256
python3 -IB deploy/alicloud/test_bot_handoff_site.py
python3 -IB deploy/alicloud/test_bot_worker_install.py
node --test scripts/bot-ingress-lock.test.mjs
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 services/bot-worker.test.ts \
  services/bot-worker-drain.test.ts services/bot-auth-bridge.test.ts \
  services/companion-cloud/execution-preflight.test.ts services/companion-cloud/media.test.ts
```

以下两项只能在单独创建、仅启用回环的 Linux 网络命名空间内以普通用户运行。用 Nginx 的发行版默认路径 `/usr/sbin/nginx`。测试脚本自行创建临时的 `nginx.conf`，不加载系统站点。

```sh
node --test scripts/bot-nginx-ingress.test.mjs
account_sha=75d9fe634da11c5ba50120cfc4d7b6aa4af73e07
bot_sha=66dd629d0d5595d43170efc6369b413349464b55
release_sha=4cbdccb18a147fb2d547e8569990219414c7c207
node scripts/bot-sqlite-release-smoke.mjs \
  "$bot" "$release" "$bot_sha" "$release_sha" "$release" "$release_sha" \
  --legacy-nginx --account-release "$account" "$account_sha"
```

## 实测结果

- 站点四项、[交接锁六项](../../../scripts/bot-ingress-lock.test.mjs)在 macOS 与 Ubuntu 均通过。另在 Ubuntu 启动临时 Nginx 与三个合成上游，[详细路由与提前撤回](../../../scripts/bot-nginx-ingress.test.mjs)通过。覆盖停签期间新上传申请和另取下载链接返回 503、原传输和消息仍到 BOT、裸路径和账号设备仍到账户、模型仍到独立上游、缺失桌面清单仍返回 404。刻意改动临时配置后撤回被拒，恢复原配置才能重新开放签发。
- 对独立控制子进程执行 SIGKILL，确认第二个进程不能同时持锁，原进程退出后同代可以重新取得锁，旧计时仍不能提前放行。模拟墙钟回退、单调时钟尚差一毫秒、锁文件替换、进度损坏、标记变化和绑定变化均未发出切换许可。两个时钟的边界用受控时钟验证，下面的 Nginx 交接使用真实时钟。
- 三个固定发布包配合真实临时 Nginx，首轮只加入口，账户健康与原登录身份各 16,322 次成功。第二轮加入互锁，在关闭原进程后重新取得控制权，入口保持停接，账户两项各 16,872 次成功。两轮的旧票据均可在停发后传输并完成，306 秒后 PUT 原地址返回 403。运行中任务、待停任务、存活 WS 均拒切，原订阅和消息读取可继续。错误的合成授权桥不能激活候选，旧版恢复后能读取新增消息并继续写入。
- 最终脚本复跑同一完整流程，增加锁文件身份、双时钟、来源清单、11 秒停接等待与两份写锁复核。原库回退、恢复签发和恢复写入通过，账户两项各 17,434 次成功。另用主服务包误作来源 BOT，按预期在启动前拒绝。Ubuntu 路由与互锁七项另连续三轮通过。全部临时目录已清理，专用实例已恢复停机。
- 云仓类型检查、BOT 相关 5 文件 39 项与既有安装器 21 项通过。新脚本再跑原同库兼容模式、轻量首次交接、同版排空，账户两项分别各 67、121、1,661 次通过。上述次数是演练期间的连续检查，不能据此推断生产容量或延迟。

## 上线前仍须补齐

- 复核真实运行版本、五个 BOT 文件、原站和片段、原拆分安装材料、备份可读性及运维窗口。运行目录需受信任管理者持有，Nginx 可遍历并检查通行标记，不能写入。不可照搬演练里管理和 Nginx 使用同一普通 UID 的目录权限。重启丢失运行标记会使 BOT 停接。
- 实际站点启用新规则需平滑重载并等待旧 worker 自然退出，防止旧路由继续签票。复用[既有 worker 退场证明](../../../deploy/alicloud/bot-cutover-deployment.py)，超时应撤回原配置。真实代理的全部 worker、系统等待队列、其他本机直连、健康检查与重试必须纳入核验。
- 旧版没有进程内暂停或未完成授权计数，脚本的 306 秒与 11 秒只在已限定的独占入口下有效。线上需另行解决异常挂起、未完成上传落盘和授权等待，确认服务管理器不会在半切换时自动启动错误版本。现有安装器只接受旧站点，未接入新的站点摘要、交接进度、异常回退及外层管理锁。未演练真实 systemd 生命周期和整机重启。
- Nginx 变更、临时停签与停接都影响用户。正式窗口必须明确可接受的失败请求范围、最长等待、拒切条件、恢复顺序和回退后验收。候选配置及测试锁均不可直接用于线上。
