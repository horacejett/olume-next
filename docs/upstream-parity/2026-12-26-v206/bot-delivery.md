# 本人 BOT 交付原件的桌面取件入口

2026-12-26，基线为桌面 `932f3344d4`、移动 `8c1119bb`、上游 v0.1.206 `ac1bb38cef`。

## 移植范围

上游 `apps/mobile/src/session/DeliveredFiles.tsx` 依靠宿主传入的通用文件解析器。`device-link/mediaFetch.ts` 支持按路径和版本导出，未定义本人 BOT 归属与交付回执校验。旧桌面通过真实 `runInvoke` 复现不识别本次专用定位协议。移动基线保留文件卡，点击尚不能保存本人 BOT 的原件。

桌面采用独立的回执授权入口。复用上游消息工具归一化、`isDeliveryTool`、`extractTurnFiles`、`toolFileUrl`、`readFileVersion`、`mediaFileExportCore` 和 `uploadLocalFile`，沿用既有 `deliverFilesCore` 敏感路径规则及 `sharedTaskFileReferences` 失败判断。上游来源为 XD Inc.，Apache-2.0，保留原许可。普通任务的请求和响应未改。大件传输允许调用方传入校验后打开的文件句柄，换栈重试始终从同一句柄起点读取，避免凭路径重新打开替换件。

## 调用与兼容

1. 由已获控制授权的同账号设备调用 `local-db:bots:get`，参数为 `[botId]`。仅在响应的 `dmDeliveredFilesSupported === true` 且属于本人主会话或其个人历史时提供此入口。字段缺失时保留卡片和电脑查看提示。
2. 服务端使用 `URLSearchParams` 生成 `olume-bot-delivery://history?` 查询串，包含 `botId`、`sessionId`、`toolUseMessageId`、`messageId`、`deliveryIndex`、`name`。两个消息 ID 分别为调用与回执主键。使用回执中的零起始下标和精确原名，不接受文件路径、对象键或预签名地址。
3. 通过 `device-link:media:fetch` 单参数 `{url, prepareOnly:true, metadataOnly:true}` 取得版本、大小和类型。版本为 64 位小写十六进制，包含回执身份与文件版本。最多 64 KiB 的文件以 `{url, prepareOnly:true}` 取回内联字节。更大原件的元数据含 `supportsFileExport:true`，继续使用 `{url,fileExport:{action:'start',version}}` 和 `{url,fileExport:{action,transferId}}`。对 `status`、`accept`、`cancel` 都补齐相同 URL。按已有协议校验每次响应，并在下行分段前复核元数据版本。
4. 文件范围沿用显式交付的每次 1–20 件和每件不超过 100 MiB。网页支持 PDF、TXT、MD、PNG、JPG、JPEG、DOCX、XLSX、PPTX、ZIP。无权、过期、撤回、变更、同名错配或旧版不支持时不回落到普通任务取件。

## 权限及剩余边界

- 桌面复核连接代际、账号及数据库实例、设备、当前 BOT 归属、工作区和两条未撤回的关联消息。仅接受本人在该 BOT 默认工作区内的显式成功交付。排除共享、IM、远端主机、群聊、话题、委派、清空边界以前的记录及非活动 BOT。归档动作可将多种关联改为 history，故仍需复核路由、委派记录和有效主会话。
- 拒绝软链接替换、多个硬链接、大小不一致及文件修改或状态变化时间晚于交付的文件。历史回执没有原始字节摘要，无法追溯证明交付时的每个字节。保留的工作区文件若更改过，需要重新交付。
- 连接断开、换号、撤权、取消或文件变化时停止交付。未接管对象沿用原中继的尽力清理与生命周期。已接管原件由接收方负责校验和回收。已下载的内容无法远程撤回。

## 核验

- 临时目录、内存 SQLite、真实 `deliverFiles` 与 `dispatch`，中继 HTTP 使用合成响应。桌面 9 个文件 1,117 项通过，覆盖当前和历史会话、同名多件、错误配对、伪造路径、替换、清空、重放、背压、换号、撤权、导出接管与回收。覆盖 `dispatchSendSafety`、`mediaTransfer`、`mediaFetch`、`botHistoryAudio`、`sharedTaskFileAccess`、`sharedTaskMediaAccess`、`dispatchEncryptedMedia`、`deliverFilesCore`、`botCanonicalSession` 的测试。
- 独立回环使用移动 `8c1119bb` 的 `scripts/pilot/absoluteMediaExport.mjs`、`session-media.mjs` 和 `task-control.mjs`。测试适配器补齐 BOT 定位 URL。对 65,536、65,537 和 2,097,469 字节的合成 PDF，内联、整件及三段 Range 均逐字节一致。未运行移动新增路由、真实设备、生产中继或真实账号。
- 桌面类型检查通过。变更文件单独复核类型及 ESLint 增量。集成方仍需将 H5 本人 BOT 按钮和服务端入口与本分支配对。可独立回退桌面专项，旧桌面不声明该能力。
