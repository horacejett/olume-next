# 下一代 OLUME 国内云35执行记录

2026-11-15 北京时间。维护者确认首发部署在国内，`c.olume.cn` 是尚未正式上线的下一代站点，可随时维护。旧版仍使用 `api.olume.cn` 与 `api.olume.ai`，保留两站既有配置、用户和密钥。

## 实际激活

受限运维先确认原 current 是 `0.1.26-aadb8983c`，核对旧版和云35 manifest 摘要，再在 19:06（北京时间）停独立云进程。固定工具创建并直接校验加密全冷备 `cold-20261115T110620Z-3da3919b2cbb4e7389f08b19dab2d6c5`，10 项文件、11618 bytes。然后激活 `0.1.35-2c09bc44d`，源码 `2c09bc44dd5d260ddf5dd582ac71deec62df0809`，固定 manifest SHA-256 `2f502124ca4057353d3f8d6f2bbd309483b98c8068193d039bc19542cb564367`。运维入口校验发布物文件集、散列与权限，以 olume 运行。

公开 HTTPS 验收通过健康 CN、可信 issuer、匿名模型目录、JWKS，设备和官方模型接口匿名返回 401。云、TURN 与 Nginx 均 active。两个旧 API 的根路径仍分别在 `47.106.65.94`、`47.84.12.184` 返回 200。本次升级保留当前服务 env；健康检查未登入真实账号、调用收费模型、写入旧 API 或申请新的公网权限。

## 后续管理员切换

新机 root 管理员控制台使用 [固定配置切换脚本](../deploy/alicloud/apply-cloud35-domestic-config.py)。受限 SSH 可备份、启停和激活固定版本，但不能写 `/etc/olume-cloud/cloud.env`。脚本在 `/home/olume-admin/cloud35-domestic-apply-20261115/config.py` 暂存并再次校验 SHA-256 `9578a7e44c82d2cd9d03c8a784b5690c9bf0c003bf956e6853fd0974309a13fe`。直接以受限 SSH 执行按预期拒绝。

```sh
printf '%s  %s\n' 9578a7e44c82d2cd9d03c8a784b5690c9bf0c003bf956e6853fd0974309a13fe /home/olume-admin/cloud35-domestic-apply-20261115/config.py | sha256sum -c - &&
  /usr/bin/python3 -I /home/olume-admin/cloud35-domestic-apply-20261115/config.py identity-on
```

- `identity-on` 开启国内旧站身份核验，固定网关 `https://api.olume.cn` 和新版部署标识 `olume-cn-next-20261115`。仅用指定测试账号验旧站核验、独立登录和回环授权。此配置是实例级开关。
- 上一步验证通过后，以同样摘要命令执行 `models-on`。同账户和标识保留，公开给此启用阶段的 schema 5 目录限 `deepseek-v4-flash` 和 Pi，使用 `openai-completions`。需后续确认获准测试账户的新版专用模型绑定、推理和账单。故障时以同样摘要命令运行 `models-off`，恢复仅身份。
- 当 `https://h5.olume.cn/` HTTPS 就绪后，独立运行 `h5-on`。只增加精确 HTTPS 回跳 `https://h5.olume.cn/auth/callback`。如果需要撤回，新登录可用 `h5-off` 关闭；如需结束已有 H5 会话，先撤下 H5 入口或停止 BFF。

每阶段先在私有目录准备原始 env 和仅改变允许键的候选，以 olume 用户执行已核验的离线 V5 预检。检查通过后生成并校验冷备，再原子替换配置。健康检查失败会尝试恢复原 env 和重启；原配置仍无法恢复时记录内部路径供管理员继续处理。脚本既不输出密钥也不新增 sudo 授权。

已在合成目录验证五个允许动作、预检失败恢复、健康失败恢复和目标键重复拒绝。现有预检的七个合同测试通过。线上阶段启用结果以实际执行回执和真实入口验收为准。

真实账号、群、媒体和新客户端端到端检查随对应功能启用后复验。需要回退主版本时先审阅云35已写入的状态，使用既有全冷备恢复到隔离目录验收，不能直接让旧二进制读取新增状态。 [云35隔离恢复证据及 H5 材料](cloud35-domestic-canary-2026-11-15.md)


## 正式国内身份验证

管理员在 19:25（北京时间）通过阿里云一次性命令完成 `disabled` → `identity-only`。脚本确认 V5、生成并校验冷备 `cold-20261115T112556Z-81d45ddf6c5f49cfa64d5e07070368d4`，退出码 0。公网桌面授权页同时显示通道账户及独立密码入口，CSP 精确允许本次回环地址。

在 `https://c.olume.cn` 分别用维护者指定的国内旧站测试账号和原独立测试账号，验证表单、PKCE 回跳与换码、身份读取、刷新、退出及退出后返回 401。两次测试会话均已撤销。此阶段授权后的模型绑定报告 `configured: false`。实际认证通过，旧版 API 设置和既有令牌未修改。

