# 深圳独立桌面更新通道

北京时间 2026-12-27 09:16:50 完成静态入口部署。云端代码 `b9d12143cd6448fbe932bd5d148de42558b9cca8`。首次检查时公开目录为空，未放置测试版本。实际发布平台、版本、签名和安装验收以[桌面交接](https://github.com/horacejett/olume-next/blob/codex/olume-foundation/docs/olume/HANDOVER.md)为准。

## OSS 下载切换

2026-12-28 10:40:29 北京时间起，`c.olume.cn/desktop-updates/` 继续提供按平台和架构划分的清单、日志和下载页。安装包原链接向本机独立进程请求签名，返回 302 和空正文，禁止缓存。浏览器直接从深圳私有 OSS 读取安装包。GET 与 HEAD 分别签发，120 秒内可以发起请求。重试从固定入口重新获取链接。不要把临时签名写入清单、日志或工单。旧版两站、历史对象、登录验证和 BOT 服务保持原状。

- 新机器绑定 OlumeNextReleaseShenzhen 实例角色，策略 OlumeNextReleaseDesktopOnly 仅授权 `olume-update/olume-next/desktop/*` 的 GetObject 与 PutObject。经 IMDSv2 获取临时凭据。授权按实例生效。未设置长期密钥、公开桶、列举或删除权限。使用独立路径，保留旧版 `desktop/`。新链接仍然允许匿名下载已发布软件。
- [签发与回退步骤](../deploy/desktop-oss/README.md#深圳运行与恢复)。服务 `olume-desktop-oss.service` 只监听 127.0.0.1:8797，代码位于 `/opt/olume-desktop-oss/52f10006cbad`。归档 SHA-256 为 `52f10006cbad7748162866eb70ed32dc08d4a118657b28c5c1a54cb0ffc4eba6`。受保护的切换工具在 `/root/desktop-oss-20261228a`，用该目录的 SHA256SUMS 校验。生效片段为 `fb144a55ba29a8b55d5a058758ecb00342018ed4db2823ce65af35827c8fcb64`，站点主文件仍为 `ba8c9052064bd3e7349dc9cbeb058bb4ac18522dcbf9474f31931f34b25570b5`。
- 实际上线仅有 0.0.67 darwin-arm64。内网上传后回读、第二次已有对象校验、公网经原地址下载的 656,300,579 字节均匹配 `7f1f758ef2613ebc03ef42ba97d5b5a5b32455baefba4ef0e4e1d7de9d10d6b6`。WebKit 和 Chromium 均实际点击并确认 OSS 下载事件及文件名后取消，完整校验另用发行器完成。清单、页面、索引和 0.0.67 公告与切换前摘要一致，另三个平台清单仍是 404。公网从偏移 1 MiB 读取 32 MiB 得到 206，同期清单、公告索引、健康检查、下载页均为 200，分别用时 41、124、128、250 毫秒。一次外网采样不代表容量上限。
- 预检发现服务单元限制网卡枚举，增加 AF_NETLINK 后验证了签发进程被中断后自动恢复，恢复前后实际签名 HEAD、GET 单字节均通过。切换保持 Nginx 主进程、登录、模型、公共目录、BOT 和移动网页进程不变。云端 typecheck、6 项 Node 用例及 Ubuntu 44 项部署相关测试通过。临时 Ubuntu 的 Nginx 切换与回退使用合成对象。正式机器执行 check、apply、check，未在正常运行期间强制回退。
- BOT 和目录校验源码同时接受两份指定片段，交接过程中不得切换模式。**旧版冻结的 BOT 安装工具只识别静态片段**。如需用旧工具处理既存交接记录，先按上文 rollback 并核验，恢复后再 apply。新交接重新从已更新的源码生成发布工具。不得原地改旧工具或清除旧记录。本次未切换 BOT。
- 正常发布一律使用支持 OSS 的桌面发行脚本，在平台锁内先上传、内网回读校验，再安装回退用的本地原件、探测签发和发布清单。后续从公网校验全包。不要直接用原静态发布命令跳过 OSS。保留本地副本仍会占用云盘，OSS 承担客户端下载流量和相应计费。

## 12 月 27 日静态部署与回退基线

下文保留首装和静态回退记录。当前安装包分发与切换请按上文操作。

### 地址和边界

客户端基址为 `https://c.olume.cn/desktop-updates`，请求时拼接斜线。Nginx 从 `/srv/olume-desktop-updates/public/` 提供 GET 和 HEAD，无目录索引、符号链接、上传接口或应用代理回退。以下 `P` 仅限 `darwin-arm64`、`darwin-x64`、`win32-arm64`、`win32-x64`，`V` 为三段数字版本号。

| 相对路径 | 响应 |
| --- | --- |
| `manifest-P.json`、`notice/P/index.json`、`notice/P/V.json` | UTF-8 JSON，`Cache-Control: no-store`，未发布时同样禁止缓存 |
| `P.html` | UTF-8 静态页，禁止缓存，CSP 沙箱仅允许下载、内联样式和内嵌图片，不运行脚本 |
| `desktop/V-P/olume-next-V-P.dmg` | 仅 macOS，`application/x-apple-diskimage` |
| `desktop/V-P/olume-next-V-P.exe` | 仅 Windows，`application/vnd.microsoft.portable-executable` |

安装包的版本和平台必须与父目录相同。成功响应带 `Content-Disposition: attachment`，可缓存一年且不可变，支持单段 Range。关闭压缩，避免字节偏移变化。未发布平台不提供占位内容，其他路径返回 404。

复核 Cindy v0.1.206（Apache-2.0，Copyright 2026 XD Inc.）的[稳定版清单](https://github.com/makecindy/cindy/blob/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87/apps/desktop/src/main/manifestService.ts#L143-L154)、[公告](https://github.com/makecindy/cindy/blob/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87/apps/desktop/src/main/releaseNotesService.ts#L137-L162)和[更新资产选择](https://github.com/makecindy/cindy/blob/ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87/apps/desktop/src/main/updateService.ts#L1150-L1160)。该版 macOS 和 Windows 自动热修读取 `app.hotfix`。完整安装包不能充作热修包。仅开放 OLUME 独立稳定版路径，未开放上游、预览或手机更新通道。

## 部署与复验

复用仓内 [SkillHub 安装流程](../deploy/alicloud/install-skillhub-upload-nginx.sh)和[原子替换回归](../deploy/alicloud/test_market_upload_nginx.py)。该模板未包含深圳当前站点的独立模型和 BOT 路由，因此[本次首装](../deploy/alicloud/install-desktop-updates-nginx.sh)以已核验站点为原件，仅在 HTTPS server 增加一行 `include /etc/nginx/snippets/olume-desktop-updates.conf;`。直接使用 [Nginx 静态路径](https://nginx.org/en/docs/http/ngx_http_core_module.html#alias)和[响应头](https://nginx.org/en/docs/http/ngx_http_headers_module.html#add_header)，沿用系统 Nginx 1.24.0，无新增依赖。

| 对象 | SHA-256 |
| --- | --- |
| 原站点备份 `/root/olume-desktop-updates-20261227/original.conf` | `340752fc3d6dbf750ff02bba5651d094c15f659a82f9bbc9adfe6f568defab49` |
| 安装后的 `/etc/nginx/sites-available/olume-cloud` | `ab04070925f41a3b5a2e1beeb6744dd94ba668695883ec5e811827d3e1236b00` |
| 首装片段备份 `/root/olume-desktop-updates-20261227/snippet.conf` | `8b0706532fd087ff22d658892646215063aa0f1ae17bde8aa660c8fff8cca7e8` |

- 原件已在 root 专用 0700 目录备份，文件 0600。核对原件、配置片段与候选散列后原子替换。`nginx -t` 前后通过，仅对 Nginx 执行一次[平滑重载](https://nginx.org/en/docs/control.html)。Nginx 主进程、账户、BOT 和模型服务 PID 均保持不变，两份 H5 配置摘要保持不变。未改旧版、另外两个 API 站点、DNS、账户或密钥。
- TLS 回环与公网 `/healthz` 均为 200。首装前更新前缀由默认代理返回 401。首装后根路径 404，四个平台的清单 GET、公告索引及下载页 HEAD 均为 404 且带 no-store。最初将空站 POST 预期为 405，实测缺失文件先返回 404，OPTIONS 为 405。已补验实际存在的文件，POST、PUT、DELETE、OPTIONS 均为 405，内容保持不变。
- Node 22.22.3、pnpm 10.33.2 的 `pnpm typecheck` 通过。首次子命令误用了本机 pnpm 11，调整本次 PATH 后重跑。Ubuntu 普通用户在独立临时目录用系统 Nginx 和私有 Unix socket 验证四个平台的中文正文、HEAD 长度、206/416、下载头、路径匹配、临时文件和符号链接拒绝。首轮重复声明 HTML MIME 已移除。4 组真实 Nginx 回环与 9 项合成安装和回退共 13 项通过。生产未注入错误、未执行回退。

在装有 Nginx、curl 和 Python 3 的 Ubuntu 下以普通用户复跑，无公网监听或真实服务变更。

```sh
cd deploy/alicloud
sh -n install-desktop-updates-nginx.sh
sh -n desktop-download-rate.sh
PATH=/usr/sbin:/usr/bin:/bin python3 -B -m unittest -v test_desktop_updates_install test_desktop_updates_nginx
```

## 安装包限速

0.0.67 的 Mac Apple 芯片安装包共 656,300,579 字节。桌面发行方在同一线路满速下载时遇到清单读取超时。单次 32 MiB Range 与其他请求并行时，清单耗时 1.68 至 3.61 秒，健康检查最慢 5.03 秒。客户端主动限制至 3 MiB/s 后两者均低于 0.91 秒。这组数据是调整前的线路观测。

[静态路径配置](../deploy/alicloud/nginx-desktop-updates.conf)仅在安装包 location 增加 [`limit_rate 4m`](https://nginx.org/en/docs/http/ngx_http_core_module.html#limit_rate)，SHA-256 为 `a787ca6a646eac88ce5082f292bb7f35cd120acf3ca9f265db614cf839b7817a`。清单、公告、页面和业务接口不变。每个完整下载或 Range 请求独立计算，理想情况下单次下载该 DMG 约需 157 秒。多个请求仍会叠加，不限制总量、并发或设备。无法据此保证所有线路在多请求并发下的延迟。

[切换脚本](../deploy/alicloud/desktop-download-rate.sh)复用首装时的只读备份，校验站点及切换前后的片段，配置有其他变更时拒绝覆盖。每次切换以同目录文件原子替换片段，检查语法并平滑重载 Nginx。语法、重载或健康复验失败时恢复切换前的片段。只撤销限速时，在已核对的云仓提交根目录执行以下命令。恢复限速将最后的 `rollback` 改为 `apply`。切换均不改已发布文件。

```sh
ssh -i "$HOME/.ssh/olume_cloud_ed25519" -o BatchMode=yes -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes olume-admin@c.olume.cn 'sudo -n /bin/sh -s rollback' < deploy/alicloud/desktop-download-rate.sh
```

### 变更验收

北京时间 2026-12-27 12:25:53，深圳部署 `bcf88ce644c0e4a17699fb89991313bef9c7440f`。主配置及首装备份 SHA-256 与上表一致，生效片段符合限速版摘要。切换前后 `nginx -t` 通过，仅平滑重载一次。Nginx 主进程、账户、BOT 及模型服务 PID 保持不变。未更改发布文件或其他站点。

- Ubuntu 下 17 项通过。独立 Nginx 的两个并行下载各 20 MiB，完整 DMG 用时 5.298 秒，EXE Range 用时 5.291 秒，同时下载的等长合成清单仅用时 0.031 秒。模拟站点覆盖限速启用、原字节恢复、重载失败恢复、主配置和片段发生变更时拒绝覆盖。Node 22.22.3、pnpm 10.33.2 的云仓类型检查通过。
- 生产 TLS 回环对 0.0.67 DMG 请求 `bytes=1048576-22020095`，收到 206 和 20,971,520 字节，用时 5.058 秒，约 3.95 MiB/s。并行检查健康、清单、页面和公告索引均为 200，分别用时 0.064、0.057、0.059 和 0.059 秒。HEAD 仍返回完整长度、附件、缓存和 Range 头。这是主机内回环结果，实际公网线路另行验收。生产未主动执行回退。

## 发布与撤回

1. 按[新机运维记录](alicloud-deployment-2026-11-02.md)使用 olume-admin 专用 SSH 身份和已登记的主机键。在管理账户目录执行 `mktemp -d /home/olume-admin/desktop-release.XXXXXXXX`，按白名单单独上传已验收的文件，逐项核对签名、字节数及 SHA-256。禁止将整个暂存目录对外公开。
2. 先放不可变制品。用 `sudo -n install -d -o root -g root -m 0755` 建立确定的目标目录，在同目录用 `sudo -n mktemp` 建隐藏临时文件，再用 `sudo -n install -o root -g root -m 0644` 写入。核对摘要，用 `sudo -n ln -T` 链接至新文件名后移除临时名。同名制品只准核对复用，字节不同时停止发布并重新定版。
3. 公网复核制品完整摘要、HEAD 长度、MIME 和 Range 206。再发布版本公告、索引和静态页，最后切换对应平台清单。可变文件先将旧件备份到公开目录外，再以同目录临时文件和 `sudo -n mv -T` 原子切换。纯内容发布无须重载 Nginx。核验清单与下载页指向同一制品，未发平台继续 404。
4. 撤回发布时先恢复旧清单或移出新清单，再恢复索引与页面。已下载或缓存的包无法追回，同一版本路径不能换包。发布前后应在桌面交接记录真实平台、摘要和未测项目。

若需撤回整个入口，先核对当前站点和备份均与上表一致，复核 `sites-enabled/olume-cloud` 仍指向同一文件。将备份用 `install` 复制成原站点同目录的 root 0644 临时文件，经 `mv -T` 原子恢复，`nginx -t` 通过后才可 `systemctl reload nginx.service`，复核 `/healthz`、TLS、应用进程和原路由。若站点已有其他改动，保留这些改动，仅移除本次 include 并重走校验。原件及新配置副本保留供核验，不要直接重跑首装脚本。
