# 云端模型目录、分享执行与跨版本交接

2026-12-27 补验[新端单向租约队列的进程级冷恢复](lease-restart.md)，下文保留原日期的验证范围。

2026-12-26，macOS arm64，独立云仓 `codex/v206-cloud-model-sharing`。**两项可合并，隔离验收通过。** 候选只合入指定两项。模型目录增量保留，分享沿用现有同区域服务。未部署，未改变正式能力协商或桌面工作树。

## 合并与复用依据

| 角色 | 固定提交及核对结果 |
| --- | --- |
| 干净云主线 | `d900407761a9c9db81c808b12d5005503c9f44e4`，两个专项的共同父提交。独立云版本 0.1.55 |
| 先快进模型 | `72f24eb89b445283d41a82ee2aec9ff22522d69a`。[目录来源及网关行为](../cloud-v206-model/README.md)。保留 `@cindy/model-providers` 0.0.2 |
| 再合并分享 | `a51fb0e7646dbe780b27e0937c740aaf3c1817be`。[属主、来宾和执行机](provider-execution.md)。专项仅含验收代码与记录 |
| 合并提交 | `372bc07bcf88baee77f4419d8987cd727de7a411`。仅 CHANGELOG 与项目状态同一位置的新增文字需合并。`apps`、`packages`、`services`、根清单和锁文件与模型专项无差异，Device Link 与分享专项无差异 |
| 指定桌面正式与候选 | `92758c795e0db252f4b9ddbae94e6af3581a365d`、`378ab54673f573e26bcc5df30349efd6f45787bc`。本次固定这两版。期间桌面主线 `b38276de6c4ba2274588d5b3bd973fd18d003886` 已包含候选，`apps`、`packages` 和锁文件未变，未作为第三个新版重跑 |
| 旧端 | 模型用交付快照 `756e9dc19a27bff8dfc3f13819c10b1b56cb3e9b`，Codex 0.159.2。交接用尚无单向租约的 `e9feb7e392d302244e48da6df0acd622ff89a8ce`。两类旧端分开取证 |
| 上游 | [makecindy/cindy v0.1.206](https://github.com/makecindy/cindy/tree/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87)，`ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，Apache-2.0，Copyright 2026 XD Inc.，保留 LICENSE、NOTICE 与原测来源 |

## 分组实测

1. **统一入口 32、模型与账户 70、分享 106，合计 208/208。** 同一轮运行 10 个文件，含模型授权桥退出后登录与设备目录仍可用、退出登录断开中继、暂停成员撤权及服务重启。云仓 `pnpm typecheck` 通过。
2. **模型 12/12。** [验证器](../cloud-v206-model/verify.mjs)用三份桌面 Git 快照执行 `source.ts`、`active-catalog.ts`、`modelsSyncRefresh.ts` 与 `provider-route.ts`。分别接入旧云 0.1.46、原 0.1.55、新目录配 0.1.54 独立模型服务、合并候选。前三种组合在合成授权下仅列出对照型号 Sol。候选通过 `model-gateway.ts → new-api.ts` 授权交集后可调 Astra。三版均在两通道撤权后令目录返回 503，命中缓存，恢复后读取远端，均未恢复执行权。回退到旧目录不覆盖较新缓存。旧 Codex 离线样本未列出 Astra，个人订阅仍取决于自身清单。
3. **分享两组各 11/11。** [回环](provider-execution-loopback.ts)复用 `providerShareTaskExecutorCore.test.ts` 的重复交接、迟到回包和释放语义。第一组运行上游，第二组将来宾、名单、重连和 Device Link 替为桌面候选。运行前检查所有替换路径与正式版和原专项 `4fa2aba8b4dc936a925fc0812a52ebf41eb886b1` 一致，属主分配与日志均用上游。属主断线时不签发名额，重连须中止完成并取得新名单。同一会话再次交接指定原电脑。首轮误将两条属主回执当作两份有效授权，核对 `providerShareUsageStore.ts`、`providerShareDirectAllocationCore.ts` 与 `services/device-link/provider-delegations.ts` 后分层断言。旧代检查失败，新代有效，释放最新代一并清理两条记录，重复释放只转发一次。延迟点放在真实 WS 回包到达后、执行器收取前，实测迟到旧代释放不影响新代。
4. **同账号交接两版各 175/175，另各 4/4 中继回环。** [脚本](desktop-lease.sh)导出每版各 5 个原测文件，共 173 项，追加[旧发新收两项](legacy-sender.ts)。旧版 `sessionHandoffRemote.ts` 与回执模块接入新版 `sessionHandoffIpc.test.ts` 收件器。新端声明租约后旧端仍走回连。验证失败不入队，成功只入队一次，重复投递返回 `DELIVERY_UNKNOWN`，结清后重放被拒。这两个用例的传输由 IPC 测试端口提供。另原样调用[桌面中继脚本](https://github.com/horacejett/olume-next/blob/378ab54673f573e26bcc5df30349efd6f45787bc/docs/upstream-parity/2026-12-26-v206/handoff-lease-loopback.mjs)，验证单向续租、撤权丢回执后的重连、重放、目标关闭远控及跨账号隔离。该脚本从 `8fee1ee3720ece95b55a7ce43d0ca004dd7bad7d` 读取夹具，先核对相关服务、账户与协议路径无差异，未合并该分支。
5. **新发旧收 5/5 冷启动。** [候选脚本](candidate.mjs)复用[原冷恢复流程](cold-handoff.md)。从指定候选提取发送端、反向回执校验和依赖，逐项比对正式版。旧端 Device Link 传输、SQLite、双向 WS 与独立进程均实际运行。禁用回连时只探测一次，未发送正文。允许时成功入队，进程内重复请求未再入队。重启后正文仍在，旧授权失效，迟到重投不改变队列。每个进程只选一个阶段，另 13 个非冷恢复用例不计入结果。冷恢复类型检查首轮出现 53 条诊断，原因是两仓同名同版本的模型包被 TypeScript 合并。仅在临时桌面副本执行类型检查时区分版本标识，随后原样恢复清单再跑测试。未放宽类型检查或修改两仓锁文件。

## 复跑与差异

Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。云仓根目录运行。`OLUME_CLIENT_SOURCE` 指向已有依赖和上述 Git 对象的桌面仓，`OLUME_V206_SOURCE` 使用[分享原测的隔离导出](provider-execution.md)。本地云仓需已有历史夹具提交。未登录真实账户。

```bash
unset NODE_USE_ENV_PROXY
pnpm typecheck
pnpm exec vitest run --maxWorkers=2 --testTimeout=30000 services/runtime.test.ts \
  services/model-{gateway,auth-bridge}.test.ts services/model-catalog/{consumer,service}.test.ts \
  apps/account-service/src/__tests__/new-api.test.ts \
  services/device-link/provider-{direct,delegations,sharing,account-integration}.test.ts
node --import ./apps/account-service/node_modules/tsx/dist/loader.mjs \
  docs/upstream-parity/cloud-v206-model/verify.mjs "$OLUME_CLIENT_SOURCE" --integrated
suite=docs/upstream-parity/cloud-v206
node "$suite/provider-execution.mjs" --loop-only
node "$suite/provider-execution.mjs" --loop-only --integrated
bash "$suite/desktop-lease.sh" "$OLUME_CLIENT_SOURCE"
node "$suite/candidate.mjs" "$OLUME_CLIENT_SOURCE" --cold-only --integrated --typecheck
```

- `direct-port` 复核目录、来源、原测及入口冒烟共六个文件与 `75d9fe634da11c5ba50120cfc4d7b6aa4af73e07` 相同。复用此前模型原测 253/253、独立 `services/server.ts` 冷重启与 ETag 304、上游 Host 原测 385/385，不与本轮数字相加。
- `adapted-port` 仅增加跨版本验收装配、隔离与断言。`intentional-divergence` 延续 OLUME 的目录投影、默认推理档位及正式能力开关。回退可直接弃用候选，云主线与生产数据未变。
- `blocked` 单独对上游导出执行严格 TypeScript 检查仍有 83 条既有诊断，路径、行列、错误码与原导入基线相同，回环文件无新增诊断。缺项见[原记录](provider-execution.md)。旧发新收追加用例由 Vitest 执行，未对完整桌面做独立类型检查。
- `not-started` 未运行完整 Host 分享产品入口、跨区域分享、真实双机与新端单向租约队列的进程级冷恢复。未验 Windows/Linux、安装包、真实账号、线上模型或计费，未执行部署。
