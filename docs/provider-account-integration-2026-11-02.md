# 真实账户 / 名片 / JWKS 的最小接线候选

本批只交付专项patch、manifest和可复现验证器。**未把patch应用到根/A工作树，未修改任何生产配置，也未切换账户登录签名。** 根只读基线为0.1.12 `d7e39c4147965efdbe354c67c35b6eb02e3d3e49`；叠加已交付B设备候选 `1266a0e0f059f6276214738d8ce07f6be9fa8753`。两者的真实源码在临时副本中集成，不用假CloudAuthenticate替代账户库。根后续提交不会悄悄改变这份验证的基线。

2026-11-02再次查官方GitHub latest release，仍为 makecindy/cindy `v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。协议/消费者保留既有原实现；本批没有改协议包。上游私有auth-server不公开，身份名片发行器只能标为消费者合同适配，不能称后端直接移植。

## 源码核对与最小视图

| 当前事实 / 上游要求 | 精确源码依据 | 候选接线 |
| --- | --- | --- |
| 现有access是HS256，`iss=config.publicUrl`、`aud=olume-desktop`、`sub=accountId`、sid/region，access一小时 | 根 `apps/account-service/src/sessions.ts:tokens/authenticate`、`cloud-authenticate.ts` | **原样保留**，不把HS256密钥导出为JWKS，不把名片当access |
| 内部ownerId与会员ID不同 | 根 `sessions.ts:register` 分别生成accountId与`membership.id`；`GET /api/me`返回membership | 新同步 `readIdentityCardProfile(principal)`只返回`subject=membership.id/displayName/avatarUrl/region`，经`requireActor`回查完整当前会话；不返回邮箱、护照、组织、绑定或凭据 |
| 账户启用状态与安全代次已由根统一 | 根 `CloudReadAccountAuthorization`、`sessions.readAccountAuthorization`、单调`account-status.ts`、restore防回退 | 直接复用；设备已有字符串代次仅`String(generation)`适配，不建立第二套账户状态 |
| 现有session复核是async包装同步store.read | 根 `sessions.ts:isSessionActive/active`，`active`已含issuer/region/status/长期session到期 | 抽出同一`isSessionActiveSync`，既有async入口调用它；不把access JWT过期当持久owner撤销，也不复制另一份会话规则 |
| 名片请求和五分钟RS256 JWT、kid/JWKS | 固定上游 `apps/desktop/src/main/device-link/providerShareApi.ts:fetchIdentityCard` 与 `docs/provider-sharing-contract.md §4` | 可选`POST /api/me/identity-card`严格原请求/响应；已有jose签发，无新依赖/新协议 |
| 本仓当前没有可沿用的RS256名片key或JWKS | 根/A源码搜索：只有HS256 access签发，没有名片路由/JWKS配置/持久RSA材料 | 候选只接受根显式注入`IdentityCardKey`；**不生成、不存储、不读取默认RSA密钥，不改已有signingKey配置**。没有材料时名片/分享关闭 |

## 可审patch与应用前提

文件：`docs/patches/provider-account-integration-2026-11-02.patch`；同名JSON manifest记录根/B commit、每个基线及目标文件SHA-256、patch SHA-256。它包含6个目标文件：

- `apps/account-service/src/sessions.ts`：两个最小同步只读入口；既有async session入口保持兼容。
- `apps/account-service/src/identity-cards.ts`（新增）：可选名片发行器，只接受已导入的RSA CryptoKey和对应公开JWK；启动本地核对公私钥一致，固定RS256/kid、五分钟TTL，JWKS按字段白名单构造并复制返回。
- `apps/account-service/src/service.ts`：可选公开`/.well-known/jwks.json`与登录后的`/api/me/identity-card`；复用既有限流/body边界，按账号每10分钟60次，正文2KiB；签名前后都回查同一session，异步签名期间注销/停用拒绝迟到成功。
- `services/runtime.ts`：同一账户store与issuer接设备服务的公钥、会员subject、同步状态代次和同步会话；与伙伴模块复用同一个`readAuthorization`。只有传入`identityCards`时启用provider sharing/direct能力。
- `apps/account-service/src/__tests__/identity-cards.test.ts`（新增，5项）和`services/device-link/provider-account-integration.test.ts`（新增，10项）：单元边界及真实同端口集成BDD。

这是可选名片功能的接线候选，**不是把HS256 access迁移到RS256**。RSA材料的生产来源/导入、权限、加密持久化、轮换重叠期和冷备恢复不在此patch中；`services/server.ts`与环境变量均未新增自动启用入口。根/A需先确定正式材料管理，再显式配置启用。测试使用新生成的临时RSA材料，但真实PKCE、HS256 access、账户加密存储、会员映射、状态代次及业务服务都使用生产实现。

应用需先集成B候选的前置提交（`3855a3ca6`、`2b36f096e`、`1266a0e0f`的设备服务内容），再审入本patch。不要对缺少`providerSharing`的老根直接应用。补丁不会包含根版本号、锁文件、README/AGENTS/CHANGELOG或生产密钥；这些由根串行整合。若根同一文件已演进，应按manifest和源码映射审阅重放，不强行覆盖。

```sh
# 当前B分支中的验证器：只读传入的云源码仓与已安装依赖，临时副本完成check/apply/typecheck/BDD后删除。
node services/device-link/verify-account-integration-patch.mjs /absolute/path/to/OLume-cloud

