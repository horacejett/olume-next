# 可选 TURN 签发与部署预算

本目录为本地交接候选。账户中继下发临时 WebRTC 配置，coturn 负责实际 UDP/TCP/TLS 中转；不是 8443 自建 WebSocket relay，也不是 Nginx HTTP 代理。服务器未修改，功能不能在 coturn 实测前标记为端到端完成。来源与验证见 [专项记录](../../../docs/upstream-turn-2026-11-02.md)。

## 总控接线

1. 将示例复制到仓库外 `/etc/olume/turn-issuer.json`，root:olume、0640，父目录限制其他用户访问。保留 `enabled:false`，即便配置文件缺省，HTTP 仍返回空 ICE 列表。
2. 根宿主增加可选 `turnConfigFile` 或等价配置项；进程环境只传文件路径，例如 `OLUME_TURN_CONFIG_FILE`，不传共享 secret。启动时调用 `readTurnConfiguration(absolutePath)`，将返回值交给 `createDeviceLinkService({ ..., turn })`。可由 server.ts 读取路径、CloudRuntimeOptions 接收已验证的 turn 配置；不要在模块内部隐式读取全局环境。
3. coturn 实际可用后，填写经过 TLS/UDP 验证的 URL，与 coturn 一致的随机共享 secret（建议 32 随机字节的 64 位 hex），再显式启用。空白 secret 或错误配置会启动失败，不会静默开放。secret 仅供 Node/coturn，禁止进 Git、命令行、日志、普通用户接口或备份报告。不同账户区域使用独立 secret/实例配置。
4. 配置静态读取；变更 URL/secret/启用状态后重启账户宿主。轮换需同步 coturn 配置，并区分新 allocation 验证与既有会话清退。关闭签发不等于停 coturn。

接口 `GET /api/device-link/ice-servers` 沿用当前 CloudAuthenticate、owner、region、session 校验与 no-store 响应。客户端获取的是 `iceServers[{urls,username,credential}]` 和 ISO expiresAt。默认 600 秒，允许 300–3600 秒，实际寿命不超过当前已验证身份到期时间；剩余 <=180 秒返回空列表，保留原客户端 STUN 回退。username 后缀是 owner/region 的 HMAC 化名，同 owner 多设备共享 coturn user-quota；不包含原账户/设备/会话 ID。

## 独立资源与端口预算

以下是供总控落实的初始预算，并非本专项已安装或容量实测：

| 项目 | 候选 | 边界 |
| --- | --- | --- |
| 程序 | `/opt/olume-turnserver/releases/4.18.0-23c6c1d32/`，current 软链 | root 拥有，独立 turnserver 运行用户，无 shell/管理员权限 |
| 配置 | `/etc/olume-turnserver/turnserver.conf`，root:turnserver 0640 | use-auth-secret、static-auth-secret、显式 realm；不用永久账户密码或数据库用户 |
| 运行目录 | `/run/olume-turnserver` | 临时 PID；不需要持久用户/令牌数据库，构建/启动时核对不生成默认 SQLite |
| 日志 | journald 或独立限额目录 | 不开启 verbose、管理 Web/CLI/用户名指标；不得记录共享 secret 或临时密码 |
| 客户端入口 | TCP + UDP 3478；TCP 5349（TURN over TLS） | coturn 直接监听；不改 443/8443，不经过 Nginx HTTP；暂不启用 DTLS/UDP 5349 |
| 中转池 | UDP 49160–49259 | 100 个候选 relay 端口；同步安全组、主机防火墙及 NAT 映射，实际并发需实测 |
| 初始配额 | user-quota=8、total-quota=40 | 独立于 HTTP 请求额度；同 owner 的所有设备共用 user-quota |
| 带宽预算 | max-bps=1048576、bps-capacity=4194304 | coturn 参数是字节/秒，分别为每 session 与总容量；不是已验证性能指标，须结合新机带宽确认 |

若 ECS 使用公网映射，先核对实际私网/公网地址，再设置 coturn `external-ip=公网/私网` 与 `listening-ip`、`relay-ip`；不能把公网地址直接当网卡本地地址。中转池 NAT 必须保留端口号。TLS 使用 c.olume.cn 有效证书和自动续期方案，私钥仅给予 coturn 必要读取权限，不给账户 Node 增加证书权限。无证书时不能先下发 turns URL 假装可用。

同机部署须阻止 TURN 访问回环、私网、链路本地、云元数据和本机受保护服务，使用 coturn peer 规则及独立出口规则；不开放匿名中转、管理端口或 TCP peer relay。真实验证要包含拒绝这些目标的行为，否则有凭据的用户可能借中转访问服务器内部服务。此约束属于 TURN 可用范围，不能由账户 HTTP 鉴权代替。

Ubuntu noble 当前包页是 4.6.1-1build4；本轮核对的协议/源码是 coturn 4.18.0 `23c6c1d32a3d2b21a56cee65d3203bcc4ea82d2b`。尚未确认发行版回移补丁，不能把默认 apt 包当成已获验证的公网版本。由总控核验二进制来源、补丁、依赖、许可证及 `turnserver --version` 后部署；本专项没有安装、编译或下载可执行文件。

## 验收与回退

- 在新机使用授权合成账户，先验证缺省空列表、启用后的有效配置、过期/撤销/跨区域拒绝、secret 不出现在响应或日志；根宿主集成测试必须确实从配置文件传入 turn 选项。
- 对真实 coturn 分别验证 UDP 3478、TCP 3478、TLS 5349 的 allocation/permission/relay 流量、错误密码与过期新用户名拒绝；再做双端跨 NAT 和真实桌面/手机检查。HMAC 合成测试不代替这些步骤。
- 对既有 allocation 单独测试长时间刷新。coturn 的已认证会话会缓存 key，账户退出/撤销与临时用户名到期不能保证立即中断既有连接；不把 max-allocate-lifetime 误写为总会话寿命上限。
- 回退先关闭账户签发配置并重启宿主；独立停止 coturn、撤其安全组/端口规则。无需修改 443 账户路由、8443 自建 relay 或账户数据。
