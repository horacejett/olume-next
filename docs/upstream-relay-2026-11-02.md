# v0.1.121 自建中转直接复用记录

2026-11-02。实施前核验 GitHub API 与 releases/latest：makecindy/cindy 最新正式版本为 v0.1.121，commit `727afb1ad6902176e2ec55254154b900c489a998`；公开仓库身份 confirmed，许可证 Apache-2.0（仓库 LICENSE 与包声明一致），8974 stars、pushed_at `2026-11-02T10:07:29Z`、verified_at `2026-11-02T10:08:31Z`。星数仅为时点记录，不作质量评分。来源：https://github.com/makecindy/cindy/releases/tag/v0.1.121 。本地服务基线 `b16c5c44cfd2536aa239979b0025be2ce17764dd`，专项分支 `codex/cloud-upstream-relay`。

## 实施前结论

完整自建中转内核已公开，不继续另写替代。已直接引入 `packages/device-link-relay` 全部源码、原测试、构建与互通脚本，保留作者、内部包名、协议名及系统路径。根 LICENSE/NOTICE 已保留 XD Inc. 署名。源码快照包含 v121 的所有后续修正，绝非只取最早提交。实施前已在独立固定源码快照运行原测试：3 文件 44/44（relay 19、nginx 22、certificates 3）；源码未改。

上游自建中转与 OLUME 账户中继**不是可直接互换的同一身份服务**：前者单主人、CindyRelay 随机凭证、主人 Ed25519 签发设备证书；ownerUserId 仅为初始化者提供并在配对时防误操作的值，不验账户 JWT。后者以 CloudAuthenticate 校验账户/region/session/撤销，同 owner 的多设备可用。上游明确拒绝 Bearer。采用独立进程、端口、域名/反代站点和数据目录并存，保留现有 `services/device-link`；不能将两者绑定到同一个 `/api/device-link` 路由。账户注销也不会自动撤销独立中转设备，需要其主人移除设备。这是上游原行为，不将其降格为新的账户入口。

## 行为与源码映射

| 行为 | v121 原源码/测试 | OLUME 采用目标 | 状态 |
| --- | --- | --- | --- |
| 初始化、CLI、HTTP/HTTPS、优雅停机/retire | relay/src/{cli,server,store}.ts；relay.test.ts | packages/device-link-relay 同路径 | direct-port |
| WS hello、presence、来源覆写、尺寸/拥塞、4409/4410、签名透传 | relay/src/hub.ts；relay.test.ts | 同路径 | direct-port |
| 一次性加入码、审批、轮询取回凭证、拒绝/过期 | relay/src/{pairing,credentials}.ts；relay.test.ts | 同路径 | direct-port |
| JSON schema 2、凭证哈希、改名/重启 | relay/src/store.ts；relay.test.ts | 同路径 | direct-port |
| 预签名 PUT/GET/Range、配额、失败临时文件清理、TTL sweep | relay/src/media.ts；relay.test.ts | 同路径 | direct-port |
| ACME/CSR、完整证书代次、自动续期 | relay/src/{acme,csr,certificates,cli}.ts；certificates.test.ts | 同路径 | direct-port；真实 CA 待验证 |
| Nginx 探测/匹配/修改指纹、回滚、并发管理员编辑保护、续期与卸载 | relay/src/nginx.ts；nginx.test.ts；scripts/nginx-interop.ts | 同路径 | direct-port；Docker daemon 不可用 |
| 帧签名、接收者挑战、防重放、重连 | device-link/src/{selfHostedRelayAuth,nodeRelayCrypto,client}.ts 与原测试 | 共享包由总控升级至同 commit | direct-port：总控基线 `180fb76ce32b6cad2e53508f32770dd98153c7e6` 已提供新导出；保留现有 OLUME 邀请 scheme 适配 |
| Desktop 设置/IPC/本机运行/SSH 发布与账户代次守卫 | apps/desktop/src/main/device-link/{selfHostedRelayRuntime,selfHostedRelayDeploy}.ts | D 负责客户端复用，不复制 Electron 到云树 | 边界审查，产品入口由 D 验收 |
| 手机 relay-join、API 分流/签名、rehydrate | apps/mobile/src/device-link；原 scripts/device-link/interop.test.ts | 原测试夹具，客户端由 D 处理 | 不以 Node 互通声称手机实测 |

