# 名片签名密钥生命周期候选（未部署）

交付5个B侧新模块/测试、增量patch、SHA-256 manifest和重放验证器。**没有修改根/A工作树、账户登录签名、cloud.env或生产数据。** 上线状态不因本候选改变；根版本与公共文档由总控串行维护。

## 固定基线与应用顺序

2026-11-02核验正式上游仍为 `makecindy/cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。依据：`docs/provider-sharing-contract.md §4`、`apps/desktop/src/main/device-link/providerShareApi.ts:fetchIdentityCard`，以及已移植的 `packages/device-link/src/providerShareApi.ts`。RS256、公开RSA JWKS/kid、会员subject、三个purpose、nonce和300秒TTL保持原合同。私有auth-server及其密钥管理源码不公开；本候选不是私有后端直接移植。

根产品基线固定 **`fd6e5e210182bb9b6dbcf858797b7e95c9ec8eb0`**，设备基线 **`1266a0e0f059f6276214738d8ce07f6be9fa8753`**。此根已含 `account-status.ts` 对所有现有V5账户的遗漏/低代次拒绝。根后续文档或源码变化不改变验证基线。

顺序必须是：

1. 设备前置 `3855a3ca6` → `2b36f096e` → `1266a0e0f`。
2. `12bb263af` 中的 `provider-account-integration-2026-11-02.patch`（账户名片和真实鉴权接线）。
3. 本提交的 `services/device-link/identity-keys/` 新源码。
4. **增量** `docs/patches/identity-key-lifecycle-2026-11-02.patch`，必须在第2层已经应用后执行。

第4层包括13个目标文件；manifest记录每个文件在第2层之后的before hash、最终after hash、5个新模块hash、两层patch摘要。未包含版本号、锁文件、README、AGENTS、CHANGELOG或环境变量。不要把它当替代第2层的完整patch，也不要强行覆盖已演进的根文件。

## 行为 / 源码 / 测试映射

| 行为及依据 | 候选实现 | 测试与实施状态 |
| --- | --- | --- |
| 上游RS256名片、kid/JWKS、会员ID和300秒 | `identity-cards.ts`抽出同一声明构建器；`keyring.ts:sign/readKeys` | 真实PKCE/HS256→会员名片→公开JWKS验签，`adapted-port` |
| 私有签名key来源未公开 | `identity-keys/persistence.ts`、`keyring.ts`：RSA3072专有材料，kid随机UUID，仅显式初始化 | 加密落盘、重启kid/JWKS稳定、错误key/issuer/region/密文/marker拒绝，`intentional-divergence` |
| 单实例本地文件存储约束 | 根`store.ts`增量只暴露`assertLocked()`；离线CLI用原`lockDirectory` | 服务锁拒绝CLI、锁释放后ring拒绝签名；不引入第二套锁/数据库，`intentional-divergence` |
| 原HTTP/WS不得虚报能力 | `runtime.ts`在账户锁内加载；`ProviderSharing.ready/assertReady`、`index.ts`能力与路由/授权检查 | WebCrypto真实签名异常注入→名片/JWKS/分享503，新WS无分享capability，HS256仍有效，`adapted-port` |
| 重启/更新不应重新生成key | `operations.ts`、`cli.ts`：init/rotate/check，配置只读，账户state只读 | init重跑稳定；显式rotate变kid；账户与env逐字节不变，`intentional-divergence` |
| 轮换期间既有名片有效 | 当前私钥+旧公钥最多8个，旧公钥保留轮换后300秒并持久清理 | 当前/旧名片跨重启验签；到期JWKS移除旧key，当前密文不含旧私钥，`intentional-divergence` |
| 发布物真实入口可达 | `apps/account-service/scripts/build-release.mjs`增加`identity-keys.mjs` | 独立Node发布CLI实际初始化/检查，未借tsx冒充发布物，`adapted-port` |
| 全冷备与恢复 | `scripts/full-backup.mjs`在隔离副本用发布CLI验证两份keyring文件，复用原递归加密归档和新目录恢复 | 真create/verify/restore、保留kid/JWKS、旧会话拒绝、损坏/遗漏不生成COMPLETE，`adapted-port` |
| 账户单文件恢复及所有V5账户遗漏保护 | 保留根`operations.ts`与`account-status.ts`，不新增keyring原地恢复入口 | 账户restore不改当前keyring；固定根原状态BDD重放，`adapted-port` |
| Ubuntu部署、真实客户端、跨机器/实际密钥事故恢复 | 本轮未执行 | `not-started`，不可写成上线完成 |

## 持久化与轮换边界

- 数据目录新增 `identity-card-keys.enc` 和 `identity-card-keys.required`。前者AES-256-GCM，HKDF-SHA256从既有storageKey派生，域包含固定用途、issuer和region；**不使用HS256 signingKey**。marker只含ring UUID。文件0600、目录0700，拒绝软链接/多硬链接；读取核对文件身份，原子替换前fsync文件、POSIX替换后fsync目录。
- 首次显式init生成RSA3072 PKCS8及公开JWK；普通启动发现两文件都缺省则保持分享关闭，不生成材料。marker存在而密文缺失、解密/签名自检失败均拒绝启动；密文成功提交但marker缺失时，只能从同一已认证密文补marker，不产生替代kid。
- 在线签名或持久化故障使当前keyring停止，后续名片、JWKS和分享操作拒绝。已经发送的hello-ack无法收回，后续服务端路由/委派入口仍实时复核ready；已离线的WebRTC通道不由此保证即时断流。
- 显式离线rotate生成新私钥并自检、提交后换当前kid，旧条目只存公钥。保留窗口覆盖轮换前名片的剩余最多五分钟；最多8个未过期旧key，过密轮换拒绝。旧公钥过期清理持久化；检测到时钟倒退停止当前ring。公开端点沿用no-store响应。
- 更新发布物只加载同一数据目录，通常无需再改cloud.env。issuer/region/storageKey改变会使旧密文无法加载，不能把这种配置变化当普通轮换。该版本没有storageKey重加密工具，也没有事故用的“立即撤销全部旧公钥”命令；常规rotate仍保留五分钟重叠。
- 旧私钥从当前状态移除不等于安全擦除历史备份/卷快照。没有外部单调信任源时，**整个目录及marker一起回滚**无法仅靠本地密文发现。未提供原地keyring恢复命令，不用一个未接入的恢复校验函数假装解决此问题。

## 运维入口（候选，未在服务器执行）

```sh
# 服务已停止、持有现有配置文件；输出只有状态/kid/revision/旧公钥数量。
node /absolute/release/identity-keys.mjs init /absolute/config/cloud.env
node /absolute/release/identity-keys.mjs check /absolute/config/cloud.env
node /absolute/release/identity-keys.mjs rotate /absolute/config/cloud.env
```

CLI只读显式绝对配置文件，复用V5账户解密检查和根实例锁。遗留锁不自动删除，失败输出固定中文信息，不回显解析异常、密钥、配置内容或路径。root/A增加的原语仅为`assertLocked`、发行器signer接口、发布入口和冷备验证调用，均在patch中供串行审入。

## 冷备恢复的限制

账户单文件restore只替换state.enc，保留当下keyring；不得用旧账户备份遗漏现有账户或回退代次。全冷备create/restore先验证账户，再验证复制到隔离临时目录的密钥，不在源锁内启动第二个源目录写者。缺marker或损坏ciphertext不生成完成标记。verify仅提供归档完整性验证，未被写成当前密钥安全/撤销状态认证。

完整恢复仍只允许**尚不存在的新目标目录**，包括已有空目录也拒绝。成功恢复能保留备份时的key/kid、账户身份并撤销快照里的会话，不能凭旧快照推断备份之后的停用、移除、轮换或密钥泄漏事件。灾备切流必须核对这些决策；本批没有自动切流或许可回退现有实例。恢复到新目录不是原地安全代次保护的例外。

## 验证与未验证项

macOS arm64 / Node22.22.3 / pnpm10.33.2。没有安装依赖或启动Electron/手机、真实模型/ASR/IM。验证器只读固定Git对象和已有node_modules，在独立临时仓真正应用两层patch：

```sh
node services/device-link/verify-identity-key-lifecycle.mjs /absolute/path/to/OLume-cloud
# 根services与account-service TypeScript检查；keyring/CLI、原名片边界、真实PKCE/HTTP/WS、
# 分享/委派/direct、账户状态、runtime与独立发布冷备BDD。
```

最终干净重放：根services与account-service两项TypeScript检查通过，**10文件169/169测试通过**；包括独立发布构建、发布CLI及真实全冷备。结果见本地 `.codex-audit/key-lifecycle/patch-verification.json`。此前已分别通过keyring14项、离线CLI2项、真实账户集成12项、名片边界5项、分享/委派/direct与runtime99项、全冷备31项。初始PEM单行校验和旧测试stub缺ready已在本批修复，最终重放才作为交付结果。

code-simplifier复核：名片声明只有一份、复用账户实例锁/会话与恢复规则；公钥校验直接比较允许字段，去掉未接入的keyring恢复API；仅新增所需CLI，不引入依赖、数据库、配置变量或后台轮换任务。账户测试同时修正原patch的扩展JWK测试对象类型，保持白名单行为断言。

跨平台：路径使用node:path，运维调用绝对Node路径和参数数组，不依赖Shell替换；POSIX权限/目录fsync有明确平台分支；密钥与发布CLI使用现有jose/WebCrypto，不引入原生二进制/图标/进程终止路径。Linux/Windows未运行；既有完整冷备脚本明确拒绝Windows，Windows ACL/卷耐久性亦未验收。真实Linux部署、网络JWKS缓存行为、实际灾备决策对账、上游原生端到端仍为未验证项。
