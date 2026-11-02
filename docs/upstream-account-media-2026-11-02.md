# 443 账户中继媒体后备链路

2026-11-02；服务基线 `7cfbb792f059299b51d3465af416ae6fba7e1ff9`（0.1.6），专项 `codex/cloud-account-media`。本轮开始再次核验 latest release，仍为 makecindy/cindy v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；根 LICENSE/NOTICE 已保留 XD Inc. 署名。本专项不改根 runtime/共享 contract，不操作服务器或真实客户端。

## 实施前完整链核对

443 `services/device-link/index.ts` 仅有设备目录/WS/空 ICE 响应，`/api/device-link/media/*` 仍为 501，裸 blob 请求为 401。伙伴 `/v1/conversations/*/media` 的 room/actor 对象和独立自建 relay 的媒体都不能代替这条账户中继路径。固定源码树未包含旧注释所指 `apps/server/src/services/deviceLinkMedia.ts`，不能声称移植了官方私有 OSS 后端。

| 上游行为与源码 | OLUME 实现/证据 | 本批状态 |
| --- | --- | --- |
| Desktop `device-link/mediaTransfer.ts`：认证 presign-put/get/DELETE；裸 PUT/GET、x-oss-object-acl、2 GiB 上限、64 MiB 流式阈值、下载完整性、Range 原响应、取消后删除；同名原测试 | `index.ts` + `media.ts`，保留响应字段和裸字节请求；`verify-media-client.mjs` 运行原传输函数 | adapted-port（函数/HTTP 已验收，原生 UI 未验收） |
| Desktop `mediaFetch.ts`、`remoteMediaProtocol.ts`、`remoteAttachment.ts`、`outboundMedia.ts`：仅同账号显式远控，key 通过既有 invoke 交给对端；图片失败 skipCache、seek/关闭终止流、用后删除 | 按鉴权 owner/region 分目录，不能由客户端 key 自报归属；`media.test.ts` 同账户跨设备/异账户用例 | adapted-port（客户端上层路径源码核对，UI 未运行） |
| Mobile `session/mobileAttachmentUpload.ts`：12 秒预签名重试、原生/Fetch 裸 PUT、同 URL 两次传输尝试、取消/迟到删除、MIME 与 ACL；`device-link/useMobileMakerTransport.ts`、`session/useBotGroupRemoteMedia.ts`：下载/回收 | 同路径 HTTP 合同验证；未修改手机代码 | adapted-port（服务合同）；blocked（Expo 原生上传未实测） |
| `packages/device-link-relay/src/media.ts` 完整 MediaStore：限额预约、流式临时文件、原子改名/metadata、签名、GET/HEAD/Range、幂等删除、24小时 TTL、启动/周期 sweep | `media.ts` 直接导入原类，每个 owner/region 独立实例，原 328 行和依赖散列不变 | direct-port（复用既有原类，无内核改动） |
| 原 `src/__tests__/relay.test.ts` 的 media relay 2 项：固定 publicUrl、上传/下载/Range、篡改/过期/一次性 URL、超额上传清理 | 原 2 项测试复跑；`media.test.ts` 迁移其断言并扩充账户行为 | adapted-port（原测试 2/2，新 BDD 25/25） |
| 原 `server.ts`：blob 路由先于普通凭证，JSON 错误码，断流处理，周期清理/关闭 | `services/device-link/media.ts` + `index.ts` 可选入口，CloudAuthenticate 会话复核 | adapted-port；根 runtime 接线 not-started（总控负责） |

实施前执行 `pnpm --filter @cindy/device-link-relay exec vitest run --maxWorkers=2 -t 'media relay'`：2/2（其余 43 项按名称过滤未跑）；`node packages/device-link-relay/scripts/verify-upstream.mjs`：23/23 与固定上游逐字节一致。已完整读媒体核心、错误/签名工具、HTTP入口与清理、桌面/手机消费者和测试；原桌面/手机 UI/原生网络栈未运行。

## 必要适配与保留差异

