# O/M 委派与直接信令：实施记录

服务基线 `2b36f096e2a0aab188dd2f91c09f4ec36f8982aa`，分支 `codex/cloud-provider-direct`。2026-11-02 再查 makecindy/cindy 正式 release，仍为 v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。上游私有服务未公开；以下服务行为按固定公开消费者适配。

## 实施前映射

| 行为 | 固定上游源码/测试 | 本批边界，实施前状态 |
| --- | --- | --- |
| O 向服务签发30分钟G/M许可，M安装本地许可前核对O/generation/期限 | Desktop `main/device-link/providerShareApi.ts`、`providerShareDelegatedAccess.ts`；`main/remote-agent/host/service.ts` 的分配/回退/撤销；`provider-group/__tests__/fastPolicyRuntime.test.ts` | 前批内存许可已实现，但真实成员/设备来源未接线；本批 adapted-port 目标 |
| 服务 generation 属于G/M对，不能按任务误撤销其他 sibling | 同上 `revokeUnusedDirectPair/restorePreviousDirectGrant` | 保留既有pair语义，绑定成员与三设备授权代次 |
| G↔M数据与信令不经过O，WebRTC不可用仍G↔M relay | `docs/product-rules/provider-sharing-direct-execution.md`；`packages/device-link/src/client.ts`、`directNegotiation.ts`、`directRtcRuntime.ts` | 原消费者 direct-port；服务路由 not-started |
| 直接信令只经认证relay；旧服务降级不拆可靠链路 | `client.ts` 的 signal/id 记录与 relay-error；`directNegotiation.ts:parseDirectSignal`；原 `client.test.ts` 的 automatic LAN/直连组 | 复用原解析与能力常量，not-started |
| 原真实Chromium与四客户端合成烟测 | `scripts/provider-share-direct-smoke.mjs`（普通Chrome分支，不运行Electron） | 可复现上游传输；须再接本服务真实HTTP/WS验证，不能用内存假relay冒充本服务 |
| 账户停用/会话撤销/新登录、设备删除/重登 | 本服务账户鉴权与device目录；上游每跳核验O/G/M和已批准成员要求 | 同步当前session读hook + 持久目录登记代次，not-started；不修改A账户实现 |

## 根最小合同

名片发行的 `issuer/readKeys/readSubject` 仍沿用上一批 `provider-sharing-service-2026-11-02.md`，RS256、公钥JWKS、会员ID不等于内部ownerId。直接许可另需**同步只读** `isSessionActive(identity): boolean`：实际当前账户未停用、session存在且未撤销/未到期、issuer/owner/region/device归属匹配。不能返回Promise或保存一份旧boolean，也不能仅检查access JWT期限。

当前账户 `sessions.isSessionActive` 只是 async 包装内部 `store.read()`；A可抽出同一实现的同步入口，再让既有异步入口复用。这里不会读取账户私有存储或修改公共合同。真实V5停用规则必须包含在该入口中；新接口接线前不启用 direct-signal 能力。

设备登记代次由设备服务维护并绑定当前认证 session：同一session重连保留，另一个session登录或删除后再登记换代；许可同时绑定O/G/M的当前session，避免账号停用后再登录复活旧许可。没有device-link hello登记的设备不得成为M，新G还必须先通过既有G/O link-open进入该成员的64设备登记。

## 完成矩阵（本地服务候选）

