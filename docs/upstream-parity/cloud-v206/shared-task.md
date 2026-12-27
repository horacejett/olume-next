# 共享任务来源、旧云重试及网页读取

2026-12-27，云仓基线 `031462f6ff387bf68e47084c531540efe9f272e6`。服务端和 SDK 均为开发候选，未部署。

## 来源和兼容范围

- 核对 [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)（Apache-2.0，Copyright 2026 XD Inc.）的 LICENSE、NOTICE 及实际执行文件。桌面 `main/device-link/sharedTaskHost.ts` 在建共享任务时读取本地会话来源。移动 `src/device-link/useSharedTasks.ts` 使用来源筛选，缺失时可能需要向主机读取会话。网页可通过同一份 `createSharedTaskApi` 解析列表、详情，来源字段没有授权作用。
- [共享 SDK](../../../packages/device-link/src/sharedTaskApi.ts) 复用上游 `create`、`list`、`get` 的来源投影、创建回执观察及原测。原 `optionalSessionSource` 函数抽至[独立模块](../../../packages/device-link/src/sharedTaskSource.ts)供云端复用。保留现有单账户接线，未声明其他网络的缺失列表、待确认来宾或代理能力。上游 `guestDelegation` 是桌面 `sharedTaskAccountCore.ts` 本地设置。
- [存储](../../../services/device-link/shared-task/persistence.ts)与[服务](../../../services/device-link/shared-task/store.ts)按公开消费者合同适配。创建 `POST /api/device-link/shared-tasks` 可附 `sessionSource`。省略表示未提供，显式 `null` 与字符串分别保存。最多 64 个 UTF-16 单元，拒绝控制字符和非字符串非空值。首次创建确定来源，重复创建不覆盖。列表和详情保留字段是否存在的语义。分享权限快照、组织、成员身份、设备路由、会话代次和邀请均不从此字段推断。
- SDK 仅在携带来源且旧服务明确拒绝参数时去掉字段重试一次，两次共用首次账号及区域。已观察创建回执、网络失败、其他错误或切换账号时均不再发起创建。新旧 SDK 会跳过无法识别的额外字段。旧端详情读取最多三位访客。新版解析器支持 v206 的 64 人快照上限，服务端仍只准新增至两位，历史状态继续允许三位，拒绝载入超出旧格式的成员状态。提高实际人数需先解决在用旧客户端读取问题。

## 真实入口和结果

1. 新增两项 HTTP 测试在修改前均失败。补齐后，身份隔离、缺省、空值、长度、来源损坏拒绝重载、旧快照及成员退出均通过。云端、统一入口和冷备 20 文件 398 项，Device Link SDK 54 文件 1130 项，云仓 `pnpm typecheck` 通过。
2. 上游 `sharedTaskHost` 107 项、`sharedTaskApi` 24 项、`sharedTask` 37 项、`cindyMakeSharedTasks` 18 项共 186 项通过。首次隔离目录缺少桌面 `renderer/lib/deepLink.ts`，从同一固定提交补齐后全部通过。SDK 专项使用独立配置，根 Vitest 配置只匹配服务端。
3. [跨版本回环](shared-task-loopback.ts) 2/2。原桌面 `SharedTaskHost.open` 使用原测的任务日志替身、真实 HTTP、已认证的回环 WS 和原跨端筛选器分别连接旧云及候选。旧云先返回 400，再以旧请求成功，断线后来源未知、主机不可查时不展示。新云直接成功，断线后能确认普通任务，无额外主机请求。旧 SDK 忽略来源，新 SDK 与上游原版结果一致。来宾离开后两端均拒绝继续读取。旧版加载器可在独立副本重读和保存新来源字段。此项使用旧云源码基线，未连接生产。
4. [真实 PKCE 回环](../../../services/device-link/shared-task/runtime.test.ts) 用合成账号和显式 web 回跳地址，未向外部浏览器跳转。以当前公开 `membership.id` 比较 `ownerAccountId`。网页读取本人主持的详情和来宾列表前后，权限文件逐字节相同。登出后列表及详情均 401。**来宾首次 GET 详情可能登记新设备并增加授权版本。** 仅读页面应先读列表并严格限定本人主持任务，再读取详情。来宾身份和列表中缺失的条目均不应调用该详情接口。
5. [单向租约复验器](desktop-lease.sh) 继续从 `8fee1ee372` 读取原测试夹具，临时副本改用本轮实际的服务和包源码树，避免历史脚本把服务绑定到旧提交。桌面两版各 175 项及 4 项中继回环均通过。未改桌面仓。

## 本机复跑

使用 macOS arm64、Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。`OLUME_CLIENT_SOURCE` 为持有 v206 和[旧端快照](lease-restart.md)的桌面仓。`OLUME_V206_SOURCE` 为固定上游源码导出，工作区链接指向该导出，Electron 用桌面原 stub。云仓根目录执行。

```sh
unset NODE_USE_ENV_PROXY
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 \
  services/device-link services/runtime.test.ts services/full-backup.test.ts
pnpm exec vitest run --config vitest.device-link.config.ts --maxWorkers=2 --testTimeout=30000
node docs/upstream-parity/cloud-v206/shared-task.mjs
bash docs/upstream-parity/cloud-v206/desktop-lease.sh "$OLUME_CLIENT_SOURCE"
vitest="$PWD/node_modules/vitest/vitest.mjs"
(cd "$OLUME_V206_SOURCE" && node "$vitest" run --no-cache --maxWorkers=1 --minWorkers=1 \
  packages/device-link/src/__tests__/{sharedTaskApi,sharedTask}.test.ts \
  packages/maker-shared/src/__tests__/cindyMakeSharedTasks.test.ts \
  apps/desktop/src/main/device-link/__tests__/sharedTaskHost.test.ts)
```

本批上线需要主服务接收新元数据和新版客户端发送来源。独立 BOT 与模型服务不参与该接口。新端在旧云保留降级路径。回退前仍需核对整套主服务的同版发布物、备份和实际授权状态，读取单个任务快照不能替代整站回退验收。未测真实 H5 代理、原生应用、Windows/Linux、真实账号或生产切换。