## 已启用官方模型并完成验证

管理员在 19:36（北京时间）通过同一受控入口将 `identity-only` 切为 `new-api`。V5 离线预检通过，切换前生成并校验冷备 `cold-20261115T113616Z-f4839e9f1fdf4df0a81e6d0c36d7f5f7`。在 `c.olume.cn` 用同一个已获准的国内测试账户显式绑定，V5 模型目录仅列 DeepSeek V4 Flash，指定 Pi 与 `openai-completions`。通过正式域 `/gateway` 只发送了一次流式请求，收到文本和 `[DONE]`，SSE 返回用量为输入 7、输出 2、总计 9 token。

执行前确认测试账号无同名模型 token。只删除本轮生成的唯一测试 token，并复查同名不存在。已退出并验证测试会话失效。下一代站点保留获准测试账号的模型绑定，原旧版配置和原有 token 未修改。

## 已启用 H5 公网回跳并完成真实登录

阿里云为 `h5.olume.cn` 新增默认线路 A 记录 `120.76.219.42`（TTL 600），与 `c.olume.cn` 共用深圳公网 IP。阿里云两台权威 DNS 和公共解析器均返回该地址。H5 单独使用 Nginx 站点、Let's Encrypt 证书、续期定时器和只监听 `127.0.0.1:4180` 的 `olume-h5.service`。首轮安装遇到 Nginx 重载期间的临时 301，安装器自动回退。加入等待新 worker 接管的有界验证后重试，阿里云云助手回执 `t-sz0736mb2aznpj4` 退出码 0，H5 服务及续期定时器均 active。

`h5.olume.cn` 使用独立受信 HTTPS。公网浏览器请求首页返回 OLUME HTML 200，匿名会话查询返回 401。管理员在 19:41（北京时间）执行 `h5-on`，V5 预检通过，回跳由关闭切换为 `https://h5.olume.cn/auth/callback`。切换前已生成并校验冷备 `cold-20261115T114120Z-f9e20584c17743aca343486496111d19`。

用原独立 OLUME 测试账号完成 `h5.olume.cn/auth/start`、正式账户授权、H5 HTTPS 回跳和服务端会话查询。H5 会话前缀为 `__Host-`，Cookie 具有 Secure、HttpOnly 和 SameSite=Lax。退出后再次查询会话返回 401。此轮范围覆盖公网 TLS、精确回跳、真实账户会话与退出。 [H5 正式安装与回退](cloud35-domestic-canary-2026-11-15.md#正式-h5-回跳配置预检)

## 公网 H5 读取和协作证据

20:32（北京时间）复查云35、H5 0.1.11、TURN 和 Nginx 均 active。`c.olume.cn/healthz` 返回国内健康状态，匿名设备目录和 H5 会话返回 401，共享任务邀请页和带浏览器 `Accept` 的 H5 首页返回 200。正式 H5 unit 未启用 `OLUME_H5_TEXT_SEND`。

使用一个获准的国内独立测试账号，临时建立两个桌面身份和一个 H5 浏览器身份。其中一个桌面身份运行合成只读设备，通过真正的 `c.olume.cn` WSS 接入。公网 H5 设备列表、开链、会话列表和消息读取都收到了本轮生成的合成回执。公网共享任务列表鉴权后返回 200，ICE 目录只给 OLUME 域名的 TURN 地址。H5 检查中，未知设备返回 404，跨源请求、任意写命令和受限文字路径返回 403。已移除本轮合成设备，并核验本轮 H5 与桌面会话退出后均返回 401。期间使用独立登录，无需访问旧 API 或现有桌面会话。

本机隔离验证保持双独立账号。云仓 `pnpm typecheck` 通过。`pnpm exec vitest run services/runtime.test.ts --maxWorkers=2` 通过 20 项，包括协作邀请预览、成员接受、账户停用及重启后旧邀请失效。`pnpm exec vitest run services/device-link/shared-task/runtime.test.ts services/device-link/shared-task/integration.test.ts --maxWorkers=2` 通过 19 项，覆盖授权任务的 HTTP、WSS、双向通信和附件。移动仓启动 `pnpm pilot:serve --fixture-text-send` 后执行 `OLUME_PILOT_EXPECT_TEXT_SEND=1 pnpm pilot:check` 通过 2 项，覆盖账户隔离、合成桌面读取、明确授权的文字回执和回执丢失后不重发。公网验收脚本及配套合成设备位于云仓本机 `.codex-audit/cloud35-public/h5-readonly-live.py` 和 `h5-readonly-host.mjs`，仅经获准的专用测试账号执行。

这轮还需补两个真实账户的公网协作邀请，以及实际安装包和物理手机上的连接、会话操作与真实任务交互。公网输出核对覆盖了 TURN 目录，本轮没有运行媒体数据中转。H5 写能力只在本机合成夹具运行，正式 H5 保持只读。