| 行为 | OLume 实现 / 验证 | 最终实施状态 |
| --- | --- | --- |
| 原 direct-signal、scope peer、可靠分片与 WebRTC runtime | 固定 `packages/device-link/src/{client,directNegotiation,directRtcRuntime,providerSharePeer,providerShareEnvelope}.ts`；本批不修改协议包，直接调用 `parseDirectSignal` | `direct-port` |
| O 签发 / M 核权 / 精确 generation 撤销 | `provider-delegations.ts` + `provider-direct.test.ts`；原四字段与响应不变，30分钟墙钟/单调钟双重限制 | `adapted-port` |
| 成员库 → O/G/M 权威设备与登记代次 | `provider-share-store.ts:delegationAuthority/delegatedInput`、`directory.ts:authorization`；G必须先登记，M必须同O账户且完成认证hello | `adapted-port` |
| G/O信令、G/M信令与可靠中继 | `provider-direct.ts`、`index.ts:processFrame`；最终授权到投递无await，来源覆写与方向白名单；所有task内容G↔M，不经过O | `adapted-port` |
| 迟到认证、暂停恢复、三方session撤销、新登录、远控切换、精确旧代次撤销 | 33项 `provider-direct.test.ts` + 34项原委派服务测试 | `adapted-port` |
| O/G持久账户状态代次、停用恢复旧授权不复活 | `provider-account-status.ts`、`provider-share-state.ts` / `provider-share-store.ts`；状态期间不读取也不会漏掉换代，普通session结束不取消持久成员关系 | `intentional-divergence`：与OLUME V5账户安全模型适配 |
| 真实 Chromium + 真实HTTP/WS + 原DeviceLinkClient | `provider-direct-smoke.mjs`；3个浏览器客户端、实际RSA名片审批、实际O签发/M核权、950000字节RTC、1012断线、真实WS回退、撤销拒绝 | `adapted-port`：替换上游内存假relay为本服务，合成echo代替模型任务 |
| 新OLume app hint与旧Cindy链接兼容 | `provider-share-page.ts` + 19项页面测试；D `9603628eee71126bc59f47602f600845a0578f04` 的 `invitationApp.ts` 明确桌面仍 `olume-next` | `adapted-port` |
| 根真实账户/V5状态、身份名片API/JWKS接线与新服务器验收 | 本专项提供必要接口，未改root/A代码；等待总控串行整合和独立验证 | `blocked`（跨专项接线待完成，不是服务测试通过的替代） |
| 原生Desktop/Mobile、真实模型/工具执行、跨机器/NAT/TURN、P3跨区、shared-task | 本批未运行原生程序，不使用模型或生产数据；P3/shared-task服务没有因此开放 | `not-started`（本批范围之外） |

### 新增最小接线：账户状态不能用session替代

在上一批 `issuer/readKeys/readSubject` 基础上，`ProviderSharingOptions` **必须**再提供同步 `readAccountStatus`，可选 `direct` 才开放直接许可和信令：

```ts
providerSharing: {
  publicBaseUrl: config.publicUrl,
  identity: { issuer, readKeys, readSubject },
  readAccountStatus: ({ ownerId, region }) => {
    // 根/A从同一当前V5权威存储回查owner与本区关系。
    // 找不到、区域不符或发行域不符返回null。
    return { active: account.status === 'active', generation: String(account.statusChangedAt) };
  },
  direct: {
    isSessionActive: identity => sessions.isSessionActiveSync(identity),
  },
}
```

上面是接线说明，不是可直接复制的账户查询实现。设备服务不读取A私有库，不接受客户端提交status/generation；两个同步函数都不能返回Promise或缓存的“恒真”。状态hook异常/未知/异步时拒绝授权；已载入的旧关系可在下一次成功事务中被安全隔离，因此宿主必须提供可靠本地只读函数，不能以不稳定远端RPC替代。

`generation` 必须是每次安全状态变化都更新、永不复用的持久代次。若直接映射V5 `statusChangedAt`，A须保证严格单调（例如至少前值+1），不能让同一毫秒的停用/恢复得到旧值。普通session到期/退出不能变化该代次；M/O/G的短期许可另由每一份真实session有效性约束。`readSubject`仍返回真实membershipId，不等于内部ownerId；JWKS只含RSA公钥。真实名片签发接口、私钥持久化/冷备由A/根负责。

`providerSharing.direct`与历史独立`providerDelegations`配置同时出现会拒绝构造，避免两个权威源。无`direct`时保留G/O普通分享，**不广告** `provider-share-direct-signal-v1`，也不允许直接信令。启用后端点hello仅要求原`provider-share-v1`；`direct-link-v1`/`provider-share-direct-v1`由原客户端在link-open/accept协商，不能误要求放进hello导致真实客户端不可用。

### 数据恢复、代次与撤销边界

