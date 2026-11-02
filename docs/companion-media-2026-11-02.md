# 2026-11-02 伙伴媒体与账户资料合同

## 实施前基线

- 服务基线 `b16c5c44c`，专项分支 `codex/cloud-media-parity`。
- 最新正式客户端 v0.1.121：`727afb1ad6902176e2ec55254154b900c489a998`；上一轮 v115 合同固定为 `53ff7082bd52481f3724e633eee6d7cfb0dac713`。本次读取指定 commit 的源码，不将当前工作目录 HEAD 当作基线。
- 客户端 Apache-2.0，根 LICENSE/NOTICE 保留。客户端文档提到 `xindong/cindy-server@8a61a72c`，2026-11-02 `git ls-remote` 返回 Repository not found；官方 security 页面明确服务端不在公开客户端仓：https://github.com/makecindy/cindy/security 。未获得可复用的服务器源码，不声称移植私有服务端。

| 行为 | v121 源码（相对客户端根） | 本服务计划 | 初始状态 |
| --- | --- | --- | --- |
| 私有附件 prepare → PUT → complete → GET URL → 下载 | apps/desktop/src/main/maker-ipc/chatServerMedia.ts | 对象元数据与字节存储，owner/room/actor 校验，短时 URL，原子落盘 | not-started |
| 上传并发3、取消检查、过期prepare换operationId；下载每次重新授权 | 同上 upload / download | 上传预算、取消临时文件清理、UPLOAD_EXPIRED、重新鉴权 | not-started |
| 伙伴回复附件（v115→v121新增） | apps/desktop/src/main/companion-cloud/mirror.ts + replyArtifacts.ts | 复用真实镜像函数，media block 写入及重启读取 | not-started |
| 公开头像 presign-put、返回 headers 原样 PUT | apps/desktop/src/main/ossPublicUpload.ts | avatar 图片白名单、大小/内容检查、PUT 后公开、owner 绑定 PATCH | not-started |
| 手机附件下载 DTO | apps/mobile/src/chat/chatServerClient.ts media | name/type/size/url 原形，HTTPS地址 | not-started |
| profile refresh / actors 名称头像 | apps/desktop/src/main/maker-ipc/chatServer.ts register / publishActorProfile | 只读账户profile注入 | not-started |
| 指定其他主力设备 CAS | apps/mobile/src/chat/chatServerClient.ts setHome；desktop companion-cloud/runtime.ts | 可信资格注入，失败关闭、不自报归属 | not-started |

已确认 v121 不同于 v115：mirror 可通过 replyAttachments 回传伙伴生成的文件；媒体上传3并发且等待全部结束后报第一个错误，图片缓存由持久缓存处理；手机增加消息缓存、durable outbox、引用/线程。这一批只实现媒体相关合同，引用/线程和群聊另列缺口。

## 本批实现与最终状态

上表是编码前记录；以下覆盖其最终状态。公开后端仍不可获得，所以全部服务实现均为 **adapted-port（公开客户端行为适配）**，不是私有服务端代码移植。只有宿主资源策略为 intentional-divergence。

- `objects.ts`：prepare/PUT/complete/metadata、短时能力 URL、公开头像、原子落盘、回收、认证与传输预算。
- `model.ts`：消息与 import 只接受同 owner 同 room 的 sealed media；引用的附件参与回收保护；头像 PATCH 必须是本 owner 已完成上传的本服务 URL。原文本行为保留。
- `index.ts`：对象字节在 JSON body 解析前接管；账户资料与目标主力资格注入；所有异步外部读取后再次验证原会话；各阶段关闭失败仍依次释放 object/model 写锁。
- `state.ts`：旧 v1 文本快照保持兼容，新快照允许 media block，恢复时验证其 ID 类型。
- `pinnedClient.ts`：测试从 v121 Git tree 解析整个源码依赖链和 package exports，而非依赖当前 checkout 文件内容。宿主原生接口在测试中隔离，不改原消费者断言。