- 配置缺省继续返回不支持，不伪报能力。配置使用受信固定 publicBaseUrl，HTTP 只允许显式回环测试；不从 Host/转发头推导签名地址。根宿主接线由总控负责。
- MediaStore 原源码直接复用，不重写流式落盘/Range/签名/清理。每个 owner/region 用确定性散列目录与独立运行时签名 key；增加跨 owner 总预算、账户预算和有界票据/实例/并发预算。
- 裸字节 URL 继续是短期 bearer capability，不额外要求客户端发送 JWT。随机票据仅在内存保存签发时 token 与完整身份；每次 PUT/GET/HEAD 重验 CloudAuthenticate 并对照 owner/region/device/session，长传输期间继续复核。日志/磁盘不保存 JWT 或票据。共享整个有效 URL 仍代表主动共享能力，不能声称可辨认裸请求实际来自哪台设备。
- 重启保留对象，丢弃所有内存票据与上传预约；旧 URL 失效，客户端重新 presign-get 后恢复读取。原桌面每次 download/openMediaStream 都重新预签名，但一次正在进行的传输会失败，需要调用方重试；不把这写成无缝恢复。
- 原公开存储的 PUT URL 一次性使用。客户端网络重试若首次尚未到服务可成功；若服务已消费预约，则同 URL 重试被拒，需新一次上传操作。这是继承公开自建存储、区别于可覆盖 OSS PUT 的已知差异，不暗改原内核或假称透明续传。
- 共享任务跨账号媒体 `sharedTaskId` 保留原 NOT_SUPPORTED；尚无对应成员授权桥，不去掉此检查来制造表面可用。
- DELETE 先取消本账户同 key 的在途上传再调用原 delete，防止用户取消后迟到写入。服务关闭等待断流清理；定期原 sweep 回收过期与孤儿文件。

## 明确分歧与边界

以下均为 `intentional-divergence`，不是官方私有 OSS 后端的直接移植：

- 账户 owner/region 外层身份取代独立 relay 凭证；原 HMAC URL 外再加内存随机 ticket。owner 目录为 `sha256(JSON.stringify([region, ownerId]))`，对象 metadata 仅沿用原 size/contentType/createdAt。上传/下载使用签发会话的完整 owner/region/device/session 校验；单账户其他有效设备可重新预签名同一 key。
- 默认单对象 **2 GiB**、单 owner **2 GiB**、全实例 **10 GiB**、对象 **24 小时**、URL **5 分钟且不晚于签发会话到期**；原 relay 的每实例总量 10 GiB / URL 1 小时与多租户预算不同。`maxObjectBytes/maxOwnerBytes/maxTotalBytes/objectTtlMs/urlTtlMs` 可由宿主显式配置。短链接减少被转发后的暴露窗口，但慢网超过 5 分钟的传输会被终止；不承诺断点续传，可按部署策略调长 urlTtlMs，仍受会话到期约束。
- 内存最多 128 个 owner 目录实例、4096 张票据、128 个含待鉴权阶段的字节请求；目录实例不会自动淘汰，这一批适用于受控账户规模。达到上限明确失败，不声明支持任意规模多租户。生产还需代理层请求频率和磁盘/inode 预算。
- 原对象 sweep 改为每分钟尝试，进行中的 PUT 阻止同 bucket sweep，sweep 期间新字节请求等待并重验会话。上传预约到期随维护释放；服务关闭等待活动传输、删除和清理完成。
- 长传输的撤销检查使用服务维护周期（默认 1 秒，认证最多等待默认 5 秒），不承诺瞬时撤销。后续停机修复已将账户最终复核前置到对外 200 之前，未提交对象不可预签名读取；成功响应后不再因正常停机或迟到维护结果删除，见 [停机竞态验收](device-media-shutdown-2026-11-02.md)。客户端取消/DELETE 则先切断并等待写入收尾，防止迟到发布。
- 仍继承原内核的 24 小时清理、一次性 PUT、无 Range 续传上传、非 fsync 的原子改名语义。重启/会话撤销/缩短 URL TTL/取消可能中断传输。要回退可关闭 `DeviceLinkOptions.media`，保留媒体目录以便后续恢复重新签名；不迁移或删除独立 8443 和伙伴 `/v1` 数据。

## 本地验收结果

