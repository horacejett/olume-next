# 语音连接与取消保护整合

状态：源码31已整合并通过类型及定向行为验收，未部署；完整发布验收另行补记。实际current仍0.1.26/aadb8983c。账户代码本批未改，保持0.0.30；没有启用任何真实供应商。

## 固定来源与范围

2026-11-03 04:44:09 CST官方API复核：makecindy/cindy v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0，LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。未发布main `e1bed8973a72a7555405fccc297ecf832851a05e`未作为正式基线；原响应`.codex-audit/upstream-before-cloud31.json`。

C独立候选`825cbd82d8cc22e05c9ba942feaa1546b3c81241`整合为`406a8333f`，13条净路径一致。完整链路和原测试见[专项来源报告](speech-baseline-2026-11-03.md#无账本-transport-拆分2026-11-03)以及`services/speech-cloud/upstream/transport-source.json`。原带reserve/settle接口和新构造器门禁的4b10596b6/e4ff959f0没有合入，不把接口草案算作持久账本。

| 行为 | 来源与实现 | 状态 |
| --- | --- | --- |
| 双向25秒ping/8秒pong及清理 | 固定RealtimeAsrWebSocketProvider/VolcengineSaucAsrProvider→keepAlive.ts→websocket.ts | adapted-port：实例字段适配为每连接闭包，代理双方独立探测 |
| 握手期间1024帧、每方向250000帧 | websocket.ts与frames/transport测试 | intentional-divergence：服务端资源保护，零字节帧也计数；不改变字节/音频编码合同 |
| 身份/准入外部等待超时 | deadline.ts→sessions.ts→HTTP/upgrade/WS/refine | intentional-divergence：沿gatewayTimeoutMs，503而非登录401；内部适配器不可强杀，但迟到结果不可继续操作 |
| 请求/连接/服务关闭 | index.ts、refiner.ts、websocket.ts、sessions.ts | intentional-divergence：取消传播并清理；正常已完成SSE关闭不误判取消 |

`config.ts`/asr/limits结构及有限试用启用合同完全保持30。无配置仍503，未准入仍403；只有主线显式私有配置允许的个人membership能调用。没有新增持久化、迁移或依赖包。回退只需撤销此独立源码补丁；真实费用/供应商授权与原生验收仍单列。

## 验收

主线`pnpm typecheck`通过。`OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/speech-cloud services/speech-configuration.test.ts services/runtime.test.ts --maxWorkers=2`为**9文件86项通过**，包括固定原消费者6项实际回环HTTP/WS、当前PKCE身份、准入与注销、挂起依赖/取消、双向心跳和每方向250001个零字节帧边界，无skip。日志`.codex-audit/cloud31-{typecheck,related}.log`。

专项同固定源码的63项服务行为和30文件487项上游原测试通过；服务63项包含在主线86项内，不累加。原源码文件散列已复核。未更改配置与备份实现，因此没有为这次传输补丁重复全部40项备份单测；完整产物验收另记。

code-simplifier复核：单一deadline helper、连接finish集中清理，HTTP与upgrade分别管理生命周期，无新增通用框架、账本抽象或不必要改写。未启动Electron/手机、麦克风或真实供应商，没有修改实际current、账户库、令牌和旧生产。
