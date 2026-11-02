# 可信回环反代限流来源（2026-11-02）

分支 `codex/cloud-trusted-proxy`，基线 `558473a5b44b63faa211e774cb30b15b5c48b149`，账户包 0.0.13。只改账户服务及本专项文档；未改根版本、统一 runtime、deploy、共享合同或 deployment-smoke.mjs。主线包版本由总控整合时统一递增。

## 完成行为与边界

`OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY` 默认 `false`，只能显式设置 `true`/`false`。开启时配置的 HOST 必须为精确 `127.0.0.1` 或 `::1`，否则配置检查失败；`localhost`、其他 127/8、IPv4-mapped IPv6、通配地址均不替代这两个值。

HTTP 桥每次请求还检查实际 `server.address()` 与 `incoming.socket.remoteAddress`，二者都必须为上述精确回环地址。读取 `rawHeaders` 而非合并后的 headers，大小写不敏感地确认 X-Real-IP 只出现一次，再用 Node `net.isIP` 校验。原始头不进入日志、持久化或产品响应。

- 不使用 X-Forwarded-For 或 Forwarded；不会取其第一项、最后一项或链中某一跳。
- 缺失、重复（即使值相同）、逗号列表、域名、URL、带端口/方括号、无效 IP、带 zone 的 IPv6 均回退到原 socket 桶，不创建任意字符串桶。
- 合法 IPv6 先按 URL 地址规则规范化，压缩/大小写等价写法不拆分同一桶；IPv4 保持严格点分十进制。
- 达到 HTTP header 数量上限时，原始字段集合可能已截断，无法证明头唯一性，所以也回退。当前 maxHeadersCount=64，63 字段可使用合法头；64 或更多字段保守回退。
- 关闭开关时，无论请求带什么代理头，仍使用原 socket 来源。请求若无法采用可信头仍按原流程处理，沿用 socket 的共同桶，不额外改变 HTTP 错误语义。

该地址仅用于 `service.ts` 的 authorize/login/token 来源分桶。账户名桶、owner 绑定桶、TTL、总桶容量、鉴权和撤销规则不变。IP 不成为身份或权限依据。beforeHandle 接管的其他业务模块和 WebSocket 不会因此自动取得新的来源限流策略。

## 接线与 Nginx 合同

独立账户 server.ts 已传递配置。统一宿主由总控在 `createAccountHttpServer` 的现有 options 增加：

```ts
trustLoopbackProxy: config.trustLoopbackProxy,
```

部署配置示意：

```dotenv
OLUME_ACCOUNT_HOST=127.0.0.1
OLUME_ACCOUNT_TRUST_LOOPBACK_PROXY=true
```

在实际执行 proxy_pass 的同一 Nginx location 层合入以下指令，并保留原 Host、Upgrade、Connection、超时/流式/日志配置：

```nginx
proxy_pass http://127.0.0.1:8787;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For "";
proxy_set_header Forwarded "";
```

必须用 Nginx 的连接来源 `$remote_addr` 覆盖客户端提交的 X-Real-IP，不能使用 `$http_x_real_ip` 或拼接代理链。X-Real-IP 在生效配置中只能设置一次。不要单独新建一个只含这几个头的 location 后误丢原代理头配置：Nginx 的 proxy_set_header 在当前层存在时不继续继承上层同类指令；空值表示不转发对应头。[Nginx 官方指令文档](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)

此模式信任的是同机回环进程，并不能鉴别连接进程一定是 Nginx；启用前须确保本机进程权限边界与后端端口访问符合该假设。如果 Nginx 前还有 CDN/LB，或 realip 模块重写了 remote_addr，需另外核验可信代理配置，本合同不自动扩展到多跳。

预检输出新增 `trustLoopbackProxy` 布尔值。回退时恢复 false 并重启服务即可回到原 socket 分桶；不需要数据迁移。

## 实现与证据

| 文件 | 职责与证据 |
| --- | --- |
| `src/request-address.ts` | 纯来源选择器：双重精确回环、单一合法 IP、IPv6 规范化；非回环/mapped/缺失元数据的拒绝测试 |
| `src/http-server.ts` | 使用实际 listener/socket 与 rawHeaders；数量上限时禁止代理信任；真实 IPv4/IPv6 loopback HTTP 验证 |
| `src/config.ts`、`.env.example`、`src/server.ts`、`src/preflight.ts` | 默认关闭、严格枚举、配置和独立入口接线、只输出非敏感开关状态 |
| `src/__tests__/trusted-proxy.test.ts` | 9 项：默认关闭、两类回环、伪造/重复/逗号/非法值、非回环、监听防误配、header 截断边界、IPv6 同桶与不同 IP 隔离、坏头共享回退桶 |
| `src/__tests__/config.test.ts` | 新增配置测试：显式开关、精确监听、拒绝模糊布尔值和非回环 |

Node 文档说明 rawHeaders 保留字段大小写与重复项，适合检查唯一性；net.isIP 区分合法 IPv4/IPv6 与非 IP。[Node 22.22.3 HTTP 文档](https://nodejs.org/download/release/v22.22.3/docs/api/http.html#messagerawheaders)、[Node net 文档](https://nodejs.org/docs/latest-v22.x/api/net.html#netisipinput)。数量上限截断风险由本批 Node 22.22.3 真实 HTTP 测试发现：把第二个 X-Real-IP 放在 70 个填充字段之后，初版错误接受首个值；加上完整性检查后回退正确。

BDD 记录：实现前新增用例有 5 项失败，表明代理用户仍共用 socket 桶；实现后通过。后续截断场景先 1 项失败，修复后通过。所有网络测试只绑定随机 loopback 端口，非回环 listener 用元数据替换验证，未向公网开放测试服务。使用合成 IP，不访问用户数据或生产配置。

```sh
pnpm exec vitest run apps/account-service/src/__tests__/trusted-proxy.test.ts apps/account-service/src/__tests__/config.test.ts --maxWorkers=1
pnpm --filter @olume/account-service typecheck
pnpm exec tsc -p tsconfig.json
pnpm --filter @olume/account-service test --maxWorkers=1
```

运行环境 Node 22.22.3 / pnpm 10.33.2 / macOS；账户与根类型检查通过，账户全量 12 文件 / 164 项通过。code-simplifier 复核限定本批：小型纯选择器与 HTTP 元数据采集分开，复用内置 IP 校验，不新增依赖、通用代理链解析器或新的状态框架。

本专项未运行 Nginx 配置检查或 Ubuntu/HTTPS 联调，不能将本机 HTTP 验证表述为生产代理已启用。总控须完成统一宿主接线、Nginx 生效配置与实际远端来源验收；源 IP 的正确性和原始头日志禁用也需在边缘层确认。
