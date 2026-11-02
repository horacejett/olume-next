# 2026-11-02 邀请账户停用边界与自有app标识

## 范围与准确合同

维护者总控审查指出：V5 account-disable撤销账户会话，但不会同步设置伙伴Actor.disabled。旧邀请只检查Actor.disabled与成员accessRevision，因此另一有效账户可能继续接受旧持久邀请。本批在 `codex/cloud-invitation-account-guard` 独立修复，基于邀请候选 `9c67041fd8d2eaa72dd60e6ab96c0f13f9e46a93`，不依赖反应/引用候选。引用工作已暂存，修复交付后继续。

模块 `CompanionCloudOptions` 的唯一新输入为同步只读hook，根宿主负责接线，C不修改根contract或账户库：

```ts
readAccountAuthorization?: (
  identity: { ownerId: string; region: "cn" | "global" },
) => { active: boolean; generation: number } | null;
```

根约定：读取V5当前账户正本，账户不存在或region不匹配返回null；generation为statusChangedAt，`changeAccountStatus` 保证 `max(now, previous + 1)`，停用/恢复均推进，不能复用旧代次。模块要求generation为非负安全整数。不需要显示名、token、sessions、凭据或额外字段。

hook在调用者最终鉴权之后、同步邀请事务之前读取；此处不插入异步等待。模块从持久邀请发行人成员归属取得ownerId/region，禁止接受者通过请求自报待查身份。创建时取已验证调用账户归属。记录保存 `issuerAuthorization: {ownerId,region,generation}`，载入时核对归属和generation格式。

## 行为矩阵

| 行为/风险 | 实现 | 证据与状态 |
| --- | --- | --- |
| 发行人账户停用，本地Actor仍启用 | `index.ts`读取根hook，`invitationAccount.ts`验证；`model.ts`创建/preview/accept进入前检查 | 新BDD先红后绿：会话均撤销、本地Actor.disabled仍false，另一账户preview/accept拒绝；adapted-port |
| create/accept幂等回执不能绕过当前账户状态 | 创建回执之后验证发行代次；接受回执之前验证发行代次 | 旧create与accept重放均拒绝；原正常幂等/同账户/跨账户链回归保持通过；adapted-port |
| 停用后恢复，期间没有请求 | 当前generation必须与持久发行代次一致 | 无中间访问仍拒旧token和create回执，新operation明确创建新邀请才可接受；intentional-divergence（自有V5授权边界） |
| 外部真人管理员发行 | `memberIdentity(...).owner.human.externalId`定位发行账户，不用房间群主或接受者 | 账户two代次7发行，two停用代次8，one预览也拒绝；持久记录为two/cn/7；adapted-port |
| 无hook、null、抛错 | 无hook返回503 INVITATION_ACCOUNT_CHECK_UNAVAILABLE；null/inactive返回409 INVITATION_UNAVAILABLE；读取异常保持503 SERVICE_UNAVAILABLE | 不回退到Actor.disabled，不伪报已检查；BDD覆盖；intentional-divergence |
| 旧JSON邀请缺代次 | 可加载完整旧状态，使用旧链接/创建回执返回409 INVITATION_REISSUE_REQUIRED | 不自动填当前代次，不修改旧邀请授权；创建新operation重新签发；BDD覆盖；intentional-divergence |
| 已加入群成员历史读取 | GET快照/消息不调用邀请账户hook | 发行账户停用或宿主未接hook时，已有成员仍能读历史；BDD覆盖；保留既有行为 |
| 自有分享app提示 | invitationPageScript接受olume/olumecn/olumedev，同时接受cindy/cindycn/cindydev | 原旧正则红灯；VM与真实DOM fragment/click测试通过；adapted-port |

## 源码与身份基线

原邀请合同仍为 makecindy/cindy v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。2026-11-02T13:48:05Z GitHub核验release/tag/LICENSE，8989 stars、pushed_at=13:33:13Z，identity confirmed（只作身份核验，不评分）。上游 `packages/device-link/src/chatInvitation.ts`、desktop `chatServer.createInvite/previewInvite/acceptInvite`、mobile完整chatServerClient与本服务映射沿用邀请专项。私有后端不可读，账户代次为自有V5边界，不能声称原后端直接移植。

另经GitHub提交API读取D候选 `9603628eee71126bc59f47602f600845a0578f04`：`packages/device-link/src/chatInvitation.ts` fragment允许六种app提示，并由产品入口显式传自有scheme。网页采用同一六项集合，保留裸token，不改协议命名空间、token格式、地区路由、自动唤起或接受流程。未知app、额外query、二次fragment均拒绝。

## 验证

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm exec tsc -p tsconfig.json
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm exec vitest run services/companion-cloud --maxWorkers=2
```

类型检查通过；C专项18文件/106项通过，原99项均保留，新增6项账户负向/边界BDD与1项真实DOM测试。原完整桌面/手机消费者互操作仍参与回归。无依赖安装、锁文件或根版本变更。

红灯：`.codex-audit/invitation-account-red.log` 4项原缺口失败、`.codex-audit/invitation-app-red.log` 新app复制入口失败。最终 `.codex-audit/invitation-account-full.log`。JSDOM 29.1.1来自既有Vitest依赖：加载实际HTTP HTML，真实location.hash/history/DOM/button.click执行，六种app全部在点击后只复制token，未知app不可复制；系统剪贴板I/O为合成适配器。未把早期VM假DOM断言冒充真实DOM。

本机无可用CUA浏览器（iab不可用且浏览器列表为空）；因此没有交互式浏览器或真实系统剪贴板实测。未运行Electron/手机原生/模型/IM，未读写生产或真实账户。服务测试在macOS Node22执行；Windows/Linux未实跑。

## 根接入、回退与剩余项

- 根须注入上面的同步hook并确保statusChangedAt持久严格单调；C合成账户源不是V5真实部署证据。根接线/生产部署验收仍待总控，不得仅合入代码就宣布V5邀请已修复。
- 接入后所有缺少issuerAuthorization的旧邀请须明确重新签发。保留旧记录可撤销与审计，不自动迁移权限；撤销接口本身不要求该hook，以便主动收紧旧链接。
- 账户与伙伴目录恢复须使用总控的一致备份；不得回滚账户授权代次却保留较新邀请，或以旧服务绕过代次检查作“兼容回退”。安全回退为关闭邀请创建/preview/accept入口，已有成员历史读取保留。
- Thread、引用、附件水位继续独立推进；groupDiscussionParity仍未开放。根宿主/contract/版本/README/AGENTS均未修改。

## CHANGELOG

- 增加发行账户同步只读授权视图与持久代次校验，覆盖创建、预览、接受及重放。
- 接受自有OLume app分享提示并保留旧提示兼容，保持手动复制、无自动唤起。
- 新增真实HTTP账户负向BDD和真实DOM fragment复制测试；code-simplifier复核另行提交：将同步账户读取/证明校验抽出，使用Context类型替代undefined类型断言，不改变检查顺序或错误码。类型检查及18文件/106项再次通过，日志 `.codex-audit/invitation-account-simplified.log`。
