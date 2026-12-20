# 对话收件箱移植与联验记录

本专题在独立分支 `codex/peer-inbox-v192` 上推进，桌面基线 `a71ee1df0a`，核心提交 `e7dfb80ed7`。本机云仓使用 `codex/olume-cloud` 的 `d16c0638ee227410a7513439244eed4f33c7fdc8`。本批没有合入发行分支、注册产品入口或改动线上服务。

## 已复用的实现

上游 [v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 遵循 Apache-2.0。以该树的 Git 文件摘要核验来源，保留仓内上游许可与归属声明。参见 [#21743](https://github.com/makecindy/cindy/commit/be47b3ec68b705c486e482bbff56caab499c9470) 和 [#21873](https://github.com/makecindy/cindy/commit/6127b1698f1255858ee2195a86b03bb2b4aa9ee1)。

| 环节 | 文件与适配 |
| --- | --- |
| 偏好与协议 | `apps/desktop/src/shared/peerInbox.ts`、`main/account-preferences/` 复用偏好、版本冲突重读和请求实现。按登录账号访问 `/v1/preferences` 和 `/v1/inbox/`，不附带 BOT 身份头。 |
| 网络 | 从 `accountPreferences.desktop.ts` 拆出 `accountPreferencesTransport.ts`，复用当前区域的 `chatApiBaseUrl`、登录令牌及刷新能力。正式适配只接收 HTTPS，回环测试单独注入动态本地地址。保留上游 Host 对错误码的区分，补充本服务的联系人错误码。401 仅对可刷新的认证失败重试一次，重试时仍须为同一账号、同一代次与同一端点。 |
| 身份边界 | 当前桌面沿用 `main/maker-host/outbound-fetch.ts`。引入上游发送前回调，直连与代理均在异步准备之后重新核对身份，带回调的请求不自动跟随重定向。没有回调的现有调用保持原行为。桌面 holder 仅在云会话与数据库所有者一致时生效，切换账号时释放旧实例。 |
| 任务与数据 | `main/peer-inbox/` 复用收件箱、领取、续租、回执、本地原子文件和 Host 交接核心。来源标记用 `olume-peer:<actorId>[:reply]`，只说明来源，不授予权限。返回关联任务的选中状态在 `renderer/features/peer-inbox/` 独立验证。 |
| 测试边界 | [回环脚本](loopback.ts) 使用云仓真实 HTTP 处理器、账户授权测试桥、桌面出网库和本地文件。账号、登录令牌、任务队列及模型结果均为合成输入。桌面主进程组装另有单元测试。无真实 IM、模型、Electron、生产凭据或真实用户数据。 |

## 已验证

- 交换名片并确认后可发信。收件人手动领取，回复回到发起任务，再次回复不造成循环。第三人读线程被拒，解除联系后拒收新信。
- 双方错开在线时，发起人先退出，接收人重开仍可领取。另一台未指定的设备不能领取。模拟服务端已保存回复而客户端丢失回执，重开后从临时目录复用原操作编号重试，线程中只有一条回复。
- 同账号不同设备共享偏好，不同账号互相隔离。旧 revision 写入返回冲突。云端未开放时返回 404。
- 代理解析期间切换账号、同账号重新登录、刷新期间端点改变、迟到成功响应、数据库所有者不匹配均已覆盖。收件箱与偏好设置、代理、来源和联验共 129 + 34 + 4 项通过。桌面专项 ESLint 通过。

## 复验步骤

使用 Node 22 和 pnpm 10，在桌面分支根目录执行。两仓都要已按锁文件安装依赖，云仓只作为只读测试源。变量必须指向上述云提交或确认兼容的工作树。命令不会读取服务部署配置。

```sh
XDT_ISOLATED=1 pnpm --filter desktop exec vitest run --minWorkers=1 --maxWorkers=2 \
  src/main/peer-inbox/ src/main/account-preferences/ src/renderer/features/peer-inbox/ \
  src/main/maker-host/__tests__/outboundFetch.test.ts
pnpm --filter @cindy/maker-shared exec vitest run --minWorkers=1 --maxWorkers=1 src/__tests__/messageSource.test.ts
OLUME_CLOUD_SOURCE="$HOME/Documents/OLume-cloud" pnpm exec vitest run \
  --config docs/olume/peer-inbox-v192/vitest.config.mjs
```

桌面专项与联验脚本分开做类型检查，均已通过。两仓的 `@cindy/auth-client` 同名同版但本地类型有差异。把两仓源码混进同一个 TypeScript 项目时，编译器会在桌面登录模块报出 `nativeAccountPassword`、`nativeGatewayPassword` 等缺失。保留各自的包解析范围，不能改登录合同或关掉类型校验来压住错误。

## 仍需成组接通

1. 业务入口还未开放。云仓 `services/bot-worker.ts` 仅当 `port === 0 && peerInbox === true` 才能开启。正式 Worker、账户授权桥、备份恢复和发布回退需由云端维护者验收。个人联系人已联验，组织同事检索会返回 `ORGANIZATION_REQUIRED`。国际配置中的 `chatApiBaseUrl` 为空，不能把这个区域计入通过范围。
2. 桌面基线没有 `apps/host`。先合并上游队列的 `peerInbox` 标记、`peerInboxTurn.ts`、访客强制确认、模型结束与中断回执、重启补偿。将真实的 `bindPeerInboxTurnOutcome` 传给 `createDesktopPeerInboxHolder`。现有测试在入队处使用合成任务队列，不能作为访客权限验收证据。上游第十项 Host 错误码场景已在桌面传输层验证，尚未运行上游独立 Host 进程。
3. 只挂可信本机的 `maker:peer-inbox:snapshot`、`thread` 和 `act`，补齐 preload、变化订阅、账户切换清理。联验中的重新读取由测试主动触发，仍需桌面真实 WebSocket 事件和离线补扫。当前未注册路由、按钮或通用远控权限。
4. 一并接入上游收件箱视图、联系人、设置、未读提醒与新建任务入口。补齐 `search-input`、`newTaskEntry`、`clearComposerVoiceDictation` 等差异后，用两台隔离桌面验证领取、访客审批、撤权、重启、回复与返回定位。尚无整包或实机结论。
