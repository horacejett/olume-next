# 普通分享中继的目的会话撤销竞态

总控指出的竞态已通过可重复BDD确认并修补，单独交付四文件增量patch；不改根/A工作树，不部署。它在 `c0c9fa82cb5f4f4c236494b558fa7ed38721c352` 密钥生命周期候选之后应用，前置两层补丁仍为：账户名片接线 → keyring接线 → **本会话投递补丁**。精确前置SHA、四文件before/after与patch摘要见 `docs/patches/provider-session-fence-2026-11-02.json`。

固定上游仍为 `makecindy/cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。公开消费者 `packages/device-link/src/providerSharePeer.ts`、`providerShareApi.ts` 和 `docs/provider-sharing-contract.md` 保持原scope合同；私有relay后端没有公开实现。本次属于 `adapted-port` 的宿主撤销边界修复，不是新协议或上游后端直接移植。

## 复现与修补

旧 `index.ts` 的 scoped 分支先 `await current(destination)`，然后 `await current(connection)`。第二个await期间目的会话可以注销；普通G/O的 `providerDirectRoute → store.route` 只核对持久成员/设备代次，不回查当前session，因而仍可能把帧投递给已撤销的目的socket。这里的`ordinary`早返回也意味着不能把direct模块的许可校验当作所有G/O路径的会话保证。

新增BDD先完成真实WS双端登记和分享link-open，再准确挂起来源的第二次鉴权，删除目的会话，释放等待。来源FIFO的pong作为处理屏障，避免依赖定时维护或sleep碰巧关闭socket。G→O和O→G在旧代码均出现迟到帧（两个断言红），修补后均为DEVICE_OFFLINE且目的收不到帧（绿）。账户鉴权时序由合成会话Map控制；HTTP/WS和协议帧是真实服务实现，不冒称真实账户注销联调。

| 修改位置 | 行为 / 验证 |
| --- | --- |
| `services/device-link/index.ts` | 在最终登记/投递前同步检查双方session，检查到send之间没有await；拒绝false、异常和非字面true的返回值 |
| `services/device-link/provider-sharing.ts` | 可选显式只读同步`isSessionActive`；已有direct时复用`direct.isSessionActive`，避免第二套账户状态 |
| `services/device-link/provider-sharing-fixture.ts` | 普通和direct测试共用同一同步会话判断 |
| `services/device-link/provider-sharing.test.ts` | 两个方向的受控竞态；缺核验器启动拒绝；false/throw/async拒绝。保留原审批、代次、暂停收尾、分片/ACK测试 |

根原账户patch已经接入 `sessions.isSessionActiveSync` 作为direct核验器，所以**无新增根/A原语或配置字段要求**。仅relay且没有direct的调用方必须新增`providerSharing.isSessionActive`；缺失时在打开设备目录之前明确拒绝启动，属于有意的配置收紧。返回值须为只读、同步boolean，严格`=== true`，不接受Promise作为成功。原名片、HS256、持久会员、keyring、备份内容均不改变。

## 验证

```sh
node services/device-link/verify-identity-key-lifecycle.mjs /absolute/path/to/OLume-cloud --session-fence
```

验证器只读 `fd6e5e210182bb9b6dbcf858797b7e95c9ec8eb0` 根对象和 `1266a0e0f059f6276214738d8ce07f6be9fa8753` 设备对象，在干净临时仓依次应用三层patch并核对每层摘要。两项TypeScript检查及5文件117/117通过：sharing27、direct33、delegations34、真实账户接线12、runtime11。发布CLI/冷备结果仍引用独立keyring提交的169项验收，不为本次重复宣称新部署验证。

code-simplifier复核只覆盖本次四文件：复用已有会话函数，最终投递只增加一次同步双方检查，不增加异步重试循环、缓存、存储或依赖。macOS实测；Linux/Windows未运行，未增加平台分支、Shell、原生包或资源。已离线WebRTC不受本修补即时关闭；普通同owner非scoped路由不在这次patch范围，不能据此声称全中继撤销竞态均已验收。
