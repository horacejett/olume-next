# 账户中继 ICE/TURN 凭据下发

2026-11-02；基线 `e9f1b6d8eef77f081bc60c90abef2b2b07a42ecf`（服务 0.1.5），专项 `codex/cloud-turn-credentials`。本轮只做本地实现/合成验证，不连接或修改服务器；独立自建 relay 的原 404 TURN 行为不变。根宿主、配置接线和版本由总控整合。

## 实施前基线与来源

- makecindy/cindy 最新正式版再次核验为 v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。GitHub API 时点 2026-11-02T10:45:24Z：8978 stars、pushed_at 10:43:31Z、身份 confirmed。
- coturn/coturn 最新源码 release 为 4.18.0，固定 commit `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`（不能把 latest 返回的 docker/4.18.0-r0 与源码版本混淆）。API 时点 10:45:22Z：14534 stars、pushed_at 01:09:03Z、身份 confirmed、license=NOASSERTION；已逐字读固定 [LICENSE](https://github.com/coturn/coturn/blob/23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b/LICENSE)，为 Citrix 2011–2013 三条款 BSD 文本。不复制其 C 服务代码；按官方文档实现标准协议，不声称移植 Cindy 未公开的凭据后端。
- [Ubuntu noble 包页](https://packages.ubuntu.com/noble/net/coturn) 当前列 4.6.1-1build4。不能据此直接批准公网安装：上游 [GHSA-4v97-rxjj-4f99](https://github.com/coturn/coturn/security/advisories/GHSA-4v97-rxjj-4f99) 指出 <=4.15.0 的部分 IPv6 范围检查受影响，4.16.0 修复；Ubuntu [CVE-2026-104074](https://ubuntu.com/security/CVE-2026-104074) 对 noble 仍标 Needs evaluation。发行版补丁/实际 apt policy 尚未在新机核验。本批协议目标为固定 4.18.0，服务器产物及依赖另由总控选择和验证，不安装依赖。

## 行为链与映射

| 行为 | 固定上游文件/测试 | OLUME 目标/采用方式 | 当前状态 |
| --- | --- | --- | --- |
| 桌面 Host/viewer 与文件通道取得 ICE | Desktop `remote-desktop/iceConfig.ts` → `deviceLinkApi.ts` → `serverApiClient.ts`；remote-desktop/index.ts、remote-desktop-viewer/windows.ts、device-link/filePeer.ts | `services/device-link/index.ts` / service.test.ts；账户 GET `/api/device-link/ice-servers`，Bearer；默认空配置 | intentional-divergence：私有签发后端未公开，依据公开合同实现可选 coturn；真实桌面待验收 |
| 手机从原生认证 API 获取并送入 WebView；取消/迟到不回写、重试重新取 | Mobile `RemoteDesktopScreen.tsx:loadIceServers`、`peerFileTransport.tsx`、`api/client.ts`、`auth/AuthContext.tsx`，`apiClient.test.ts`、`remote-desktop/__tests__/{screen,viewerRtc}.test.*` | 消费者不改，合成 HTTP 响应交给原解析器；移动端源码只读 | not-started：真实手机验收；不将原解析器测试冒充手机实测 |
| 最多 4 节点/每节点 4 URL、严格 TURN URL、用户名/密码 <=256、有效期 >2 分钟且 <=24 小时；8秒超时/空配置/错误退公共 STUN | `packages/device-link/src/remoteDesktopIceConfig.ts` 与同名原测试 | 已有同 commit 的共享包直接复用，不另写 URL 校验 | direct-port；实施前原测试 14/14 |
| 临时 username=`unix_expiry:username`、password=Base64(HMAC-SHA1(secret, username)) | coturn `README.turnserver` TURN REST API、`src/apps/relay/userdb.c:get_user_key` | `services/device-link/turn.ts` / turn.test.ts；Node 内置 crypto 协议适配，无 npm 依赖；配置默认关闭、secret 只留服务端 | intentional-divergence：自主实现凭据签发，遵循公开 coturn 算法，未复制 C 服务 |
| 每次取得当前 owner/region/session，撤销后拒绝新凭据 | OLUME `services/cloud-contract.ts` / Device Link authenticate；Cindy 私有后端未公开 | `index.ts` / service.test.ts；保留 CloudAuthenticate；寿命不超过已验证身份 expiresAt；owner/region 用不可逆化名 | adapted-port：现有账户鉴权边界接入签发，无请求自报身份 |
| 已建立 TURN allocation 的时效/撤销 | coturn `userdb.c` 首次检查 timestamp；`ns_turn_server.c:check_stun_auth` 复用会话 hmackey | 不能声称账户撤销/凭据到期立即断开已建立 TURN 会话；单独作为保留边界 | intentional-divergence；没有账户→coturn 会话撤销桥 |

已读完整链：桌面账户刷新/区域端点重取和自建凭据分流；手机原生 auth API、ICE 预取、WebView 传递、退出/取消和重试；公共解析器、URL/过期/诊断脱敏测试；OLUME HTTP 鉴权、账户当前身份和设备撤销；coturn 临时鉴权、配额 username 提取、会话 key 缓存与 allocation 生命周期。ICE 凭据不落设备目录；服务重启后从外部只读配置重新签发。没有借此改变 OS 录屏权限、桌面/手机打包或 STUN-only 直连通道。

实施前运行 `pnpm exec vitest run --config vitest.device-link.config.ts packages/device-link/src/__tests__/remoteDesktopIceConfig.test.ts --maxWorkers=2`：14/14 通过。本机无 turnserver、libevent 和可用 Docker daemon，真实 coturn allocation/TLS/UDP 和跨 NAT 双端验证不具备条件；不能把 HMAC/消费者合同验证写成真实 TURN 互通。

## 实施决策

- 仅显式 `enabled:true` 配置启动签发；缺省/关闭仍返回 `{iceServers:[],expiresAt:null}`。配置错误启动即失败，错误只含固定代码。配置文件在仓库外，静态加载，修改后重启宿主，无监听器/数据库。
- 单实例多个 UDP/TCP/TLS URL 共用一个 coturn secret；复用原客户端解析器检查 URL。计划默认 600 秒、可配置 300–3600 秒；实际过期取 TTL 与当前鉴权 expiresAt 较早者，向下取整秒；剩余不足 180 秒不给客户端已接近失效的凭据，返回空列表。
- username 的稳定后缀按 owner/region 的 HMAC-SHA256 化名生成，coturn 的 user-quota 可跨同 owner 多设备计数；不放邮箱、原 owner/session/device ID 或 JWT。credential 使用官方 HMAC-SHA1/Base64，绝不下发 sharedSecret。JSON 响应 no-store；不缓存/持久化临时密码。
- 账户撤销/移除设备只阻止后续签发。已签发密码在到期前仍可能建立新 allocation；coturn 已认证会话缓存 key，不能承诺旧连接在凭据时间点强制断开。关闭签发也不等同关闭 coturn。紧急清退须由独立 coturn 运维流程处理，不能误写为已实现。

## 本地执行结果与交接

| 命令/检查 | 结果 |
| --- | --- |
| `pnpm exec tsc --noEmit -p tsconfig.json` | 通过，包含服务端全部类型；没有重复完整设备/账户测试 |
| `pnpm exec vitest run services/device-link/service.test.ts services/device-link/turn.test.ts --maxWorkers=2` | 2 文件 36/36；其中新 TURN 单元 19、设备 HTTP/WS 17（含新增真实 HTTP 2） |
| `pnpm exec vitest run --config vitest.device-link.config.ts packages/device-link/src/__tests__/remoteDesktopIceConfig.test.ts --maxWorkers=2` | 原 v121 消费者测试 14/14，实施前已运行 |
| `git diff 727afb1ad6902176e2ec55254154b900c489a998 -- packages/device-link/src/remoteDesktopIceConfig.ts packages/device-link/src/__tests__/remoteDesktopIceConfig.test.ts` | 无差异，原实现与测试未改 |
| 独立 Python `hmac/hashlib` 固定向量 | 合成 username/credential 与 Node 输出一致，记录在 turn.test.ts；不以相同被测函数计算期望值 |
| BDD red → green | 新测试最初因 turn.ts 尚不存在失败；实现后 19/19，HTTP 鉴权/撤销追加后 36/36 |

HTTP 验证涵盖 no-store、原客户端可解析、伪造 owner/region 查询不改变已鉴权身份、不同 owner 化名隔离、每次重新鉴权、撤销/过期/跨区域/自建凭据拒绝、临近过期回空，以及目录/日志/响应不泄露 sharedSecret/JWT/原 owner/session。配置验证涵盖显式开关、错误 URL/数量/secret/TTL、独立协议向量、账户期限截短、重新加载恢复与轮换、输入/响应数组修改隔离。所有身份、文件和请求均为合成数据/临时目录/loopback。

code-simplifier 复核：新增签发/文件解析集中在 turn.ts，HTTP 入口只换一行响应；URL 与过期格式复用原解析器，不维护第二套规则；沿用当前 CloudAuthenticate，没有新增账户模型、数据库、计时任务、缓存、secret 日志或依赖。格式化仅覆盖新增文件与新增测试范围。原 `canUseHomeDevice`、根宿主/锁文件/版本未改。

部署接线及预算见 [services/device-link/deploy/README.md](../services/device-link/deploy/README.md)，默认关闭的 JSON 示例不含 secret。候选端口为 TCP/UDP 3478、TCP 5349、UDP relay 池 49160–49259；独立 `/opt/olume-turnserver`、`/etc/olume-turnserver` 与运行用户，不争用 443/8443。此为预算，不是实测容量。

**仍是部分完成**：根宿主需由总控将外部配置路径接入 `readTurnConfiguration` 并传 `turn` 选项，当前默认宿主仍诚实返回空列表。真实 coturn 版本/依赖、Linux systemd/证书续期/出口和安全组、UDP/TCP/TLS allocation、双端跨 NAT、macOS/Windows/Linux 桌面与 iOS/Android 未验证。无新机操作、无真实凭据、无模型/IM 调用。回退关闭签发并按独立 coturn 服务回退，不能宣称自动撤销已建立 allocation。
