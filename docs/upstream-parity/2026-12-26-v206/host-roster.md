# Host 共享名册和租约

基线为 OLUME `378ab54673`，对照上游 `v0.1.206`（`ac1bb38cef`，Apache-2.0）。本专项仅复用显式组装接口及必要的协议代码。保留现有启动和授权方式。

## #23403 名册与路由

- 复用 `createHostShareRouteDecision`、执行器路由和上游原测。仅引入两项来源比对函数。Host 未直接声明 agent-net 依赖，使用同仓源文件中的 `SharingExecutorInput` 纯类型，运行时不引入凭据或目录。
- `createProviderShareApi` 的 `listOwned` 与 `listReceived` 保留上游的部分不可用、权威性回执、重试和剩余预算。旧响应仍返回数组，附加字段不可枚举，回执随当前账号失效，序列化不带函数。预算必须在 0 到 120000 毫秒内。
- 路由由调用方注入当前设备、授权和既有绑定，目录读取后重新校验，未取得证明不提交新绑定。并发期间验证换号、过期、撤权、限流、提交冲突及旧链路选择。目录限流只作用于对应来源，缺少服务端等待时间时采用上游一分钟冷却。
- 在隔离 HOME 和 TMPDIR 下从 `apps/host` 运行 `node --import tsx --test src/assembly/provider-share-route-decision.test.ts`，81 项通过。`packages/device-link` 的 `providerShare.test.ts` 38 项通过，包级 `tsc --noEmit` 以及 4 个 Host 变更文件按 Host tsconfig 定向检查通过。
- 原测还要求主程序不默认导入该组装件。验证覆盖显式调用、合成名册和本地回执，没有启动真实 Host、Electron、生产服务或付费模型，未声称已向用户开放共享执行。
