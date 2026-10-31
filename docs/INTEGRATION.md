# 0.1.2 统一服务集成验收

核验日期：2026-10-31，macOS / Node 22.22.3 / pnpm 10.33.2。结论为**本地核心链路部分完成**：账户、设备中继、伙伴文本可组成同一个独立服务产物；没有云部署、Electron、手机或真实模型执行证据。

## 固定来源与集成提交

源客户端 `53ff7082bd52481f3724e633eee6d7cfb0dac713`，其公开上游 `makecindy/cindy v0.1.115 @6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。上游服务端未公开取得，本批根据公开消费合同独立实现，不能称为恢复私有后端源码。来源和许可见 [SOURCES](SOURCES.md)。

| 模块 | 专项提交 → 集成提交 | 实施范围 |
| --- | --- | --- |
| 账户部署/共享鉴权 | `2b46473ee` → `b2bb79d50` | 原账户服务的低侵入扩展，`beforeHandle`、流取消、发布产物和身份注入 |
| 设备会话原子撤销 | `b3521c0a0` → `2c3b4586f` | 同 owner/device 会话事务撤销，校验当前操作方身份 |
| Device Link | `da0da218a` → `135326a00` | 原版协议包 direct-port；新服务 adapted-port 公开目录/WS/中继行为 |
| 云伙伴 | `41e3936ab` → `c4ca7575a` | adapted-port 公开资料/直接房间/租约/镜像/WS 合同；完整矩阵见专项报告 |

服务树只有服务和必要协议，客户端/移动源码没有复制进来。云伙伴互操作测试通过显式 `OLUME_CLIENT_SOURCE` 只读加载客户端，逐文件核对锁定版本后运行真实函数。未指定该变量会跳过这一项，不能将普通默认测试写成完整消费者验证。

## 实际入口与行为映射

| 行为 | 入口 / 消费者 | 服务路径与证据 |
| --- | --- | --- |
| PKCE 登录、模型绑定与退出 | `packages/auth-client`、账户浏览器表单 | `apps/account-service/src/service.ts`、`sessions.ts`；账户 133 项 |
| 同身份设备发现/WS | 原版 `packages/device-link/src/client.ts` | `services/device-link/`；13 项服务测试含实际客户端2.4MB分片/重连，专项另跑原包334项通过 |
| 主力、文本、回复镜像 | 客户端 `companion-cloud/{homes,directRoom,mirror,room}.ts`，手机 `chatServerClient.ts` / `chatServerSubscription.ts` | `services/companion-cloud/`；24 项，包含真消费函数发送→领取→合成回复→mirror/import→另一设备读取 |
| 同一端口的撤销与恢复 | `services/server.ts` → `services/runtime.ts` | `runtime.test.ts` 4 项：登录/退出跨模块、双开/重启、删除设备及refresh失效、部分构造失败清锁重开 |
| 独立发布 | 根 `build:release` → 既有账户构建器 cloud 模式 | 真实产物 smoke；不依赖 checkout、pnpm、tsx 或 node_modules 运行 |

根宿主持有总实例锁，module 在账户读取正文前分派，保护各自 body 合同。HTTP/WS 都使用会话有效性校验，不 decode-only；业务模块不持有账户密钥。停机停止新接入、关闭业务连接、HTTP 排空10秒后 abort/destroy，最后释放账户锁。C 自身还有写锁；构造失败不会留下已取得的模块锁。

## 已执行检查

```sh
pnpm typecheck
OLUME_CLIENT_SOURCE=/Users/horacejett/Documents/OLume-next pnpm test
pnpm smoke:deployment
git diff --check
```

- `typecheck`：根宿主、账户、模型兼容与认证/模型/设备协议包全部通过。初次失败来自测试对账户选择联合返回类型未判别，已通过真实分支检查修复，没有改成 any 或排除测试。
- `test`：13 文件 / **174 项通过**，没有跳过真实消费者项。账户133、Device Link13、伙伴24、宿主4。
- `smoke:deployment`：**passed**。在仓库外临时目录生成 bundle，核对每个产物散列和无 node_modules；实际运行 Node 子进程、假网关与HTTP/WS，覆盖 preflight、锁/端口冲突、头像、PKCE、模型目录/代理SSE、取消、密码离线登录、刷新、账户备份恢复、SIGINT/SIGTERM、敏感字段不入日志。
- cloud 附加 smoke：实际 bundle 中设备 hello 与伙伴 auth/ready；退出后两类WS断开且HTTP拒绝；20KiB伙伴请求交由模块返回不支持501，未被账户16KiB读取器抢占；未鉴权伙伴连接随停机回收。它不证明附件功能已实现。
- smoke 首轮在501断言失败：测试两次使用同device登录，使旧令牌按既有合同失效；改用不同合成device后通过，未更改产品会话语义。
- code-simplifier：宿主只承担构造/分派/生命周期，沿用账户构建/散列/许可证流程，避免再造第二个构建器。专项C拆分HTTP、WS、存储/校验，保留成熟协议。独立A审查的 preflight 位置参数错误已修复；pending握手/消息和真实账户撤销停止探针未复现迟到写入，具体报告见 [独立审查](cloud-host-review.md)。

上述 smoke 对 WIP 源码构建，报告明确 `sourceDirty:true`。提交后生成的交付产物另由 `release.json` 锁定已提交 SHA 和文件散列；不能改写此前运行日志中的 SHA/dirty。部署前在目标Linux环境再次验证最终产物和模板。

## 明确保留的差异、缺口与回退

- 账户自身的 One/New API 适配器仍是明确支持的接口范围；既有本地独立密码登录可与网关故障解耦，但注册/找回/MFA、账单/支付不是已完成能力。
- 手机原生授权入口、真实手机/电脑系统权限和安装包、WebRTC/TURN、APNs、跨账号分享未验；ICE返回空列表，不伪造TURN服务。当前中继承载同 owner 的协议帧，不是端到端加密承诺。详见 [设备合同](device-link.md)。
- 伙伴目前只有文本直接房间；头像/附件对象、账户资料同步、远程指定主力、群聊、完整删除/归档/容量运营等未完成。human显示名为占位，不能当账户资料同步完成。详见 [伙伴矩阵](companion-cloud.md)。
- 消息/设备文件以0700/0600文件权限隔离，业务明文保存；账户密文保护不等于全数据加密。仅单实例、限额快照，不支持多副本共用目录或自动锁抢占。
- `operations.mjs backup/restore`仅账户；全服务需要停机一致性快照和完整恢复演练。未实测Linux/Windows、nginx/TLS/systemd、卷断电耐久性、容量/流量或公网防护。
- 客户端保持未部署边界；没有改旧生产DNS/账户库/密钥/额度/旧更新源/真实IM，也没有迁移实际用户数据。TapDB永久禁用。
- 发布失败时先停止新实例、保留数据与证据，再选择匹配schema的旧产物或完整快照；不能直接覆盖增长中的目录。完整流程见 [部署候选](../deploy/README.md)。

下一批按 [状态台账](PROJECT-STATE.md) 优先补对象上传与资料、手机认证、目标机器验证，再逐项扩展其余云服务；不将本批174项测试写成“所有云服务完成”。