| 对应行为 | 实施状态 | 验证 |
| --- | --- | --- |
| 私有附件上传、完成、下载、重复请求 | adapted-port | media.test + v121 createChatMedia.upload/download；字节相等、重复 mediaId、重启后恢复 |
| v121 伙伴回复附件 | adapted-port | 原 createCompanionMirror.syncBot + replyAttachments 合成文件来源 + 原 createChatMedia；实际 `/import` 保存 media block |
| 公开头像 | adapted-port | 原 uploadPublicAsset 发送 presign/返回headers/PUT，真实公开 GET、伙伴 PATCH、跨 owner 引用拒绝、SVG拒绝 |
| 手机 media DTO | adapted-port | 原 createChatServerClient.media 返回 HTTPS URL，再真实下载同一字节 |
| 取消、撤销、恢复 | adapted-port | 原上传器 OWNER_CHANGED；网络中途断开、停机、票据对应会话撤销、错误大小、不完整seal、锁恢复 |
| 账户资料同步 | adapted-port，宿主接线待总控 | 使用共享 CloudReadAccountProfile；`GET /me` 和 `POST /profile/refresh` 重读可信资料；保留 human UUID 和旧消息作者快照，读取失败明确503且不覆盖 |
| 远端主力资格 | adapted-port，宿主接线待总控 | canUseHomeDevice 返回 true 才允许 CAS；不注入501、不合格403，旧主力无法 claim；自动资格回收仍未实现 |

## 给统一宿主的接口

共享合同已取自总控 `180fb76ce32b6cad2e53508f32770dd98153c7e6`（本工作树 cherry-pick 为 `24f8b6617`）；总控整合时只取后续 C 专项提交，不重复取共享提交。

```ts
createCompanionCloud({
  dataDir: '/独立绝对数据目录/companion',
  region,
  authenticate,
  readAccountProfile, // CloudReadAccountProfile，由 A 提供；缺省时 refresh 明确未支持
  canUseHomeDevice: async (principal, deviceId) => {
    // 宿主必须基于可信目录验证同 owner/region、未撤销且是具备执行能力的桌面。
    // 不能直接把请求自报 deviceId 或纯 presence 当成资格。
    return trustedEligibility(principal, deviceId);
  },
  objects: {
    publicBaseUrl: 'https://独立媒体域名', // 必须是可信配置 origin，无 path/query/凭据
    allowLoopback: false,
    // 可选：ownerBytes / totalBytes / uploadLifetimeMs / orphanLifetimeMs
  },
});
```

- `objects` 不注入时维持原有 501 行为。注入后没有额外监听端口，使用原 `handleHttp/handleUpgrade/close`。
- 新增路由须在账户 JSON body 限额前分派：`/api/oss/presign-put`、`/objects/:id`、`/public/avatars/:id`、`/v1/conversations/:room/media[/:id[/complete]]`。
- `publicBaseUrl` 的反代必须将上述字节路径路由回同一单实例；不要从请求 Host 构造 URL。测试可显式 `allowLoopback:true`；主线为兼容账户原配置，允许 127.0.0.1、localhost、[::1] 三种明确回环 HTTP，公网 HTTP 仍拒绝；原客户端生产的 HTTPS 检查不改。
- `readAccountProfile` 类型为共享的 `CloudReadAccountProfile`，返回 `{ownerId,region,displayName,avatarUrl}`，服务再次比对 owner/region。不会取网关 Key、账户库或用户凭据。未接 A 不声称真实账户昵称已联通。
- `collectObjects()` 是同步维护入口，默认每分钟也执行一次；宿主不需要另起清理进程。
- 静态 URL `/public/avatars/:id` 是公开头像产品合同，任何人可读；不得把私有附件映射到这个路由。

## 存储、权限与资源策略

目录 `dataDir/objects/state.json`、`.writer.lock`、`bytes/<uuid>`。不采用数据库，不将 bearer token 写入磁盘。对象元数据保存 owner 的 hash、room、上传 actor、声明尺寸/类型、摘要及 pending/uploaded/sealed 状态。用户文件名只用于展示与 RFC 5987 下载头，绝不拼入磁盘路径。

