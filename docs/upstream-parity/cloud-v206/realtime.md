# 群聊心跳与断线补读

2026-12-27。云开发分支以 `9bbabde3b8` 为起点，直接整合独立专项 [7956fd5542](https://github.com/horacejett/olume-next/commit/7956fd5542dfd30747235f8a7db5379f0f75e7c7) 的心跳及原测。另修复工作提示关闭时的本人游标恢复。未合入排空控制、系统脚本或预检接口，未部署。

## 服务与客户端

- [正式 v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87) 为 Apache-2.0，Copyright 2026 XD Inc.。核对 LICENSE、NOTICE、[桌面连接](https://github.com/makecindy/cindy/blob/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87/apps/desktop/src/main/maker-ipc/chatServer.ts#L1709-L1726)与[本人游标重置](https://github.com/makecindy/cindy/blob/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87/apps/desktop/src/main/maker-ipc/chatServer.ts#L1901-L1907)。本地桌面 `acc42fc479` 对旧服务保留缺字段时主动探测的兼容分支，连接监听器与上游同一 Git 对象 `6dc9eb3ee277b8c20765fbc1691a2554ab4f6a45`。
- [服务端](../../../services/companion-cloud/realtime.ts)在 `/v1/ws` 身份确认并成功发送 `ready` 后声明 `heartbeatSeconds: 20`，复用[现有保活函数](../../../services/speech-cloud/upstream/keepAlive.ts)及其[来源](../../../services/speech-cloud/upstream/transport-source.json)。每 20 秒发送原生 ping。沿用 8 秒 pong 等待期限，超时回收连接与名额。该期限来自本仓保活实现，公开客户端不规定私有服务器的期限。正常关闭清除计时器和监听器。原有鉴权、撤销、消息与 ACK 不变。
- v206 桌面会在工作提示关闭时继续保留本人游标。旧云实现对超前游标返回 `INVALID_INPUT`，原版会关闭并重复重连。新增测试先复现该错误，再沿用模型层已有 `CURSOR_AHEAD`，允许原连接从 0 重订。其他人游标仍返回 `PERMISSION_DENIED`。房间、HTTP 和过期游标合同保持原状。原[工作提示报告](../work-notifications-v180.md)中“默认 WS 错误语义保留”在此处更新，正式工作提示和安装保护仍关闭。

## 验收结果

- [心跳与游标回归](../../../services/companion-cloud/realtime-heartbeat.test.ts)使用真实 WS 和隔离时钟。JSON 及 SQLite 各用两个合成账户建群，访客已 ACK 后不回应心跳，连接在第 28 秒释放。另一设备写入两条离线消息，访客用一条一页的 HTTP 分页补读，再从页游标重订 WS。两条消息不漏不重，再次 ACK 后重订为空。原监听器跨五次心跳保持连接，屏蔽控制帧后第 45 秒判定静默。
- 独立真实时钟比较两轮 48.5 秒。旧版 `9bbabde3b8` 的 v206 监听器在 45.012 秒判定失联，启用本地兼容探测的连接收到两次 pong。候选两台设备各收到两次服务端 ping，保持在线，未启动兼容探测。
- Node 22.22.3、pnpm 10.33.2、ws 8.21.1，全仓类型检查通过。云端 72 个测试文件 649 项全部通过，包括独立 BOT、身份桥、完整冷备和传输。首次使用的 v180 目录缺移动测试模块，且 `NODE_USE_ENV_PROXY` 使 CLI 标准错误检查收到额外警告。改用完整的固定源目录并按现有脚本在测试子进程取消该变量后整组通过，未更改断言。
- 隔离导出 v206 时部分 Git 对象在本地缺失，通过同一公开提交的源包补齐，逐文件比对 Git 对象。按上游配置使用 Electron 测试替身。桌面 `chatServer.test.ts` 仅选 `realtime socket liveness|resumes the owner cursor`，7 项通过，其余 776 项未选。移动 `chatServerSubscription.test.ts` 原测 12 项通过，未运行原生应用。

在云仓根目录复跑。为 `OLUME_CLIENT_SOURCE` 指定含历史提交的本地桌面仓，`OLUME_V180_SOURCE`、`OLUME_V192_SOURCE` 和 `OLUME_V206_SOURCE` 分别指定该正式版本的完整纯源码绝对路径。

```sh
unset NODE_USE_ENV_PROXY
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/companion-cloud \
  services/bot-worker.test.ts services/bot-auth-bridge.test.ts services/runtime.test.ts \
  services/speech-cloud/transport.test.ts services/full-backup.test.ts
```

上线前仍需独立 BOT 同版发布包、SQLite 正反切换、在途工作排空、现有代理双向控制帧及真机网络切换验收。旧部署 `66dd629d0d` 不含此修复，保留本地兼容探测。无数据库迁移、无新依赖。实际账号及 IM 未接入。
