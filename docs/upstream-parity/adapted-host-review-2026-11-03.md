# 适配 Host × cloud26 独立 HTTP 验收（2026-11-03）

结论：固定 D `708de4327ad1a425e5918c1cc52df8fb40d73b38` 的实际投稿 Host/API/prepared/快照/PUT 连接固定 cloud26 `aadb8983c217b9f3194b6151efa3e4d8cd6f6d35` 的 `createCloudRuntime`，三项集成行为通过，专项严格类型检查通过。本次未发现阻断这两条适配链的缺陷。证据仅覆盖合成本地入口，不代表原生应用或生产验收。

上游固定为 [makecindy/cindy v0.1.121](https://github.com/makecindy/cindy/tree/727afb1ad6902176e2ec55254154b900c489a998)，commit `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；本轮核对本地固定 Git tree 与 LICENSE。客户端实际包版本为 0.0.34，云为 0.1.26。既有 auth-client 源基线仍为 `6e12261af3121a1fc8f56a23481f3b99bb32787c`，本次不将整个认证包标为 v121。未复制或修改业务源码；测试构建按完整 SHA 从 Git tree 读取源码，与工作树当前 HEAD 无关。关键指纹与实际依赖见 [manifest](adapted-host-review/manifest.json)。

根客户端44 `d5f35eb73fd5c3fbb1493ba7deed2cf8c183f9da` 的 Host、API、prepared、exportGhostPackage、serverApiClient 和 putObject 六个文件 SHA-256 均与本次固定审阅一致，详见 manifest 的 rootClientEquivalence。这里只做源码一致性比较，没有将其包版本或全应用测试冒充本次执行对象。

## 行为与源码映射

| 行为 | 固定上游 → D 适配源码 | 云侧入口及验收 | 实施状态 |
| --- | --- | --- | --- |
| 绑定当前投稿身份 | 同路径 `apps/desktop/src/main/plugin-contributions/api.ts`；原版使用 sub，D 从 Host 可信 auth 端点 discovery 协商 `olume_membership_v`，校验 issuer、membership_id、ctx 与当前 UI 身份 | 真实 PKCE 登录及签名 JWT：sub 与 membershipId 不同仍能投稿，业务响应 subject 匹配；签名和当前资格由云账户鉴权验证 | adapted-port |
| 旧会话升级 | D `api.ts:token/request`，保留原认证 refresh，限制每次请求一次，关闭底层自动刷新/自动注销 | 用合成密钥签发旧声明结构，正式 `/api/auth/refresh` 返回新声明后业务 preflight 成功；refresh=1、preflight=1 | adapted-port |
| 不信任 JWT 自报协议 | D `api.ts:trustedIssuer`，只读可信配置端点，禁止重定向，5 分钟内存缓存 | JWT 带 marker，可信 discovery 去掉 marker：`ACCOUNT_REAUTH_REQUIRED`，业务与 refresh 请求均为 0 | adapted-port |
| commit 成功但回包丢失 | 同路径 `host.ts`；原 pending JSON 保存原 request，D 加入稳定 contentSha256；`prepared.ts`、`cindy-brain/exportGhostPackage.ts` 保留真实快照与包校验 | 实际 HTTPS `/api/plugin-uploads` 上传，后端 commit 返回后代理丢弃响应；原 operation 已 succeeded，Host 留下待确认记录 | adapted-port |
| 持久恢复原回执 | D `host.ts:prepareContribution/submitContribution` 在版本已占用时只读查询原 operation，验证原请求、安装目录、审批 token、稳定内容；不改写 canSubmit | 关闭并重建云 runtime，重新 PKCE 登录，重新载入 Host 模块；修改内容无法借用旧回执；恢复原内容且 ZIP 时间戳变化后返回完全相同 operation/receipt 和原上传 sha，清空 pending JSON | adapted-port |
| 不重复写入 | D `host.ts` 的 confirmedOperation 分支与真实 `plugin-publisher/putObject.ts` | 整轮计数 prepare=1、PUT=1、commit=1；恢复时 canSubmit 仍 false。新 ZIP sha 与原上传 sha 不同，也没有第二次上传 | adapted-port |

既有云 `consumer-interop.test.ts` 固定的是原 v121 Host，且 prepared 使用夹具；其中手工读取原 operation 的测试不能证明 D 新增的自动恢复分支。本次新增测试补充该缺口，不替换既有协议/负向测试。

## 测试边界和复现

- 使用随机临时目录、合成账号与合成签名/存储密钥；只有 loopback 网络。TLS 由临时 CA 证书验证，未关闭 TLS 校验。`app.isPackaged=true`，故实际经过生产 HTTPS 上传路径，未走 `/dev-local/member-upload`。
- Electron 壳、登录状态容器、端点配置、安装器实例、owner 容器与日志边界被替换；安装器 inspect 使用真实云 ZIP 检查器。Host、API、prepared、包快照、PUT 上传器、serverApiClient、cloud HTTP/账户鉴权/市场存储均运行固定源码。
- “Host 重启”是同 Node 进程内重新载入模块以清空内存，再读取持久 pending 文件；云 runtime 真实关闭/重建并读取原加密目录。没有启动 Electron，没有模拟操作系统崩溃或实际桌面登录容器恢复。
- 只推进 Date 4 秒使重新打包跨 ZIP 时间戳粒度；不推进网络定时器。不同内容拒绝与同内容不同 ZIP 哈希均有断言。
- Undici 使用已安装 8.7.0，与固定客户端锁文件一致。最初夹具把它重复 bundle 成不同实例，造成 `invalid onError method`、PUT 未送达；改为共享同一实际依赖后通过。该红灯属于测试夹具，不是产品缺陷，也没有修改产品上传逻辑。
- `build.ts` 生成的完整输入清单、bundle 与原始日志只放 `.codex-audit/adapted-host-review/`；不提交合成密钥、令牌或临时证书。无新依赖安装。

从本云工作树运行（两个路径须包含锁定 commit，使用各仓已安装依赖）：

```sh
export OLUME_CLIENT_SOURCE=/absolute/path/to/client
export OLUME_CLOUD_SOURCE=/absolute/path/to/cloud
node node_modules/vitest/vitest.mjs run --config docs/upstream-parity/adapted-host-review/vitest.config.ts
node node_modules/typescript/bin/tsc --noEmit --strict --skipLibCheck --target ES2022 --module ESNext --moduleResolution Bundler --allowImportingTsExtensions --esModuleInterop --types node docs/upstream-parity/adapted-host-review/build.ts docs/upstream-parity/adapted-host-review/review.test.ts docs/upstream-parity/adapted-host-review/vitest.config.ts
```

2026-11-03 03:18，macOS arm64、Node 22.22.3、Vitest 3.2.7：**1 文件 / 3 项通过，0 失败，0 跳过**，8.34 秒；专项 tsc exit 0。最终日志 `test-final.log`。按 code-simplifier 做局部复核：展开压缩测试语句，删除诊断导出，依赖实例共用，未引入通用框架或业务改动。

## 保留差异与未验证项

OLume 内部 accountId sub 保留，通过可信 discovery 显式协商公开 membership 合同；这是已说明的边界适配，不是将上游私有身份库原样移植。新增 confirmed recovery 保留版本占用事实，只读还原先前成功结果。

Windows/Linux 未运行本夹具；临时目录使用 `/tmp`，测试依赖现有 openssl，故不能声称跨平台通过。Electron UI/IPC、真实安装器、代理设置、账户切换竞争、系统关机、原生打包、生产 Nginx/管理规则安装不在本次验收。当前没有这些路径的实测证据；本报告不宣称个人投稿全链路完成。

## 根串行整合复验

候选2befce8fb与5d4a2d13d已合入596a961b5与b2324476a。2026-11-03 03:21在OLume-cloud根显式传入两个新仓绝对路径，按上面的固定SHA命令复跑3/3通过（7.74秒），专项严格tsc通过；未改变服务运行代码或线上current26。根日志为.codex-audit/client44-host-review-root.log及同前缀-types.log。