## 兼容和部署边界

- 协议头、错误码与 `CindyRelay` 名称不可仅为品牌替换。上游 RELAY_VERSION 为 0.3.0，package version 为 0.0.0，二者意义不同。
- 独立自建中转不提供 TURN、跨账号分享、notify/APNs；ICE 404、push-token 204 不保存 token、provider-shares 空数组是原行为。不能因此标记 OLUME 的对应云缺口已补齐。
- 媒体属于单中转共享信任域，无伙伴 room/owner 授权；不得直接代替 C 的多账户对象库。媒体明文，不是端到端加密。
- store 使用 200ms 合并写盘及 temp+rename，保存失败记录并保留 dirty；HTTP 成功不等于断电持久化。无实例锁、无数据库、无多副本路由。schema 1 拒绝，现有 OLUME 的 devices.json 不导入。
- 源码 SSH 部署器固定 Linux/systemd、x64/arm64，root/免密 sudo；下载运行时校验 SHA，上传 bundle 校验 SHA。/opt/cindy-relay、/var/lib/cindy-relay、/etc/cindy-relay/nginx 与 cindy-relay.service 为原接口，不能与实际已有 Cindy 实例共用。已有身份不符会拒绝；replaceExisting=true 会删除数据，本次不执行。
- Nginx 路径从运行实例 -T 获取、冲突 API 拒绝、pending 指纹回滚保护管理员编辑；仍不授权对旧生产站点自动改动。
- 本轮只执行 loopback、临时数据和模拟证书；生产 CA/阿里云/安全组/systemd/真实手机与 Electron 均尚未运行。

## 执行结果

执行环境 macOS / Node 22.22.3 / pnpm 10.33.2。全部原文件通过 `UPSTREAM.json` 的 SHA-256 核对，23/23 与固定上游逐字节一致，含 package.json、build.mjs、原测试与互通脚本。现有 LICENSE/NOTICE 保留，额外验证代码没有修改上游业务逻辑。原文件里既有 any/英文日志原样保留，不为风格而破坏直接移植证据。

| 命令 | 结果 |
| --- | --- |
| `node packages/device-link-relay/scripts/verify-upstream.mjs` | 23/23 原文件散列一致 |
| `pnpm --filter @cindy/device-link-relay typecheck` | 通过，含原 scripts 和新增 bundle-smoke |
| `pnpm exec tsc --noEmit -p packages/device-link-relay/olume/tsconfig.json` | 通过，双服务并存测试类型 |
| `pnpm --filter @cindy/device-link-relay test` | 4 文件 45/45；原 44 项均未改，新增独立端口/设备目录/凭证拒绝与单服务停机隔离 |
| `node packages/device-link-relay/scripts/verify-interop.mjs` | 1/1 原签名互通通过：真实配对、主/控帧签名、手机恢复核心、断线自动恢复与消息补齐 |
| `pnpm --filter @cindy/device-link-relay bundle` | 原 build.mjs 单文件构建通过；relay --version = 0.3.0 |
| `pnpm --filter @olume/account-service exec tsx ../../packages/device-link-relay/scripts/bundle-smoke.ts` | 当前独立 bundle 拷贝到无 node_modules 临时目录运行通过：CLI init/serve、HTTP、WS hello、名称持久化、重启离线、SIGTERM/SIGINT、凭证/私钥不入日志或状态 |
| `docker info --format '{{.ServerVersion}}'` | 失败：本机 Docker daemon socket 不存在，未启动其他人的虚拟机；真实 Nginx 容器尚未运行 |