- `devices.json`升级到version 2，增加服务端生成的`authorization:{generation,sessionId}`。v1可读，但没有当前认证登记，重新hello后才可成为O/G/M委派依据。同session且远控/能力集合相同的重连保留代次；不同session、远控变化、能力变化或删除后重新登记换代。名称/busy变化不换代。
- `provider-shares.json`升级到version 2，share/member/request绑定`ownerGeneration`。v1读取为无代次历史记录，不自动追认授权：旧分享须重新生成链接和批准，不能用当前active补写成过去已授权。版本2损坏字段和关系仍拒绝启动。
- 停用或代次变化使旧分享/邀请不可用、旧成员移除、未决申请到期；恢复只允许新申请及重新批准。两端都没有在停用期间请求也不会漏失撤销，因为比较持久代次，而非观察一次active=false。直接路由还会实时核验当前账户状态。
- 服务器许可按 `(region,shareId,memberId,Gdevice,Mdevice)` 保存，绝不是按task保存；重新签发产生新UUID，旧generation的撤销不影响新的pair许可。设备删除、成员代次、三方session变化均使旧许可无效；O仅断线而session仍有效时不误删许可。
- 短期许可仍为单实例内存，重启清空，重新向O授权；不引入Redis/数据库。该存储选择是相对上游建议的明确差异，根需保持单实例锁，不能无会话粘性地横向扩容。
- 云端撤销立即约束下一次grant/check/relay；**不能声称它瞬间强制关闭已离线的RTC通道**。现有RTC由原客户端本地权限刷新和最长30分钟双时钟许可约束，M的task/model许可、5分钟仅回执宽限、任务取消/回滚仍由原Desktop实现负责。本批没有把云pair许可当本地任务执行权限。
- 回退：可关闭`direct`禁止新直接授权/信令，或移除整个`providerSharing`配置关闭分享服务；数据保留。两个version 2文件都不能无审查地交给旧v1二进制加载，也不能删文件“回滚”撤销历史。根冷备需包含新状态和A的签名私钥，并独立验证恢复。

### 公开页面兼容修复

接受`olume|olumecn|olumedev|cindy|cindycn|cindydev` app hint；依旧只在fragment读取43字符口令，无服务地址重定向或query凭据兼容。桌面统一`olume-next://provider-share/join`与固定服务器地址；手机供应商分享仅提示用电脑打开，保留完整hint供复制。未把供应商页面的行为当shared-task/device通用分享页已完成。

## 验证命令与结果

macOS arm64，Node22.22.3 / pnpm10.33.2，使用已有依赖与Chromium152，无安装。先复现固定上游相关原测试，再看到本服务首条集成BDD返回404，接线后转绿。最终：

```sh
pnpm exec vitest run services/device-link services/runtime.test.ts --maxWorkers=2
# 10文件216/216：新direct33、原delegation34、sharing21、page19，其余设备/媒体/APNs/TURN/runtime回归
node services/device-link/verify-share-upstream.mjs
# 固定v121六组原测试134/134
node services/device-link/verify-share-upstream.mjs --direct
# 固定v121原client/directRuntimeBridge中直接通路相关23/23；其余320明确跳过，不声称跑全套343
pnpm exec tsc --noEmit -p tsconfig.json
# 通过
OLUME_PLAYWRIGHT_MODULE=/absolute/installed/playwright-core/index.mjs \
  node services/device-link/provider-direct-smoke.mjs /absolute/installed/chromium
# 通过：真实loopback HTTP/WS + RSA合成身份 + 原客户端 + 实际Chromium RTC
```

浏览器结果：3端，950000字节，`businessDuringDirect=0`、`ownerContent=0`，1012后直接通路可用；回退实际G/M WS成功；执行计数3（直接/断线中/回退各一次），撤销后不再执行，warning=0。结果保存在本地 `.codex-audit/provider-direct/browser-result.json`。WebSocket桥只解决浏览器无法设置Authorization header的问题，所有握手、路由和鉴权都在真实服务完成，不存在假relay决策。它是合成传输验证，不是生产账户或模型端到端验证。

Windows/Linux仅完成静态检查：持久路径使用node:path与仓库外绝对目录、没有Shell/平台进程命令、新代码没有原生二进制/图标/打包资源、仍沿用已有POSIX目录fsync分支。没有Windows/Linux/Ubuntu本批实机与掉电耐久性结果，也未执行服务器操作。独立esbuild CJS bundle通过，319.2 KiB；最后接线可读性整理后补跑direct+基础设备50/50，类型检查和真实Chromium复验再次通过。`code-simplifier`复核了本批改动：共享测试fixture避免复制，账户状态与直接路由各自独立，删除重复import，清理嵌套条件；不重写原协议和客户端，也不改根README/AGENTS/版本（由总控整合）。
