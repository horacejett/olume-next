# 下一代 OLUME 国内云候选 0.1.35

2026-11-15（北京时间）。复用云34的托管授权与回跳合同。固定上游 Cindy v0.1.136 `7227e8311a2d782f399323b21483c072fb1353b8`，Apache-2.0。 [回跳源码映射](upstream-parity/h5-auth-callback-v136-2026-11-15.md)

## 浏览器登录验收

Chromium 提交云34登录表单后，HTTP 已返回授权跳转，但页面的 `form-action 'self'` 拦住 H5 跨源导航和桌面回环导航。用同一合成账号复现两条链路。账户服务的 `service.ts` 对已验证的桌面和 Web 授权解析规范回跳地址，加到本次表单及重试的 CSP；继续用精确的服务端回跳校验、设备绑定、PKCE 和 CSRF。无可信授权上下文的错误页及原生分支保持原策略。 [CSP 规则](https://www.w3.org/TR/CSP3/#directive-form-action)

- 云全工作区 `pnpm typecheck` 通过。账户 HTTP、服务、移动授权、预检四个测试文件共 75 项通过。新回归确认错密重试保留正确回跳，伪造 CSRF 的通用错误页、桌面和原生合同保持隔离。
- Chromium 真浏览器经隔离 TLS 反代请求 Expo H5 0.1.8 和固定云35。先验错密界面，再验原页重试、H5 单次回跳、会话的 Secure/HttpOnly/SameSite=Lax Cookie、退出和会话撤销。桌面分支经真实表单跳到本机监听，再用共享客户端 SDK 成功换取授权会话。此处桌面为浏览器与回环接收器联调，未运行 Electron。
- 浏览器反代只达两个本机合成 OLUME HTTPS 源及一个桌面回环端口。测试证书不代表公网 TLS 验收。账号、设备和本机网关为合成；既有国内和国际 New API 真实测试见 [试验记录](global-live-account-model-2026-11-15.md)。
- H5 0.1.8 登录后的首页会尝试探测上游端点，浏览器 CSP 拒绝请求。H5 0.1.9 改在 Web 入口停止探测和原生文件 WebView。对同一云35用 Chromium 和真实 WSS 服务、合成桌面复验，设备列表、会话详情和实际消息渲染、退出均通过，浏览器只使用两个隔离 OLUME 域。 [移动端验收入口](https://github.com/horacejett/olume-mobile/blob/417287e7d5d613094930f5f9c61d5e6517cfe2f0/docs/HTTPS-H5-AUTH.md)

## 阿里云暂存与预检

| 内容 | 核验结果 |
| --- | --- |
| 固定产物 0.1.35 | 源码 `2c09bc44dd5d260ddf5dd582ac71deec62df0809`；144 个载荷全量 SHA-256、文件集合与权限通过；manifest `2f502124ca4057353d3f8d6f2bbd309483b98c8068193d039bc19542cb564367` |
| 入库与现网 | 候选 `/opt/olume-cloud/releases/0.1.35-2c09bc44d` 未激活，`current` 仍为 `0.1.26-aadb8983c`，发布演练前后现网 PID 相同，OLUME 云和 TURN 均 active |
| 直接升级 | macOS / Ubuntu 均从固定云26对隔离合成状态通过 36 类升级、退出撤权与全冷备恢复；烟测 SHA-256 `1ae5d6a5b56182642f22c820e0f9bff71e307dff4e4b4ea3e92dc380d1a5bbcf` |
| Market 审核安装候选 | 暂存 `/home/olume-admin/cloud35-stage.824ajH/market`；脚本 SHA-256 `24c4e323203c7e4a4af690127a29d20f4030679397bbbfea91633a3cda2801ab` |
| SkillHub 审核安装候选 | 同目录 `skillhub`；脚本 SHA-256 `aea483e9555d1b83c232437b90511ed2ed997e71769a5a0b85de03ca089697e8` |
| H5 0.1.9 静态产物 | 同目录 `web-h5-019`，125 个文件已逐一复核；清单 SHA-256 `b105fd4c4ba19c967eab6bd14a8f717a710cc33d97a516e0ab45f6477a63929e`。启动仍需与移动仓的固定 H5 服务和共享协议客户端配套。 |
| 网关阶段检查 | 同目录 `check-domestic-gateway-transition.mjs`，SHA-256 `45088c40b0a4787a2746dd1abd6cce0972b080613588fb3860fe15cef6d3cad0`。双平台验证仅身份、启用模型、退回仅身份和拒绝缺 Pi 协议目录。合成状态文件字节保持。 |

两套安装候选均按对应云35发布物提取和验证，Ubuntu 再校验所有配套文件和 Shell 语法，待开通审核功能时安装。历史云33的材料继续由其固定执行单追溯。

## 正式 H5 回跳配置预检

候选使用 `https://h5.olume.cn/auth/callback`。在云35激活并验证既有登录后，从已验证的 V5 备份恢复离线副本。将参照和候选 env 放在同一受保护目录并使用同一个离线数据目录；候选只增加 `OLUME_ACCOUNT_WEB_CALLBACK_URL=https://h5.olume.cn/auth/callback`。网关的身份和模型放行仍分阶段执行。

```sh
node deploy/alicloud/check-domestic-gateway-transition.mjs --h5-callback \
  /opt/olume-cloud/releases/0.1.35-2c09bc44d \
  /absolute/private/before.env /absolute/private/after.env
```

预期 `offline-h5-callback-transition`、`disabled` → `enabled`、`schemaVersion: 5`。交换两份配置验证关闭。预检只接受固定云35，检查两份文件和既有状态，不适用于正在运行的实例。只在目标 HTTPS 入口及其反代经核验后应用开启配置。回调故障时撤回该配置并按固定流程重启账户服务，停止新的 Web 授权。如需同时中止已有 H5 浏览器会话，先撤下独立 H5 入口或停止其 BFF，再处理回跳配置，避免中断桌面和原生入口。

macOS 与阿里云 Ubuntu（Node 22.22.3）均通过 7 项定向测试和同一固定发布的 9 项命令行验证，命令通过符号链接调用时也实际执行。云35可开启和关闭回跳，缺少离线状态、混改网关、使用云33均按预期阻断。合成 `state.enc` 字节保持，SSH 复验线上仍为云26且云服务和 TURN 均 active。Ubuntu 预检工具暂存 `/home/olume-admin/cloud35-h5-verify.6hYmZN`，SHA-256 `def679963ae51a5f81c7eebf15ee8cdaa80bddcaf1c990f0ba4b8df207f29246`。全云工作区 `pnpm typecheck` 通过。公开 DNS、TLS、H5 入口和线上配置应用待单独放行。

H5 独立站点候选 [nginx-h5-cloud.conf](../deploy/alicloud/nginx-h5-cloud.conf) 使用 `h5.olume.cn`、独立证书和回环端口 4180。H5 服务设置 `OLUME_H5_ORIGIN=https://h5.olume.cn`、`OLUME_H5_AUTH_ORIGIN=https://c.olume.cn`、`OLUME_H5_AUTH_LOOPBACK_URL=http://127.0.0.1:8787`，并使用固定浏览器资产和服务包。证书签发前只挂载该域的 HTTP 验证路径。证书和回环 H5 就绪后独立加入 TLS 站点，测试 `nginx -t` 后才 reload；回退只撤下 H5 站点并恢复已有站点集合。站点不记录授权码查询串，固定转发 Host 和 HTTPS，并由 H5 服务继续校验精确 Origin。Ubuntu 用临时私有 Nginx 及测试证书验证 5 项请求，包括伪造代理头被覆盖、错误域拒绝、超限请求、HTTP 跳转及 ACME 文件；线上 Nginx 未安装该配置。反代及验证文件暂存 `/home/olume-admin/cloud35-h5-verify.yHiwBd`，候选 SHA-256 `b0c36e9d1a20b3e05cf5be292f3bb58af91e289d4b5656dda505857ebe604ce2`。

## 移动 H5 0.1.11 候选暂存

移动 `ffc65ba3642939aa339ec1bc2313a795bc96b5e6` 与云源码 `43b8fe851714137017ca1ff46e9c2845cef2f9cc` 的干净工作树构建。阿里云新机私有路径 `/home/olume-admin/olume-h5-011-stage.bLmQE0` 已验证独立 Node 运行包和 Expo 资产的归档摘要。运行包归档 `17eb1bc5c501f754f0afbdeb4a55f04634e795163153a590a454fdc0376bf4d1`，网页归档 `b1c5ff18916ca114b7d5079a5e8efa01df9e378546b70406d11f02680344f309`；解出 125 个静态文件，入口 `serve.mjs` SHA-256 `d4575212ea4945bbdae881987e283f8fc3bd01247f90f548c21f44dd2084839e`。

同机临时回环进程以默认配置通过 HTML、实际入口脚本、访客 401 及错误 Host 400 检查。临时进程已退出，云与 TURN active，公开云仍为 26。候选默认只读，新纯文字发送仅在合成测试明确启用。真实桌面、物理手机及公网 TLS 待验。 [移动实现与验收](https://github.com/horacejett/olume-mobile/blob/ffc65ba3642939aa339ec1bc2313a795bc96b5e6/docs/HTTPS-H5-AUTH.md#会话纯文字发送)

## 国内放行顺序

1. 将 H5 发布物部署至独立的 OLUME HTTPS 入口，配置精确 `/auth/callback`，先在限人环境复验。授权桌面使用实际产品入口验证会话和撤权。要求两个浏览器端仅出现预期的 OLUME 业务目的地。
2. 涉及在用新版云宿主时，先核对私有配置、现有服务、双端端点及维护窗口。使用现有固定管理命令停服并核验全冷备，恢复到独立目录演练，再启动同一固定云35；校验账户、设备/TURN、群、对象和市场健康后才进入网关放行。
3. 在限人入口和指定账户分别验证国内 `api.olume.cn` 的兼容登录与独立 OLUME 登录。保留相同 issuer、部署 ID、签名、存储与用户身份，从仅身份切官方模型。试验目录只允许已验证的 `deepseek-v4-flash` 和 Pi，显式写入 `perAgent.pi.wireProtocol: openai-completions`。用 [分阶段检查器](../deploy/alicloud/check-domestic-gateway-transition.mjs) 预检两份私有配置，按阶段检查模型列表、真实推理、消费和取消。
4. 以新打包的桌面端启用上述已验证的官方模型地址，在独立系统配置下装包，继续双机协作、手机访问、注销和出站限制验收。现有 ZIP 的官方模型地址为空。模型失败优先退回仅身份；开启前保存的完整冷备作为云升级回退材料，旧发行物不得直接读取升级状态。 [云升级与回退顺序](cloud31-upgrade-2026-11-10.md)
