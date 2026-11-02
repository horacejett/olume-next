# 投稿身份发现与兼容合同（2026-11-03）

## 来源与实际缺口

02:02:16 CST 官方 GitHub API 核验 `makecindy/cindy v0.1.121 @727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；未发布 main `e1bed8973a72a7555405fccc297ecf832851a05e` 不合入。上游 `apps/desktop/src/main/plugin-contributions/api.ts` 先从当前可信 authEndpoint 请求 `/.well-known/openid-configuration`，再核对 JWT 的 issuer、sub、ctx 与当前 membership，才允许个人投稿。源码及测试由 D 完整引入，C 使用固定原消费者验证服务。

根服务原来缺少 discovery，而且历史 access JWT 的 sub 是内部 accountId，公开 user.id 是独立 membershipId。直接照抄消费者或只加发现接口都会让合法投稿失败；不能为了新接口改写 sub 并影响已有会话、存储分桶和其他服务。

## 行为映射

| 上游行为 | OLUME 实现/证据 | 状态 |
| --- | --- | --- |
| 从当前 authEndpoint 发现可信 issuer | `apps/account-service/src/service.ts` GET/HEAD discovery；`services/runtime.test.ts` 真实 HTTP 验证固定配置 origin、不信任 Host/forwarded 头 | adapted-port |
| membership 身份与 token 一致才投稿 | `sessions.ts` 保留原 sub、HS256、issuer/audience/session/region/过期检查，新发/刷新 token 增加 `olume_membership_v:1`、`membership_id`、`ctx` | intentional-divergence：兼容 OLUME 已有内部主键 |
| 身份变化不复用旧 token | `authenticate` 对带 marker 的 token 校验当前 membershipId/kind；旧无 marker token 保持原检查；`cloud-authenticate.test.ts` 与头像权限 fixture 覆盖新旧兼容和 stale 身份拒绝 | adapted-port |
| 原消费者实际产品入口 | D 正在移植完整个人投稿链；只有可信 discovery 宣布 v1 时才使用附加合同，否则保持上游 sub/ctx 合同；旧无 marker token 至多刷新一次 | not-started：本批尚未整合客户端投稿 UI |
| 实际编译服务/恢复 | `deployment-smoke.mjs` 每次启动验证 GET/HEAD，每次合成登录检查新 claims 与独立 membership；未配组织 authority 时认证请求503、未认证401 | 验收入口已加入，干净发布结果另记 |

discovery 仅返回 `{issuer, olume_membership_v:1}`，不是完整 OIDC 授权服务器声明。名片 RS256 JWKS 不属于 HS256 登录密钥，不能发布虚假的 jwks_uri。响应 no-store/nosniff、HEAD 无正文、无 Cookie，不扩展 CloudPrincipal，也不信任客户端自报 owner。

## 验收与边界

`pnpm typecheck` 全部通过。完整服务首轮 **89 文件，999/1000 通过**；唯一旧头像测试在切换账户类型后仍拿旧 token 测权限，现明确先断言旧 token401、重新登录后组织写头像403，没有放宽服务校验。修正后指定头像、鉴权、Connection、实际 HTTP、runtime 的 **5 文件91项全部通过**，账户最终 typecheck 通过。测试有重叠，不相加，不声称单次1000全绿。日志在 `.codex-audit/*-0.1.24.log`。

code-simplifier 复核保留现有 tokens/authenticate 小函数，只附加必要字段和检查；无新依赖、存储迁移或额外认证服务。旧 token 不强制退出，新客户端需要发现 marker 后一次刷新；旧程序忽略附加 JWT 字段的兼容性来自源码审阅，未运行旧 binary。最终816bd6b49同SHA99文件包在macOS/Ubuntu完整发布与冷恢复通过，02:19已部署24；公网GET/HEAD/新claims/组织关闭及旧合同全部通过，详见部署台账。没有真实密码修改、组织账户创建、模型调用或手机/桌面原生验收。