`verify-interop.mjs` 是服务仓新增测试适配：产品 relay/device-link/protocol 取当前服务树，原测试、手机纯 TS 恢复核心和 maker-shared 最小消费者从固定 commit 提取到系统临时目录，结束清理。没有打包或启动手机。要求本地 Git object 中有该 commit；若在浅克隆中，可设置 `OLUME_UPSTREAM_GIT=/absolute/git/repo` 指向含固定对象的仓库。缺对象明确失败，不回退最新分支、不跳过测试。原包 `interop` 脚本保留，但其默认 monorepo 路径在服务树不存在，使用此适配入口。原 `interop:nginx` 需可用 Docker，未把模拟 Nginx 22 项写成真实运行。

安装边界：本专项没有更改根 package/lock，使用当前锁文件已安装版本本地链接验证（ws 8.21.1、esbuild 0.28.1、tsx 4.23.1、TypeScript 5.9.3、Vitest 3.2.7、根 @types/node 22.20.1）。没有安装新的依赖版本。总控整合时需给新 workspace 增加锁文件 importer，复用这些已核验版本，并完成干净 `pnpm install --frozen-lockfile`；这不是本专项已通过的检查。第一次从新包 pnpm exec tsx 因本地手动链接未生成 .bin 失败，随后使用现有账户 workspace 的相同锁定 tsx 执行成功；未更改产品或测试断言。

code-simplifier 复核限定新增验证脚本：复用原 build/原测试，不另造中转或配对模型；并存测试明确观察两个真实服务入口，独立 bundle smoke 不依赖运行时 node_modules。根版本/CHANGELOG、锁文件和统一宿主由总控维护。

## 独立产物与启动方式

原 `build.mjs` 生成 `packages/device-link-relay/dist/relay.mjs`；运行只需 Node，无 Electron 或 pnpm/node_modules。分发时必须同时携带根 LICENSE、NOTICE、ws 的 LICENSE、UPSTREAM.json 与产物散列，因为原 esbuild 配置使用 legalComments:none。不得只拷贝 JS 而丢失许可证。

初始化由主人设备生成 relayId、owner credential/hash、Ed25519 密钥及主人证书；服务器只接收哈希、公钥与证书，禁止代替客户端保存主人 seed/明文凭证。CLI 参数见原 `src/cli.ts` 顶部；不提供假身份部署配置。用实际主人初始化的独立绝对数据目录启动（示例为占位路径）：

```sh
node /opt/olume-self-hosted-relay/relay.mjs serve \
  --data /var/lib/olume-self-hosted-relay \
  --host 127.0.0.1 --port 47820 \
  --public-url https://relay.example.invalid --trust-proxy
```

该命令是有 TLS 反代的运行方式，域名/路径需部署时落实，不能把 `.invalid` 示例当可访问地址。独立域名把 `/api/device-link/` 完整反代到此 loopback 端口；账号宿主使用另一端口/站点。`--trust-proxy` 仅用于受控回环代理，须覆盖 X-Forwarded-For，固定 public-url；媒体含签名查询，代理关闭其访问/错误日志。直接 TLS 或 ACME 模式保留原 CLI，但生产 CA 待新机器验证。

上游 SSH 自动安装器另固定 `/opt/cindy-relay`、`/var/lib/cindy-relay` 及同名 systemd/Nginx 路径（上文已列）；手工配置路径可独立，但不能让手工实例和自动部署器争用同一端口/状态。本轮不生成私钥、不把合成 owner 配置留作生产初始化，也不操作系统目录。D 负责原客户端部署入口的可达性与品牌适配。

## 保留缺口与后续