# 总控准备应用时，先在已集成B候选的目标树检查：
git apply --check /absolute/path/to/provider-account-integration-2026-11-02.patch
```

验证器按锁定commit做`git archive`，忽略工作树未提交内容和环境文件；之后叠加B固定源码、检查manifest、`git apply --check`和目标摘要。只链接已有node_modules，不安装依赖。当前验证器使用系统git/tar，已在macOS执行；Windows未实测。

## BDD与验证结果

先建立真实PKCE→名片BDD：未接线端点返回404（红）；同一测试在patch副本中返回200（绿），access头仍HS256。未用自写JWT鉴权或手工membership假映射替代根实现。

| 验证行为 | 结果 / 状态 |
| --- | --- |
| PKCE真实HTTP登录、名片端点、公开JWKS验签，sub等于会员ID且不等于ownerId，只有11个允许claims、TTL300秒 | 通过，`adapted-port` |
| 原`createProviderShareApi`生成链接→申请→批准、真实WS登记G/O/M、O签发/M核权、G↔M路由、O退出后短许可无效而持久成员仍在 | 通过；原消费者`direct-port`，宿主接线`adapted-port` |
| 真实离线账户CLI停用→旧access拒绝→受邀者看不到旧分享→恢复/重启→旧邀请仍无效→新登录重新申请批准 | 通过，复用根V5状态/严格单调代次；测试仅操作临时合成库 |
| 异账号subject、将名片作access、HS256伪名片、非法aud/purpose/nonce/额外subject | 全部拒绝 |
| 签名期间logout/disable；同步session的owner/region/device/sid和期限；错配密钥/私密JWK、公开返回副本、body/账号限流 | 通过 |
| 默认没有名片材料时，登录仍可用，JWKS/分享不开放 | 通过，`intentional-divergence`：未准备材料不自动生成或伪装上线 |
| 正式RSA材料供应、轮换/完整冷备恢复、Ubuntu发布、原生客户端/真实模型 | `blocked`/`not-started`：由根/A管理与独立验收，未在本批执行 |

命令与结果（macOS arm64，Node22.22.3/pnpm10.33.2）：

```sh
# 独立集成源码副本
pnpm exec tsc --noEmit -p tsconfig.json
# 通过
pnpm exec vitest run apps/account-service/src services/device-link services/runtime.test.ts --maxWorkers=2
# 28文件421/421，通过（包含新增15项）

# 最终patch由干净锁定基线重新生成临时树并实际应用
node services/device-link/verify-account-integration-patch.mjs /absolute/path/to/OLume-cloud
# apply检查、源/目标SHA-256与typecheck通过；5文件47/47，通过
```

验证器结果在本地 `.codex-audit/provider-account/patch-verification.json`，包含两个基线与patch摘要；真实Chromium的上一批证据继续保留在 `.codex-audit/provider-direct/browser-result.json`，本批没有重新运行或冒称新的原生/跨机器验证。code-simplifier复核仅覆盖新接线：共用现有session判断、四字段公开视图、显式可选key、无额外账户缓存/存储层；不改原协议或替换成熟认证逻辑。

未验证项：本批新增名片只用同一当前key，尚无多key平滑轮换加载；更换key会令剩余最多5分钟的旧名片失效，需根/A定义重叠窗口。开发环境若会员头像是HTTP loopback，现有设备名片验证仍按HTTPS头像规则拒绝；本次合成头像为null，生产HTTPS应另验。已建立且离线RTC的撤销上界仍由原客户端30分钟许可约束，不能从本批HTTP测试推导“即时断流”。
