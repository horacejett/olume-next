# BOT 私聊原图与同机安装接管保护

2026-12-20。桌面代码和测试见 [3ddec5a6f3](https://github.com/horacejett/olume-next/commit/3ddec5a6f3b27534cb19607804241bb8d5e7b858)，基线为 `a71ee1df0a2ba348a49309421f5bdd9832693d7a`。**桌面专项已实现，跨端验收部分完成**。云端只在回环实例开启协商。正式部署、安装包与手机真机验收另计。未改总版号、共享 IPC、通用文档或其他仓库。

## 来源与复核

[makecindy/cindy 正式发行 v0.1.192](https://github.com/makecindy/cindy/releases/tag/v0.1.192) 与 [固定源码](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 对应 `1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036`。2026-12-18 03:24:30 UTC 发布，draft 和 prerelease 均为 false。XD Inc.，Apache-2.0。仓内 [LICENSE](../../../LICENSE) 与 [NOTICE](../../../NOTICE) 和上游逐字相同，Git 对象分别为 `d645695673349e3947e8e5ae42332d0ac3164cd7` 和 `8a0a725caa23a95d89f25fdd6475d847c12501f3`。

原 `dm-image-desktop/dm-image-desktop.patch` 的 SHA-256 为 `7a6c51bfdea9c09bda3ade5100864774274d6cf74aba236cb1926b9bd418ca3c`。在指定起点用独立索引复播 20 个文件，最终 18 个逐字一致。另两处是 `register.ts` 的删除回调与 `privateChatContext.test.ts` 的网络依赖隔离。原补丁保持只读，无须重复应用。

与 [v0.1.184](https://github.com/makecindy/cindy/tree/5703027da876b87484cb7f8fc37086b9fae8e332) 逐字比较，`privateChatContext.ts`、`botDmThreadContext.ts`、`chatReplyQuoteNote.ts`、`ledger.ts`、`taskImageMarkdown.ts` 及 SQLite 原测第 3210–3241 行均一致，原测在 v192 移至 3253–3284 行。v192 通用媒体增加路径解码回退、预备读取及 AgentNet 分发。BOT 原图只接受消息定位信息，保留受管缓存与账本校验，不向该入口引入通用文件路径回退。

## 行为映射

路径相对 [apps/desktop/src/main](../../../apps/desktop/src/main)。测试文件均在对应模块的 `__tests__` 下。

| 行为 | Cindy v192 源码与原测 | OLUME 入口与验证 | 状态 |
| --- | --- | --- | --- |
| 按已保存的同会话引用或话题根重读正文、文件名和受管图片 | `maker-ipc/{chatReplyQuoteNote,botDmThreadContext,privateChatContext}.ts`，`localDb/ipc/__tests__/botCanonicalSession.test.ts` 3253–3284 | 同名文件、`maker-ipc/privateChatSource.ts`、`cindy-media/privateChatImage.ts`，`botCanonicalSession`、`privateChatContext` | adapted-port |
| 普通发送、同轮插话、话题去重和接收后记忆 | `maker-ipc/register.ts` 24333、24795，`makerSendTransaction.ts` 1972–2036，`makerSteerTransaction.ts` 203 | 本地主流程与 `register.ts` 内联插话、`agent-input-coordinator.ts`，对应事务、队列、`botSessionInputGuard`、`wireNoteMemory` 测试 | adapted-port |
| 复用来源会话账本、受管缓存及媒体传输 | `cindy-media/{ledger,taskImageMarkdown}.ts`，`device-link/dispatch.ts` 7576、`mediaFetch.ts` | `privateChatImage.ts`、`device-link/{dispatch,mediaTransfer}.ts`。验证 MIME、大小、链接、哈希、重发、背压与撤权 | adapted-port |
| 为 H5 提供只含消息身份的原图取件，队列和模型发送前复核授权 | 通用媒体调用无法证明目标 BOT、原消息及引用关系 | `localDb/ipc/bots.ts`、`device-link/botHistoryImage.ts`，`dispatchSendSafety`、`mediaTransfer` 和下述 H5 回环 | intentional-divergence |
| 本机删除、后台重试、迁出及接管 | `maker-ipc/register.ts` 18002、`chatServer.ts` 1391、1529，`companion-cloud/runtime.ts` 194–207、729–792、995–1065、1578–1606、2037–2067，`state.ts` 64、`store.ts` 55 | `botLifecycleService.ts` → `register.ts` 的 onDeleted → `runtime.retire`，`retirement.ts` 的真人 v2 标记，`state.ts` 的账户与端点隔离状态。对应 `control`、`retirement`、`chatServerCompanion` 测试 | adapted-port |
| 同机停用两次写入均携带首次确认的安装条件 | 上游控制测试 1732–1843、1911–1974、2255–2483。上游主力条件无法区分同设备的两份安装 | 云仓 `docs/upstream-parity/companion-install-v184.md` → `chatServer.ts` 协商 → `claimInstall`、`retireWithInstall`、`confirmRetirement`。真实 HTTP 见 `twoDevices.harness.test.ts` | intentional-divergence |
| 生产端到端、真实安装包、多进程和手机实机 | 需要独立发布与测试设备 | 本批只验证源码、模拟设备及隔离回环 | blocked |

上游控制运行时和测试 Git 对象分别为 `26f59b244f3ee7a3ca5a070ca73174804c913c7b` 和 `e71b5c42b1d78032b1b4595d46e402e11d638f0a`。先用临时夹具运行原私聊模块与上述 SQLite 断言 1/1，再转译原控制模块与选定原测 24/24。测试夹具适配会话、资料、镜像和临时目录。没有运行整个上游应用。

## 使用与兼容

- 读取 `local-db:bots:get` 后分别检查 `dmHistoryImagesSupported === true` 和 `dmContextImagesSupported === true`。旧端继续显示文字、文件名或原有提示。话题能力不代表图片能力。
- H5 先核对原文及已保存的引用指针，再向同账号桌面发 `device-link:media:fetch`。使用 `olume-bot-image://history?` 加 `URLSearchParams`，七个字段为 `botId`、目标 `sessionId`、`sourceSessionId`、行 `messageId`、`clientId`、`role` 和 `index`。仅允许本会话或对应主会话的确切话题根。受管引用去重后按 0–5 定位，已失权的受管图不改变后续序号。拒绝访客、任意路径和失效记录。
- 先传 `prepareOnly: true, metadataOnly: true`，再用同一定位和 `thumbnail: false` 取原图。核对 size、MIME 和 SHA-256 version。沿用 PNG、JPEG、WebP、GIF，H5 单图上限 8 MiB，256 KiB 以内内联，其余走私有中转。失败不转普通 URL。已交给底层连接的帧或已签发地址无法追回。
- 模型使用已保存的用户附件或 BOT Markdown 正文，沿用上游单张背景图 20 MiB、连同当前附件共六张的限制。图片按受管地址和路径去重。初次缺图保留文字并提示，已获授权后发生撤回、换号、断线或文件替换则中止。历史图只进模型输入，不写回用户原话。复核函数只留主进程内存，冷恢复的远端队列不可复用失效的图片授权。
- 只有 `/me` 声明主力能力、有效设备和真人账号且 `companionInstallRetirementVersion === 1` 时启用保护。处置字段独立协商。原删除入口未提供跨设备清除项目的确认，固定使用 `keep_project`。显式账户删除仍走旧合同。保留 OLUME 的只读预检，不按单条事件、待定标记或缺失处置清理项目。
- 认领后读回当前设备、安装及相邻版本。停用本身不认领，以 BOT 身份按键读偏好，再由真人写标记和 PATCH。两步携带相同的 `expectedInstallationId` 和 `expectedInstallRevision`，PATCH 另带 `expectedHomeDeviceId`。安装冲突使旧副本只读、清除原意图、作废缓存并刷新归属。主力冲突跟随新主力。旧注册回执不能代替复读。显式重新接管可为相同 ID 建立新版本。
- 断网重试只沿用已确认版本。未取得证明时停止，已保存条件在能力消失时冻结。旧待办不借用新证明，400 不剥离条件重发。成功或丢失回执后复读唯一停用主体、空主力和处置。无协商时保留原主力比较与重新核验安装的旧路径，仍存在最后一次检查和写入之间的同机接管窗口。共享同一有效会话的进程也无法仅靠安装 ID 证明物理身份。

## 可复跑验收

macOS 27.2.1 arm64，Node 22.22.3、pnpm 10.33.2、Vitest 3.2.7。复用锁文件对应的已有依赖，隔离目录、合成账号、临时 SQLite 和回环端口。下列命令从桌面仓根目录在 Bash 或 Zsh 中执行。测试规范检查的基线分支在本次测试时指向上述指定起点，本仓未配置 `origin/main`。

```bash
export XDT_ISOLATED=1
unset CINDY_CHAT_HARNESS_URL
pnpm --filter desktop run --if-present typecheck
GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene
pnpm --dir apps/desktop exec vitest run --minWorkers=1 --maxWorkers=1 src/main/maker-ipc/__tests__/privateChatContext.test.ts
(
  cd apps/desktop || exit 1
  pnpm exec vitest run --maxWorkers=2 --minWorkers=1 \
    src/main/__tests__/{mobileClientPromptNote.contract,mobileClientPromptNote,normalizeAttachmentsOss,olumeAnalyticsDisabled}.test.ts \
    src/main/cindy-media/__tests__/{blobStore,chatAttachments,ledger,sniffMediaMime,taskImageDelivery}.test.ts \
    src/main/device-link/__tests__/{botHistoryAudio,dispatchMakerEventBatch,dispatchSendSafety,dispatchWeakNetwork,mediaFetch,mediaTransfer,originalAudioCapabilityDispatch,providerShareDispatch,providerShareInvokeIpc,remoteBotSessionBoundary,remoteInvokeSendGuard,sharedTaskDispatch,sharedTaskMediaAccess}.test.ts \
    src/main/localDb/ipc/__tests__/botCanonicalSession.test.ts \
    src/main/maker-ipc/__tests__/{agent-input-coordinator,agentHandoff,botReleasedHostCompatibility,botSessionInputGuard,makerSendTransaction,messageSourceNote,normalizeAttachmentsTemp,privateChatContext,queuedAttachmentOwnership,sessionSendHandler,wireNoteMemory,botLifecycleService,chatServer*}.test.ts \
    src/main/utils/__tests__/readBoundedFile.test.ts src/renderer/__tests__/olumeTapdbDisabled.test.ts \
    $(find src/main/companion-cloud/__tests__ -name '*.test.ts' ! -name '*harness*' | sort)
)
git diff --check a71ee1df0a 3ddec5a6f3
node scripts/check-dco.mjs --base a71ee1df0a --head 3ddec5a6f3
```

- 实跑 62 文件，3,382 项通过，0 失败，52.61 秒。仅跳过 `readBoundedFile.test.ts` 的 Windows 盘符大小写用例。新文件 `privateChatContext.test.ts` 单跑 9/9，1.43 秒。其余覆盖包含原图、队列、主力、生命周期、通用媒体、访客边界和 TapDB 禁用。类型检查、差异检查及代码提交 DCO 通过。测试规范 362 文件符合基线。用仓库 ESLint 对照 27 个改动的 TS 文件，既有 50 条，修改后 50 条，逐项新增 0。
- 原图测试使用临时文件和真实 SQLite 账本。原有文字说明无法证明模型收到图，新增原图测试覆盖受管文件、同名替换、越界及撤权。安装条件最初新增回归有 16 项失败。后续先复现断网丢失版本与显式接管未重签，再复现后台认领晚到、主体替换和非真人身份等问题。最终控制、停用和协商三文件 181/181，已包含在上述回归中。
- 上游原测和额外跨仓夹具只在本机 `.codex-audit/` 运行，未提交临时源码或依赖。私聊回环 5/5，使用移动 `8e55b92fc354163e6bd3edcb9e6a67c45e8bbca0` 原文与引用读取、合成定位请求、真实桌面分发和 `Session.send`。模拟视觉服务与模型适配器。正常送达话题根图和引用图，持久化或视觉处理期间撤权时模型适配器调用数为 0。

### 安装条件与冲突

`CLOUD` 指向独立云源码目录。原云 `f6bafe5f1598b6a828cacda2941ee8f0001df263`（0.1.53）运行第一条。后两条要求云模块支持隔离实例选项并真实返回能力。脚本仅创建临时数据目录，子进程使用独立 HOME。协商来自服务实际返回的 `/me`，测试环境标志只控制断言和场景选择。

```bash
CLOUD=../OLume-cloud
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$CLOUD"
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$CLOUD" --install-retirement
node --experimental-transform-types scripts/companion-loopback-smoke.mjs "$CLOUD" --install-retirement --sqlite
```

| 实例 | 结果 |
| --- | --- |
| 固定旧云、开发副本缺省关闭 | 分别 3 项通过，跳过 4 项协商专用测试 |
| 开发副本开启，JSON | 7/7，4.03 秒 |
| 开发副本开启，SQLite | 7/7，3.34 秒 |

集成用例以两个运行时共用一台设备和账号，分别在 A 写标记前、PATCH 前由 B 显式接管，再测相同安装 ID 只递增版本。三种冲突均保留 B 和主力，无残留标记，A 清除待重试且不再持有安装。正常路径读回停用、空主力与 `keep_project`。旧用例只在接管完成后看状态，无法检出上述竞态。回环使用真实 HTTP、桌面运行时、云端事务与存储，身份认证和桌面资料宿主由夹具提供。

为固定并行开发中的云源码，在旧云归档上替换以下 `services/companion-cloud/` 文件并重跑三组，Git 对象如下。

```text
index 17c3ac16e077ed6b33c1b617a2fc4762ecbd9840
model 015bf469518cbd0cdf2148d1b27ea0de0359640f
retirement c2113ccc4eef26b3ca4f2fcccee2d9167d663927
state 3ad322b6218418a1761a9f80f6e16745cdb150e6
inbox e5671218366049cb03175d037183665a91b21885
inboxState 88cb19b3ef6b92ddb9bc1ac02c628f3e99c25df3
upstream/peerInbox 623cbac34ab9c9ae3d506bcc10329e9f0147e984
```

### H5 原图回环与限制

另用移动仓 `e85e258bdb0665993608d03907306c7b43675306` 上的开发副本，复制当时的 pilot 源码到隔离目录。调用移动端 `loopback-fixture.mjs` 的模拟账号登录，向真实 `POST /api/olume-pilot/media` 发话题根图请求。设备列表、会话和 BOT 资料为合成数据，消息读取接入内存 SQLite，媒体调用转交桌面 `runInvoke`。1/1 通过。实际两次请求使用相同七字段定位，PNG 与源文件逐字节一致。关闭原图能力时返回 409 且没有媒体请求。在元数据与实际下载之间删除账本授权也返回 409。

| 移动端 scripts/pilot 文件 | 实测 Git 对象 |
| --- | --- |
| dm-images.mjs | `c51a962ff6a48418ff7a0bce5baa391359983783` |
| dm-root.mjs | `49e21738948b32e3d6c155b7223ab5dad7aaeece` |
| dm-threads.mjs | `adbd751ae483d7ba717ec7e2f693f8d827aa5265` |
| routes.mjs | `0046a45e72ece62b0a0546b3cb73e8f3069e7104` |
| session-media.mjs | `f55cc6c978a1bc570c2e705fa27f7a2f642997ca` |
| loopback-fixture.mjs | `895e60742a50e33391e7a6c191f50ce20b1d8021` |

**未验证的场景包括**真实账号、IM、外部模型、OSS、跨进程物理设备、Electron GUI、浏览器、手机实机、项目文件清理、生产环境、Windows/Linux 运行和安装包。静态检查覆盖 27 个 TS 文件中 972 处相对导入的大小写、路径及平台差异，无新增 Shell 调用、进程终止、图标或打包资源。未新增依赖、数据库表或历史迁移。

**回退**。先停用 H5 新入口并停止云端新增协商。已发出的受保护意图不得删条件重投，先在支持该合同的版本核对待定标记和本地重试记录。确认没有未决写入后方可撤回本次桌面提交，恢复原文字引用及原主力核验流程。
