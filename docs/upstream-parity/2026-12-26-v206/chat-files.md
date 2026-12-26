# 桌面群聊回复附件

2026-12-26。专项基点 `eb54d98d9575e214142b16154371d107b5fb1d95`，对照上游 `v0.1.206` 的 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。复用部分依 Apache-2.0，Copyright 2026 XD Inc.，沿用仓库 LICENSE 和 NOTICE。

## 已接通的实际链路

- 旧入口 `apps/desktop/src/main/maker-ipc/chatServer.ts` 的普通发言只收集任务图片。群里要求 BOT 提交报告时，即使本轮工具成功交付 PDF，其他成员也可能只看到“已生成”。
- 群聊和话题由 `ensureBotGroupLaneSession` 保留实际任务的工作目录，含同时创建时采用已有任务的情况。`runExecution` 保存目录，`settleLaneTurn → deliverSettlement` 处理普通发言及依次发言。分工步骤保持各自原来的工作目录与产物通路。
- 移植 `chatServerReplyFiles`、`chatServerReplyImagesCore`、`chatServerReplyAttachments`、`turnImages.readTurnDeliveries` 和对应测试。按同一任务的输入、回复锚点配对工具调用和成功回执，排除已回退、私下回复、子代理、失效采样、远端主机与其他插件的回执。合并显式交付、Markdown 文件链接和图片，按真实文件身份消重。代码示例与行号引用不作为文件上传。
- 按上游 `chatExecutionCore`、`chatExecutionSettlement` 和 `chatServerMediaCore` 复用执行授权与分段上传。当前实现继续使用桌面原有的群服务和媒体适配器。普通回复要求有原始工作目录及发起人。仅聊天的访客不会触发附件上传。工具访客沿用群内该 BOT 主人明确授予的工具访问权。上传前及各阶段查成员、持有人、授权修订和执行租约，文件重新读取时核验用户、任务、目录、清空时间、文件身份与重试摘要。
- 部分附件不可用时保留可发送内容并作提示。临时错误保留执行结果，签名上传退避、收据冲突和提交回执丢失使用原有或确定性操作标识恢复。工作目录外的目标、设备路径、硬链接和工作目录外的符号链接均不会作为回复文件上传。

## 与 OLUME 云源码的核对

对照独立云仓 `650b7827a1775cd37ca051d10e285de1d0aa8764` 的 `services/companion-cloud/{index,objects,model,guestAccess}.ts`。群附件沿用 `POST /v1/conversations/:room/media`、签名 PUT 和 `POST /v1/conversations/:room/media/:id/complete`。向执行提交的附件块仅包含 `type`、`mediaId`、`caption`，无需新增云协议。云端单件上限 100 MiB，桌面单条回复沿用 20 个附件与本地任务图片 20 MiB 的限制。未修改云仓、外部 IM 通道、账户、角色或生产配置。

## 验收与范围

- 桌面群聊入口回归用合成 SQLite 会话和临时 PDF 驱动实际领取、派发和结算，模拟控制面与上传端口。覆盖主人、授权工具访客、聊天访客、撤权、他人 BOT、切号、换目录和上传途中撤权。桌面 22 个文件 1179 项通过，含群聊消息及附件卡片的组件测试。共享层 2 个文件 27 项通过。
- 在独立的本机回环里，使用云仓 `services/companion-cloud/testHarness.ts` 创建合成身份与群，实际调用领取、成员查询、心跳和完成接口。桌面真实 `prepareChatReplyFiles` 读取临时 SQLite 回执与指向同一 PDF 的正文链接，得到一个附件。真实 `createChatMedia` 通过 HTTP 完成准备、传输、封存和下载。测试适配器只把签名对象 URL 的主机换成回环监听地址，保留路径和票据。重复提交完成仅一条 BOT 回复，同一合成账号另一设备下载字节一致，未入群账号读取返回 404。上述两层独立验证，未启动 Electron、连生产或向真实收件人发消息。
- 桌面 `pnpm --filter desktop run typecheck`、共享层 `tsc --noEmit`、测试卫生和五语术语检查通过。增加上传重试用例后按桌面 tsconfig 复核全部改动的 TypeScript 文件。桌面改动文件相对专项基点无新增 ESLint 诊断。
- 上游行内附件跳转还依赖群消息和 Markdown 渲染器的受限链接处理。本批使用文字标签及独立附件卡片，未在群中写入客户端不能解析的专用链接。富组件只按本分支已有的围栏解析器处理，未引入上游的行内富组件或重复绑定语法。独立私聊同步、移动网页、跨账号实机、安装包和线上服务不在本次验收范围。