- 私有文件最大 100 MiB；头像最大 5 MiB，PNG/JPEG/WebP/GIF 白名单及文件签名检查，拒绝 SVG/HTML。文件签名校验不等于图像完整解码/病毒扫描；本批没有引入图片解码器。
- 默认每 owner 1 GiB / 2,000 对象，总计 10 GiB / 20,000 对象。prepare 即预占额度，避免并发绕过。与聊天 JSON 的 8 MiB owner / 64 MiB 总快照限额独立。
- 上传同时最多4个、每 owner3个，匹配 v121 客户端3并发；下载同时最多4个。上传/下载60秒超时。下载校验与传输均64 KiB分块，不将100 MiB对象整体读入内存；慢下载的预算保留至流结束/断开。
- PUT 严格匹配 Content-Type 与声明长度，临时文件 fsync → rename → 字节目录 fsync → 对象元数据原子保存；seal 后同ID不可改字节，仅允许相同摘要重传。未seal的私有附件不能写消息，也不能下载。
- 公开头像 PUT 成功即 sealed；PUT 前 publicUrl 返回404。所有响应 `nosniff`，私有文件 attachment，公开图像 CSP sandbox，均不允许凭用户输入让服务器代抓任意远端 URL。
- 短时票据为256bit随机能力，限定对象、方法、会话、最多5分钟及会话expiry较早者；票据使用时重新 authenticate 和检查 room 权限。token只存在内存，票据上限4096；对象认证在途上限32、10秒超时，关闭可打断等待，未完成的底层认证直到结束仍占预算。反代日志应隐藏 ticket query。
- 重启使旧票据失效，但对象和 prepare operationId 保留；客户端重新 prepare/GET 可取得新URL。私有文件 complete 可重试；已完成请求不会重复创建对象。
- 未完成对象默认15分钟过期；seal前超时返回 UPLOAD_EXPIRED。私有 sealed 但未被消息引用的对象默认24小时回收；消息引用对象保留。GC跳过正在上传或下载的对象；删除元数据后清理字节，崩溃留下的服务生成临时/孤立文件在启动时清理。
- **已sealed公开头像不自动回收**：可能被 A 账户资料引用，C没有完整跨模块引用表。它们占用上述硬额度；发布前仍需统一账户头像引用/删除策略，不能把本批清理能力称为全量对象生命周期完成。
- 单实例卷，沿用不自动抢 `.writer.lock` 的恢复规则。停机/鉴权晚到不写状态；对象构造失败释放两层锁，realtime/objects关闭失败仍执行model释放。旧文本快照不需要迁移字段，媒体引用为新增可选块。

## 测试与 code-simplifier 复核

```sh
pnpm exec tsc -p tsconfig.json
OLUME_CLIENT_SOURCE=/absolute/path/to/OLume-next \
  pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

最终计数以 `.codex-audit/media-all.log` 为准；最终结果为5文件/33项，全部通过，包括上一批行为与本批8个边界测试、v121媒体真实消费者、v121文本/订阅消费者。

媒体互操作测试执行原上传/下载、头像、mirror、mobile media函数。Electron net.fetch 替换为loopback transport；本地文件下载目录、媒体库/缓存、React Native/Expo平台入口是合成宿主边界，未启动应用，也未读取用户目录。PNG与文本均为合成数据，未调用真实模型/ASR/IM。现有文本闭环断言保留，只将加载基线从v115调整到v121。

code-simplifier 复核范围仅本批：对象传输拆成认证分派、upload、download；关闭使用finally保证独立资源释放；公共身份使用共享类型；已有state/store逻辑复用。常规格式化后重复目标 typecheck/测试。没有新增依赖，也没有改根版本/锁文件/宿主或旧生产目录。

## 尚未完成 / 差异 / 回退

- **整体云对齐仍部分完成**：宿主反代/对象origin、A资料读取和可信设备资格接线由总控验收；本专项仅注入合同及合成验证。
- 群聊、引用卡、线程、Range/断点续传、对象多副本/云OSS后端、公开头像引用回收、账户删除清理、离线目标资格自动回收和Windows/Linux实机均未完成或未验证。此批是本地磁盘对象实现，不冒称阿里云OSS已经部署。
- Range 请求当前返回完整200文件；不得宣称支持206或断点续传。库中不存在完整公开媒体后端，不能用私有实现名称代替本实现证据。
- 24小时未引用私有对象回收是可配置策略；超期离线 outbox 仍引用已回收对象时会明确失败，需要客户端重新选择/上传，不能虚假发送成功。重新评估留存策略后可调大 orphanLifetimeMs。
- 元数据与字节双文件不是数据库事务，采用先字节、后元数据，启动回收中间态；注入故障/真实断电耐久性仍需目标卷验收。目录fsync依赖平台；本机macOS实测，Windows/Linux没有运行证据。
- 回退前备份完整dataDir；含media块的快照不能直接用旧文本-only校验器打开。回退代码必须保留本次 media schema读取与对象目录，或恢复部署前完整备份，不能只回退一个JSON文件。