Node **22.22.3** / pnpm **10.33.2**，macOS 本地，仅系统临时目录、合成账户、loopback；未安装依赖，未启动 Electron/Expo，未访问服务器。

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run services/device-link/media.test.ts services/device-link/service.test.ts services/runtime.test.ts --maxWorkers=2` | 3 文件 **46/46**；其中新增媒体 BDD **25/25** |
| `pnpm exec tsc -p tsconfig.json` | 通过（覆盖 services 与其导入的原 MediaStore） |
| `pnpm --filter @cindy/device-link-relay exec vitest run --maxWorkers=2 -t 'media relay'` | 原媒体 **2/2**；其他 43 项名称过滤未运行，不记为通过 |
| `node services/device-link/verify-media-client.mjs` | 固定 commit 原 `uploadBuffer`、`uploadLocalFile` 小文件及真正 **65 MiB** 流式上传、`downloadToBuffer`、`openMediaStream` Range、`downloadToFile` SHA-256/size 校验与错误、`removeRemote` 通过 |
| `node packages/device-link-relay/scripts/verify-upstream.mjs` | 原 **23/23** 文件与固定 commit 一致 |
| `git diff --check` | 通过 |

先写原媒体断言时实测 2 项因预签名 501 失败，接线后转绿。新增 BDD 涵盖默认未配置、固定公共 origin、PUT/GET/HEAD/Range/416、签名篡改和重放、Content-Length 与 chunked 超额、owner/region/device/session/到期/撤销、并发预约预算、正在上传时 abort/DELETE/revoke/shutdown、下载取消、重启恢复与旧链接失效、凭据未落盘、TTL/孤儿回收和共享任务拒绝。

互操作脚本从 `UPSTREAM.json` 固定 commit 通过 `git show` 提取原 `mediaTransfer.ts`、`mediaMime.ts`、`errorChain.ts`，缺对象即失败，可用 `OLUME_UPSTREAM_GIT` 指向含该对象的 checkout。它只替换应用能力/账户 API/共享任务/日志/IPC 文件权限错误边界，以及以 Node fetch 替代 Electron net.fetch；**不证明 Chromium/Expo 网络栈、真实登录刷新或真实 UI 已通过**。脚本另外编译当前服务为独立临时 CJS bundle，原媒体 TS 导入无需新增依赖或修改打包内核。

code-simplifier 复核仅整理本批账户适配：传输执行/取消收尾单独成方法，鉴权与登记之间不插入异步空窗；不重排旧 WS 或其他模块，不修改原 MediaStore。

## 总控接线清单与未验证项

当前是**账户媒体模块本地完成，443 产品链路部分完成**；根宿主默认仍没有传 `media`，不能宣称正式 443 媒体可用。此分支不含此前独立 TURN 提交 `9d780bc10a63b14c19df34cc1cc46d7c91be80c1`，总控可分别 cherry-pick，根 package patch / changelog / README 由总控合并时统一更新。

1. `services/runtime.ts` 的 `createDeviceLinkService` 传入 `media: { publicBaseUrl: config.publicUrl, allowLoopback: ... }` 与选定预算。生产固定 HTTPS origin；不要从请求 Host/转发头构造。字节路由 `/api/device-link/relay/blob/` 在普通 Bearer 路由之前，**不能**被统一 JWT 中间件拦截；只由票据内的原会话复核。
2. 根 `apps/account-service/src/http-server.ts` 当前 `server.requestTimeout = 30_000`，必须设计适用于媒体流的请求超时，再实测慢上传/取消；不能仅修改 Nginx。保持 header 超时和 JSON 请求限制，媒体应流式交给本模块。
3. `deploy/alicloud/nginx-cloud.conf` 当前 `client_max_body_size 100m`，需为 blob PUT 独立制定最大值（若开放 2 GiB 则需相应容量），复核 30 秒上传空闲超时、关闭 request/response buffering、客户端 abort 传递、Range/HEAD；不要让所有 JSON API 同时放开到 2 GiB。现有 access_log 仅 method/status/time 且 error_log 不记录 URL，继续保证 `ticket/exp/sig` 不进日志。
4. 纳入新路径 `<config.dataDirectory>/device-link/media/<owner-region-hash>/` 的磁盘预算、inode、冷备/恢复与清理；RAM 票据不备份，重启必须重新预签名。目录 0700、临时/对象/metadata 0600 沿用原内核；Windows ACL/rename 实机与 Linux 磁盘耐久尚未验证。
静态跨平台检查：生产媒体模块只使用 Node fs/crypto/http/stream 和 `path.join`，没有 Shell 调用、平台分支、图标或原生二进制载荷；关闭在途写入后等待 pipeline 收尾再删除，路径没有手写 Unix 分隔符。本批 macOS 实测通过；Windows/Linux 运行与 CI 未执行，不写成已验证。

5. 总控在根 runtime 开启后补账户真实注册/登录/撤销 + 编译产物 HTTP 路径、Linux Nginx TLS 大文件与恢复验收，再由获准的真实桌面/手机验证产品入口。共享任务跨 owner 成员授权 **blocked**；不把此批作为群聊/伙伴 `/v1` 对象、独立 8443 或完整云对齐的完成证据。
