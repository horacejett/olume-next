# Host 共享名册和租约

基线为 OLUME `378ab54673`，对照上游 `v0.1.206`（`ac1bb38cef`，Apache-2.0）。本专项仅复用显式组装接口及必要的协议代码。保留现有启动和授权方式。

## #23403 名册与路由

- 复用 `createHostShareRouteDecision`、执行器路由和上游原测。仅引入两项来源比对函数。Host 未直接声明 agent-net 依赖，使用同仓源文件中的 `SharingExecutorInput` 纯类型，运行时不引入凭据或目录。
- `createProviderShareApi` 的 `listOwned` 与 `listReceived` 保留上游的部分不可用、权威性回执、重试和剩余预算。旧响应仍返回数组，附加字段不可枚举，回执随当前账号失效，序列化不带函数。预算必须在 0 到 120000 毫秒内。
- 路由由调用方注入当前设备、授权和既有绑定，目录读取后重新校验，未取得证明不提交新绑定。并发期间验证换号、过期、撤权、限流、提交冲突及旧链路选择。目录限流只作用于对应来源，缺少服务端等待时间时采用上游一分钟冷却。
- 在隔离 HOME 和 TMPDIR 下从 `apps/host` 运行 `node --import tsx --test src/assembly/provider-share-route-decision.test.ts`，81 项通过。`packages/device-link` 的 `providerShare.test.ts` 38 项通过，包级 `tsc --noEmit` 以及 4 个 Host 变更文件按 Host tsconfig 定向检查通过。
- 原测还要求主程序不默认导入该组装件。验证覆盖显式调用、合成名册和本地回执，没有启动真实 Host、Electron、生产服务或付费模型，未声称已向用户开放共享执行。

## #23712 租约、待命任务与撤销

- 保留上游 `createHostShareLease` 和 `createHostStandbyGuests` 的完整组装、租约和待命任务逻辑。桌面没有相应的可用性退避模块，只在 Host 引入上游的纯退避函数，每个作用域各自管理状态，不移入发布策略或后台轮询。遇到 400、404、409 按对应键退避，默认从一分钟开始，上限三十分钟。撤销、清理和阻止过期访问不依赖下一轮重试。
- 上游的 `delegate`、`standby-admit` 和 `direct-release` 仍用原 JSON 和校验。当前桌面 `providerShareDelegatedAccess.ts` 只区分撤销与授权，不能接收解除待命。为此 `packages/device-link` 显式提供 `parseProviderShareLeaseRequest` 给 Host 租约组装件，旧 `parseRemoteAgentRequest` 只接受原有授权、撤销及释放，拒绝未知动作、解除待命和带站点、待命或快速策略的扩展授权。未增设远程可调用通道或开关。
- 上游测试中尚未落地的直接切换和委托接口类型，改为从租约组装和现有作用域推导。使用真实路由检查与租约组装完成合成授权、子任务准入、只解除待命、撤销和验证中失效测试。该测试只连接这两项组装件的接口，没有启动完整账户委托服务。
- 隔离执行 `node --import tsx --test --test-concurrency=1`，覆盖 `src/assembly/provider-share-{route-decision,lease,standby-guests}.test.ts` 共 249 项，其中包括上一节 81 项。`device-link` 的 `providerShare` 和 `remoteAgent` 共 64 项通过，包含旧报文往返、新动作与畸形报文拒绝测试。包级类型检查和 Host 全部 11 个变更文件定向类型检查通过。
- 剩余边界包括独立的委托服务和直接切换运行时。当前未将待命功能开放给默认 CLI 或桌面服务。未测试真实网络、登录、计费及多机生产授权。

## 委托与重启后撤销

- 独立分支 `codex/v206-host-delegation` 基于 `f4c9d3cea8`。`createHostShareDelegation` 和 `providerShareDelegationCore.ts` 与上游 `ac1bb38cef` 原件一致。现有桌面委托校验队列 `providerShareDelegationChecks.ts` 与上游同一 Git 对象。保留上游 80 个行为测试，仅将尚未落地的直接分配和日志模块的测试类型标注改为当前组装件的推导类型。
- 首轮 79/80。旧链路签发的授权经存储、重启并重新绑定后，缺少来源回执，按原代次撤销时触发 `Provider share delegation changed`。只移入桌面 `providerShareUsageStore.ts` 上游五行，保存和恢复经过格式校验的 `delegationSource` 及严格布尔值 `linkedShareAgentNet`。不改变原有计量、记账或回收规则。旧档缺少来源时不猜测路由，不把无确认的撤销当成成功。
- 修复后原测试 80/80，合并前三组 Host 原测和跨接口回归共 329/329。桌面存储 41/41，覆盖三类来源、缺失和无效来源、其他账号不可读、真实临时文件重启。按各自 tsconfig 定向检查 3 个 Host 和 2 个桌面文件通过。
- 仅验证隔离本地组装和临时目录，未启用常驻委托、真实账号、网络或实际计费服务。默认启动与直接切换运行时仍不在本批范围内。
