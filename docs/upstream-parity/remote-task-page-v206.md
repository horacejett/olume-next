# 同账号设备任务分页

桌面基线为 `2fca21b328`，移动端对照 `261d7a76b99432668ce42fbe1a591eae3980f177`。上游 v0.1.206 为 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`。按 Apache-2.0 复用 [#19632 的分页补丁与测试](https://github.com/makecindy/cindy/commit/0a49ac67ff188a91127b1fa8af620f0af637357b)。仅涉及桌面任务列表，未变更共享任务、访客权限、云协议或控制端平台规则。

## 对接约定

- H5 的 `POST /api/olume-pilot/invoke` 用已登录账号选择本人电脑。桌面入口为 `device-link/dispatch.ts` → `local-db:sessions:list` → `localDb/ipc/sessions.ts`。
- 首页传 `[200, "active", {"fresh":true,"taskPage":true,"includePinned":true}]`。普通行按更新时间和 ID 降序，最多 200 条。置顶行单独附在首页。续页只传 `fresh`、`taskPage` 和上页返回的 `before = nextCursor`（毫秒时间和 ID）。终页返回 `nextCursor: null`。支持 active、archived、all。
- 未请求分页的调用仍返回数组。普通本地续页、精确 ID 和用量历史沿用桌面可信入口。旧版桌面返回数组时，H5 无法从数组推导下一页。
- 直接移植上游 `remoteTaskPage.ts` 和四组回归，在既有 SQL 接口上分开读取普通与置顶行，沿用本机去重函数。保留 OLUME 的 IM 绑定状态与远程 ACP 过滤，排除未发送、隐藏、已删除和无权访问的任务。分页按可见行计算是否能继续。若回传前游标关联行已被隐藏，丢弃含该 ID 的响应。
- 复用已授权连接校验，拒绝未连接设备和两类共享访客。切号、撤权、同一账号数据库重开或连接换代后丢弃在途结果。

## 验证范围

- 桌面 `pnpm --filter desktop typecheck`，Vitest 覆盖 `sessionsRestoreIfArchived`、`dispatchSendSafety`、`dispatchWeakNetwork`、`remoteBotSessionBoundary`、`sessionListSingleFlight`、`sessionListPagination`、`sessionListProjection`、`sessionsListIncludePinned` 共 260 项。包含 1001 条普通任务分六页和两条置顶，验证时间相同的任务不重复、不跳行。
- 从移动提交归档提取 `package.json` 和 `scripts/pilot`，执行 `node --test scripts/pilot/task-pages.test.mjs`，3 项通过。
- 跨仓另做一次回环联验。用移动 `loopback-fixture.mjs` 的合成身份和 HTTP 路由，将 `state.invoke` 接到桌面 `runInvoke`，通过测试注册表执行真实 IPC 和内存 SQLite。四条普通任务时间均为 123，首页取得 d、c、pin，续页从 c 取得 b、a，终页无游标。验证旧调用返回五条数组、归档筛选，以及账号过期和在途撤权均返回 409。联验用临时测试脚本，未向桌面仓引入移动仓依赖。
- 未启动 Electron，未操作真实账号、真实 WebSocket、手机或生产服务。仍需对发布包和实际 H5 进行跨设备验收。本批不覆盖归档任务的关联计划详情、其他上游查询重构和插件任务展示。
