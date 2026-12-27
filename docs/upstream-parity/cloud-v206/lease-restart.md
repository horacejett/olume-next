# 同账号单向交接租约与队列重启

2026-12-27，云仓 `5b98f39f91`。延续[跨版本交接](model-sharing-integration.md)和[插件选机五阶段](cold-handoff.md)，补齐新版接收端队列的独立进程验证。所有连接仅在本机回环。无服务、协议、数据库、依赖或部署变更。

## 复用范围

- 上游 [v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 为 Apache-2.0，Copyright 2026 XD Inc.。核对桌面 Git 导出的 LICENSE、NOTICE 与 pnpm 实际安装锁文件，固定 `378ab54673f573e26bcc5df30349efd6f45787bc`。旧接收端为 `e9feb7e392d302244e48da6df0acd622ff89a8ce`。桌面当前基线 `f75be3f761` 的交接、队列持久化和选机守卫模块与新版导出相同。
- 同账号原协议已由统一宿主 `services/runtime.ts` 和 `services/device-link/index.ts` 接入。云端只在已登录设备之间转发 `maker:session:handoff`。选机由 [plugin-automation-host.ts](../../../services/device-link/plugin-automation-host.ts)按账号及插件键协调。普通任务授权由两端签发、检查和结算，云端不代答，服务重启不会恢复桌面内存授权。
- [脚本](candidate.mjs)从主进程 `maker-ipc/register.ts` 直接取接收资格查询、当前连接校验及旧端反查接线。收发使用 `sessionHandoffRemote.ts`、`sessionHandoffIpc.ts`、`sessionHandoffCore.ts`、`taskActionLease.ts`、`remoteTaskActionReceipt.ts`。复用 `agentInputQueueSnapshotsPersistence.test.ts` 的消息构造和 [Device Link 回环](candidate-relay.ts)，按 [新端原测](candidate-lease.ts)执行入队前复查及续租。未加载完整 Electron、插件或模型。
- 首轮桌面工作树正在增补下一批依赖，工作区锁文件与历史候选不匹配。实际安装快照 `node_modules/.pnpm/lock.yaml` 与候选锁文件的 Git 对象同为 `c14f68e0837ffeccd30411e6850574576ea5ae6d`，改为严格比对此快照。旧版入站开关只认布尔值，新版另有不可回信原因。仅给新接收端装入新版参数，卸载时调用注册返回的注销函数。旧端回连校验和测试末尾零监听器断言均保留。

## 实测路径

1. 两台本地合成设备使用独立 SQLite 文件、同账号两次登录和各自的 WS 连接。按 [write 和 takeover](candidate-cold.ts) 使 A 的插件任务在运行中停止，B 将选机版本从 1 改为 2。30 秒有效期内 B 被拒，模拟时间到第 31 秒后执行一次。A 的在途快照在第 61 秒恢复成中断，未再次派发。
2. A 声明关闭入站远控，只开 A 到 B 的链路。反向建链或调用均使测试失败。普通会话协商 `taskActionLease: 1`，正文只入队一次，重复请求返回 `DELIVERY_UNKNOWN`，来源记录不可回信。共享和插件来源行均无单向租约声明。实际发送端生成续租报文，B 当场确认，无未知或结束的回执。
3. 后续三次独立启动分别执行断线、重放、核验。各自重新登录。只保存合成续租报文模拟迟到，不传递授权闭包、发送端回执表或登录令牌。首次重启距成功入队仅一秒，早于 25 秒新鲜期。每次重读队列的来源、正文、交接号和需授权标志均保留。迟到续租只返回该号为 `unknown`，前后均报 `TASK_ACTION_AUTHORIZATION_REQUIRED`，无二次入队。已读提交后丢回执，重连仅补余下操作，新活动拒绝旧条件写。
4. [第六个进程](candidate-dispatch.ts)复用原桌面 `agent-input-coordinator.test.ts` 的真实协调器、恢复暂停和派发守卫。直接只读 B 持久库中的同一队列。恢复时暂停，主人主动输入后丢弃已失授权的自动项，仅主人新消息到达合成执行端。此步不回写数据库，前五步已通过桌面原加载器检查快照。

## 复跑

macOS arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。云仓根目录执行，`OLUME_CLIENT_SOURCE` 指向含上述提交和已安装依赖的桌面仓。测试数据和临时源码在结束时清除。

```sh
unset NODE_USE_ENV_PROXY
suite=docs/upstream-parity/cloud-v206
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 \
  services/device-link/plugin-automation-host.test.ts services/device-link/service.test.ts services/runtime.test.ts
bash "$suite/desktop-lease.sh" "$OLUME_CLIENT_SOURCE"
node "$suite/candidate.mjs" "$OLUME_CLIENT_SOURCE" --cold-only --integrated --typecheck
node "$suite/candidate.mjs" "$OLUME_CLIENT_SOURCE" --lease --typecheck
```

云端 3 文件 70 项通过。两份桌面快照各 175 项交接用例及 4 项中继回环通过。新旧接收端各通过五个独立启动阶段，每阶段只选一个测试。新版协调器按名称选 3 项通过，包含 2 项原测和 1 项 SQLite 回环，另 605 项未选。云仓、两份桌面临时回环及新版协调器测试文件的类型检查均通过。各组有重叠。

未测真实双机、Windows/Linux、正式账户、IM、插件执行、完整 Electron 界面、物理断电或部署。原 30 秒主机租约的选机接口仍为独立云源码候选，正式启用前需同版打包、旧云不支持时的客户端降级、升级及冷恢复验收。单向交接要求双方桌面支持，旧端仍需反查。回退本轮仅需撤回测试与记录。
