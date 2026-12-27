# OLUME 钉钉文件回传

工作项 F02；2026-10-27（Asia/Shanghai）。工作树 `OLume-next-worktrees/feature-parity`，分支 `codex/dingtalk-files`，基线 `3f34a7a636562f28f1f8ab922cb74326a8dc9e6e`。本批只改钉钉传输及必要 IM 测试/胶水；根状态、版本、CHANGELOG 与远端同步由整合会话负责。

## 来源与实施前映射

- Cindy [makecindy/cindy](https://github.com/makecindy/cindy)，v0.1.115：`6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0；保留包的作者及根 LICENSE/NOTICE。
- 旧 OLume（本地 `/Users/horacejett/Documents/OLume开发`，远端 horacejett/OLume 的可见性未确认，无本批发布 tag）：`26227bf615c7ec290e6e65731e0e91adb3d358db`，只读参照。`apps/electron/src/main/lib/dingtalk-file-delivery.ts` 及其测试由 `aceda9b75872d0969461a82b867ba173c429a0ad` 引入；根 Apache-2.0，文件及该历史未标注 Proma 衍生。未复制 Planning/受管浏览器等 AGPL 模块。
- [历史盘点](../../upstream-parity/2026-10-27/feature-parity.md)保留当时“缺失”结论，本文件记录本批进展。

| 行为 | 旧版 / 已有新版证据 | 本批落点与验收 | 状态 |
|---|---|---|---|
| 上传文件、单聊/群聊模板 | 旧 dingtalk-bridge.ts `uploadOutputFile` / `sendOutputFile`；dingtalk-file-delivery.ts 与 4 个原行为测试 | 新 dingtalk/api.ts `uploadFile` / `sendUploadedFile`、index.ts `sendFile`；api.test / dingtalkIM.test 验证 multipart、mediaId、单聊/群聊 sampleFile | adapted-port |
| 用户/Agent 可达 | 新 shared/turnRunner.ts `chunkedTextHandle` → adapter.output.commitFinal；已有 `allowedFileRoots` | index.ts `commitFinal` → `sendFinalFiles`；adapter.test 使用真实 IM + 假平台验证私聊/群聊；沿用 allowedFileRoots / xdtRefs | adapted-port |
| 目录白名单 | 新 wecom/media.ts `resolveAllowedWecomOutboundFile`；两层路径/realpath 检查 | 直接复用现成路径/文件名函数（仅 import 别名），dingtalkIM.test 覆盖无根、越界、目录 junction/symlink；不改企业微信实现 | adapted-port |
| 超时/账号代次/连接关闭 | 新 DingTalkApiClient activeRequests/close；IMHost.accountScope 与 connectionVersion | api.ts `request` 覆盖 JSON 正文 30 秒期限；index.ts `captureOutboundGuard` 复核账号与连接代次，关闭立即 abort；虚拟时间及挂起上传测试 | adapted-port |
| 平台失败及不重放 | 旧版检查 HTTP/业务响应；新版 SendFileResult 现成五类 reason | api.test 覆盖 HTTP/业务拒绝、无回执、收件人拒绝/限流；dingtalkIM.test 验证阶段 reason、脱敏日志与显式失败提示 | adapted-port |
| 原文本/图片 | 新 api / dingtalkIM / outbound 测试 | 现有通道回归，公共 wire 不变 | direct-port（本批回归通过） |

## 官方协议核验

2026-10-27 只查询钉钉官方文档。网页正文为动态加载，按其官方前端声明的公开文档源 `https://icms-document.oss-cn-beijing.aliyuncs.com/zh-CN/dingtalk/orgapp/topics/<slug>.html` 读取同一正文；未根据搜索结果中的博客/MCP第三方实现猜参数。

- [上传媒体文件](https://open.dingtalk.com/document/orgapp/upload-media-files)：OAPI token、multipart `media`、`type=file`；普通文件上限 20 MB，上传格式范围比消息模板更宽。
- [机器人消息类型](https://open.dingtalk.com/document/orgapp/types-of-messages-sent-by-robots)：`sampleFile` 使用 mediaId、fileName、fileType；当前文档列出 xlsx/pdf/zip/rar/doc/docx。以模板支持集为发送范围，其他普通文件明确失败，不偷偷改扩展名。
- [单聊批量发送](https://open.dingtalk.com/document/orgapp/chatbots-send-one-on-one-chat-messages-in-batches)：userIds、robotCode、msgKey/msgParam；回执 processQueryKey，invalidStaffIdList、flowControlledStaffIdList 不能忽略。
- [群聊发送](https://open.dingtalk.com/document/orgapp/the-robot-sends-a-group-message)：openConversationId、robotCode、msgKey/msgParam；返回 processQueryKey。固定主动 API 不依赖短期 sessionWebhook。

## 生产与新旧并行边界

旧版仍是有真实用户的生产系统。此次开发不修改旧仓、生产 DNS/端点/代理、共用数据库、认证密钥、额度计费，不撤销旧 token、不停旧服务，也不自动迁入或启用 IM 配置。

所有验证只用合成 Bot 配置、临时文件和假 fetch/Stream。新旧客户端共用同一真实 Bot 凭据可能产生连接竞争、重复回复及平台限流；**正式联调必须使用独立测试 Bot**。源码通过不代表容量、连接共存或生产交付已验证。实际切流/账户迁移必须由整合会话另交影响、灰度和回退方案；新版发布不绑定旧服务全量切换。

## 验证与交接

本批实现已闭环到实际宿主出口，但真实平台/桌面验收仍未完成，不能据此宣称 F02 全部功能或生产交付完成。

### 验证环境与结果

macOS 本地 Node/pnpm（工作树独立依赖由整合会话安装，本批未安装依赖）。命令前统一使用：

```sh
export PATH=/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH
```

在仓库根执行：

```sh
pnpm --filter @cindy/im exec vitest run src/dingtalk src/__tests__/xdtRefs.test.ts src/wecom/__tests__/media.test.ts --maxWorkers=2
pnpm --filter @cindy/im exec tsc --noEmit
pnpm --filter @cindy/im exec eslint src/dingtalk
```

- BDD 先红：初次仅跑 dingtalkIM.test，新增私聊、群聊和终稿文件共 3 项失败，原有 18 项通过；实现后转绿。
- 最终包回归 **7 文件 / 105 项通过**，约 1.1 秒；其中 DingTalkIM 41、API 26、入站 4、远程图片正文 3、lane codec 2；共享 xdtRefs 19、既有 WeCom 文件边界 10。
- 类型检查与钉钉目录 ESLint 退出码 0。没有新增依赖或公共 wire 字段，不涉及 Jotai/renderer/IPC 存储变更。

在 `apps/desktop` 执行（定向 ESLint 退出码 0）：

```sh
pnpm exec vitest run src/main/im/dingtalk/__tests__/adapter.test.ts --maxWorkers=2
pnpm exec vitest run src/main/im/shared/__tests__/turnRunnerSendOutcome.test.ts -t 'commits one terminal payload|materializes local Markdown images' --maxWorkers=2
pnpm exec eslint src/main/im/dingtalk/__tests__/adapter.test.ts
```

- adapter **12 项通过**，包括两个新文件交付入口测试，直接使用真实 DingTalkIM / adapter，只有 Stream、平台网络和群窗口持久层被替换。真实用户数据库未读写。
- turn-runner 定向终稿/allowedFileRoots 传播 **2 项通过 / 146 项未选取**，约 4.3 秒；没有修改 shared turn-runner。已有正常收口携带 allowedFileRoots；异常降级分支未带 roots 时文件关闭发送，不扩大授权目录。
- 扩展执行完整 turnRunnerSendOutcome.test 与 adapter 时 **159 通过 / 1 失败**：`sends retirement recovery separately after the personal IM turn has completed` 第 1347 行期待 “重启 Cindy”，实际品牌文案为 “重启 OLUME”。`git show HEAD:.../turnRunnerSendOutcome.test.ts` 确认基线即含该断言；本批未改该文件、Pi 或 i18n，不在本批顺带修正。
- `node scripts/check-test-hygiene.mjs` 因此 checkout 无 `refs/remotes/origin/main` 退出码 2，未修改 Git 远端引用或基线来绕过。补用同脚本导出的 `scanTestSource` 检查三个变更测试：resetModules、realWaits、sourceReads 均为 **0**（可复现命令如下）。

```sh
node --input-type=module <<'JS'
import { readFileSync } from 'node:fs';
import { scanTestSource } from './scripts/check-test-hygiene.mjs';
for (const file of [
  'packages/lizi-im/src/dingtalk/__tests__/api.test.ts',
  'packages/lizi-im/src/dingtalk/__tests__/dingtalkIM.test.ts',
  'apps/desktop/src/main/im/dingtalk/__tests__/adapter.test.ts',
]) {
  const result = scanTestSource(readFileSync(file, 'utf8'));
  console.log(file, result);
  if (Object.values(result).some(value => value !== 0)) process.exitCode = 1;
}
JS
```

### 保留差异与运行语义

| 差异 | 状态 / 原因、影响及回退 |
|---|---|
| 普通文件仅 xlsx/pdf/zip/rar/doc/docx，单个 ≤20 MiB，每轮 ≤4 个 | `intentional-divergence`：依据当前官方 sampleFile 支持集及有限单轮资源；不借改名伪装不支持类型。其他扩展名返回既有 UPLOAD_FAIL，不扩大公共 reason。未来以官方合同加测试后扩展；用户可主动打包 ZIP。只验证扩展名及文件边界，不声称做了文件内容安全扫描 |
| 仅宿主批准任务目录文件可从模型终稿自动发送 | `adapted-port`：共享 lexical + realpath 白名单，缺 roots / 远程工作区 / 符号链接逃逸均拒绝。低层 sendFile 是可信宿主接口，本身没有模型目录授权；模型只走 commitFinal，未新增任意路径工具。复用现有路径边界，不新增文件沙箱或承诺消除恶意并发替换目录的所有竞态 |
| 文件直接流式上传、不整块复制到内存 | `adapted-port`：Node fs.openAsBlob，stat 后再次由 Blob/上传层检查尺寸；中文名清理控制字符/路径，保持真实扩展名。没有磁盘中间副本、数据库/迁移或上传队列 |
| done 终态才自动回传文件，aborted/error 不发中间产物 | `intentional-divergence`：取消/失败时不自动发布不完整文件；如需某中间产物，应新一轮明确请求。连接关闭/账号代次变化阻止后续发送；公共 ChannelIM 尚无逐附件 AbortSignal，不承诺独立“取消上传”按钮 |
| 发送结果必须有 processQueryKey，拒绝 invalidStaffIdList / flowControlledStaffIdList | `adapted-port`：平台**受理回执**不代表用户已读或最终下载。HTTP/业务失败、无回执、超时均失败；不自动重放未知结果。重试须先检查聊天是否已有文件，再由用户显式发起；没有新增跨重启 exactly-once 或回执轮询存储 |
| token TTL 缓存、过期刷新；HTTP 401 / 非零业务码后下次显式操作刷新 | `adapted-port`：不在当前失败操作内自动重试；两个 Bot 各自持有缓存/robotCode/凭据，已验证隔离。30 秒覆盖上传/发送 JSON 正文及取 token；网络/平台错误不输出 URL、token、密钥、原始响应或本地路径 |
| 链接剥离与失败提示 | `adapted-port`：不把 xdt-file 本地 URL 发往钉钉；仅成功上传/发送文件，不伪造下载链接。失败提示含数量、支持范围和检查后重试建议，正文成功不等于附件成功 |

旧文件投递的四个基线行为按新边界复现：群文件 sampleFile、私聊图片 sampleImageMsg（原用例）、senderStaffId 优先（原入站用例）、mediaId 的 @ 归一化。空收件人同样在上传前拒绝，并补充空串/空白目标测试；新版沿既有 lane / owner 路由，未开放新的收件人输入。本批未运行旧应用，未改旧仓。

按 code-simplifier 完成新逻辑复核：直接循环检查拒绝名单、复用既有路径/引用解析器，把终稿文件派送抽为单一职责函数；没有新增通用策略框架、重复状态存储或无关重构。`git diff --check` 通过。

### 未验证与整合动作

- 未连接真实钉钉 Bot、真实 Stream、ASR 或付费模型；未启动 Electron/麦克风、未做安装包/Keychain/生产容量验证。当前 macOS 证据为 Node 合成行为验证，**不是 macOS 应用实测**。
- Windows/Linux 只审查 Node API、path/realpath、UTF-8 文件名、junction、AbortController、已有包运行时依赖与资源路径：没有新增 Shell、进程、图标或 native binary；未跑这两个平台的 CI/真机，不能标已验证。
- 整合会话更新 PROJECT-STATE / CHANGELOG / 包版本，再对基线品牌断言和可信远端 test-hygiene 门禁独立处理；本分支仅 DCO commit，不 push。
- 后续真实 IM 验收仅用**独立测试 Bot**，覆盖绑定用户私聊、群聊、实际 20 MB 限制、平台限流和文件下载；需维护者授权真实环境后执行，不占用旧生产 Bot 凭据。

## 下一会议最小批次建议（尚未实施）

直接承接已归档 M01/M04/M10 行为映射，优先做**官方会议插件的“导入音频 → 本地归档 → 历史/详情播放 → 删除/重启后恢复可读”**，无需先打通 ASR。采用现有插件 Library、受控文件选择及 cindy-media ingest/耐久引用能力；不新建 meeting.json 索引、私有音频目录/协议或另一套数据库。

1. 在官方插件实现会议记录（meetingId、标题、创建时间、媒体引用、导入状态、`待配置转写`），归档后登记既有媒体耐久引用。UI 清楚显示“已保存音频，尚未转写”，不能用听写文本冒充逐字稿。
2. 先闭环本地音频导入、失败不损坏原文件、重复操作/取消、删除后引用释放及重启可读；使用合成 WAV + 假 host 做 BDD，不需账号/ASR。文件能力若尚未由通用插件协议暴露，登记精确缺口并单独提交 host 能力合同，**本批不改插件基座或绕开沙箱**。
3. 麦克风录音下一小步复用 WebMicAudioEngine 底层，另做通用宿主采集/可靠落盘能力审查；当前 iframe 权限拒绝不能直接放开，VoiceInputSessionRecorder 调试录音也不能当正式归档。不得阻塞上述导入归档闭环等待服务上线。
4. 后续 ASR 采用独立可重试作业，区分真实/估算/缺失时间戳和多人说话人能力；先接明确支持的 BYOK，再按服务专项合同决定托管。保留音频，ASR 失败不删除档案，不自动调用旧生产账户/网关。此次只是下一可执行批次建议，不代表会议功能已经交付。