- 新 workspace 的 frozen 安装由总控串行整合；独立产物及启动合同已可审，尚未接入统一账户端口（有意分离）。
- 真实 Docker Nginx、Linux systemd/SSH 安装与回滚、CA 签发/自动续期、阿里云安全组、Windows、手机/桌面 UI 未实测。Docker 与新服务器连接信息是所缺条件，不影响已完成本地验证。
- 上游媒体是 24 小时临时中转，不替代伙伴附件；TURN、推送、跨账号分享等原本不支持项仍保留，不把它们标成完成。
- 回退停掉独立新进程并恢复匹配 schema 2 的产物/完整数据快照；不得把其目录导入旧账户服务。账户数据、旧生产 DNS/服务、更新源和真实令牌未触碰。

## 同日续批：c.olume.cn:8443 部署适配

开始本轮时再次查询最新正式 release，仍为 v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`。原移植提交为 `da6b5f354fc2da2e5cbda516f984927c91041e92`，总控已整合为 `281f50484`；总控报告新 workspace importer 已补齐、离线 frozen 安装通过。B 不修改根锁文件，也不把总控安装结果冒充本工作树执行结果。

新机信息已由总控核验；本专项改为准备独立部署候选，未连接新机。配置在 [olume/deploy](../packages/device-link-relay/olume/deploy/README.md)：Nginx 使用同域名独立 8443 TLS 入口，后端 `127.0.0.1:47820`，独立 `/opt/olume-self-hosted-relay` 程序、`/var/lib/olume-self-hosted-relay` 状态和 systemd unit。原 443 账户 `/api/device-link` 不转发到此服务，不新建 DNS。真实主人初始化、公网端口和证书由总控后续落实。

| 上游行为 / 源码 | 本轮文件 | 采用状态与理由 |
| --- | --- | --- |
| `src/nginx.ts:location()` 的 WS、覆盖转发头、无缓冲媒体、关闭签名 URL 日志 | `olume/deploy/nginx-8443.conf` | adapted-port；独立 8443 listener/命名和固定上游；复用同域名证书，避免接管现有 443；关闭代理重试以避免重放一次性上传 |
| Desktop `selfHostedRelayDeploy.ts` 的 systemd 非 root Node、Restart=always、只读系统与可写数据目录 | `olume/deploy/olume-self-hosted-relay.service` | adapted-port；独立 OLUME 路径和运行用户，增加初始化检查、持久路径 flock --no-fork、45 秒停机等待；不启动原自动部署器 |
| `src/server.ts:externalBase()` / `src/media.ts` 与原 `relay.test.ts` 的 publicUrl/上传/Range 行为 | `scripts/bundle-smoke.ts` | adapted-port 验证；在原 bundle CLI 启动参数中传入候选 public-url/trust-proxy，签名路径转回临时回环请求；上游实现仍逐字节 direct-port |

本轮新增验证：`pnpm --filter @cindy/device-link-relay typecheck` 通过；`pnpm --filter @olume/account-service exec tsx ../../packages/device-link-relay/scripts/bundle-smoke.ts` 通过，包含 HTTPS/8443 URL 不受伪造 Host 影响、真实字节上传、206/Content-Range、原 HTTP/WS/重启/停机及凭证检查。网络请求全部指向临时回环服务，没有访问 c.olume.cn。`node packages/device-link-relay/scripts/verify-upstream.mjs` 再次 23/23 通过；前批 45/45 原测试及并存验证保留，不把本轮配置检查写成重跑全套测试。

code-simplifier 复核将媒体验证收为一个具名函数，URL 转回回环的边界集中检查；unit 使用 --no-fork 直接管理 Node，锁文件留在持久数据目录，避免运行目录清理造成锁文件路径被替换。原 23 文件、依赖和服务业务逻辑未改。源 package version 0.0.0 / RELAY_VERSION 0.3.0 保持原值，根版本/CHANGELOG 由总控串行整合。

本批只完成可审查候选与本地行为验证，部署仍未完成：`nginx -t`、`systemd-analyze verify`、Linux 文件锁/权限、8443 TLS/WSS、安全组、证书续期、真实主人及手机/桌面客户端待新机验证。回退停独立 unit、撤独立 8443 配置并校验 reload；不覆盖账户入口或数据。详细操作与共享 UID 边界已在候选说明列明。
