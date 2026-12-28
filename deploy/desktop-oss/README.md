# 桌面安装包的 OSS 下载服务

检测、公告、下载页及回退用的本地安装包继续由原站点保存。只有符合原站点文件名规则的 DMG 和 EXE 下载路径交给这个服务。服务在本地发布目录逐个校验实际路径与文件类型，使用 ECS RAM 角色临时凭据按 GET 或 HEAD 签发 OSS V4 地址，以 302 返回给下载者。文件本身由 OSS 传输。

## 来源和构建

沿用 OLUME 自有 olume-update-service 的 550bd73 版 src/oss-download.js、src/ecs-ram-role.js 与 test/security.test.js。保留 IMDSv2、凭据缓存、重试与原有有效期范围，增加角色发现、HEAD 方法、Node 22 入口和独立上传验证。文件名规则来自相邻的 [Nginx 配置](../alicloud/nginx-desktop-updates.conf)。ali-oss 6.23.0 使用 MIT 许可，归档带上 SDK 和各依赖的许可文件。

构建机将 olume-update-service 5935dc4 放在云仓旁边，或设置 OLUME_UPDATE_SOURCE 指向该目录。需有已安装的依赖。打包脚本离线检查 package.json、bun.lock 摘要，逐包核对锁定版本，将 Node 22 测试通过的代码和纯 JS 依赖归档。部署机解压后无需安装依赖。

```sh
bash deploy/desktop-oss/package.sh /绝对路径/desktop-oss.tgz
```

## 使用

- ECS 实例角色仅对 olume-update 桶的 olume-next/desktop/* 需要 oss:GetObject 和 oss:PutObject。默认区为 oss-cn-shenzhen。可设 OSS_BUCKET 和 OSS_REGION。默认通过 IMDSv2 查角色，亦可指定 OSS_ECS_RAM_ROLE。请保持元数据服务直连，关闭 SDK 调试日志，不记录重定向的 Location、凭据或签名。签发有效期默认 120 秒，可用 DOWNLOAD_URL_TTL_SECONDS 在 60 至 600 间调整。
- 由非 root 的 Linux 用户在同一发布机执行上传。上传前核对原件 SHA-256。只有对象 HEAD 明确返回 404 才尝试写入，写入要求禁止覆盖。已存在的对象仅校验。两条路径都必须完成内网流式回读、摘要、大小、附件响应头和首字节 Range 校验。失败不自动删改已上传的对象。
- 发布锁为本机 Linux 抽象 Unix 套接字。所有上传均须走同一发布机的这一入口。阿里云[PutObject 文档](https://help.aliyun.com/zh/oss/developer-reference/putobject/)说明，已开启或暂停版本控制的桶不执行禁止覆盖请求头。该锁无法协调通过其他机器、命名空间或控制台并发写同一键。单次 PutObject 上限为 5 GB。
- 上传和回读成功后再发布原站点的安装包、检测清单和公告。服务仅监听 127.0.0.1 的 8797 端口。/healthz 仅表示进程可应答，正式验收还须分别验证已有安装包 GET 与 HEAD、跟随跳转后的 Range、附件响应头和摘要。保持本地原件便于切回原 Nginx 直出路径。

```sh
node server.cjs upload /绝对路径/安装包.dmg desktop/0.0.67-darwin-arm64/olume-next-0.0.67-darwin-arm64.dmg "$SHA256"
node server.cjs serve
```

离线用例仅使用合成临时身份、本地文件和回环服务器。未使用真实实例角色或对 OSS 执行真实写入。

## 深圳运行与恢复

2026-12-28 已按下列方式启用。实际文件、验收结果和历史配置见[部署记录](../../docs/desktop-updates-2026-12-27.md#oss-下载切换)。

1. 在同一台发行机上用专用 SSH 身份上传归档、[服务单元](olume-desktop-oss.service)、[切换工具](../alicloud/desktop-download-oss.py) 和同目录的两份 `nginx-desktop-updates*.conf`。在 root 管理的私有目录校验原始 SHA-256。解包至 `/opt/olume-desktop-oss/<归档摘要前12位>`，目录与代码由 root 管理，服务用户只读。用 `current` 符号链接选择该版本。以 0755 建立 root 管理的 `/etc/olume-desktop-oss`，开关由切换工具维护。
2. 装入 systemd 单元，验证后启用。签名进程使用独立动态用户，只可访问回环与实例元数据地址。ali-oss 初始化读取网卡信息需要 AF_NETLINK。单独启动后确认 8797 仅监听本机。此时公网仍走原路径。
3. 用 olume-admin 和 `/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node` 执行上面的 upload 命令，逐个迁入所有已发布文件，摘要取自已验收的发行记录。只对当前版本及其历史原件授权。新发行通过桌面仓的 `pnpm release:channel` 自动上传。
4. 用已授权的管理入口进入受保护的部署目录。先执行 `/usr/bin/python3 -IB desktop-download-oss.py check` 检查当前模式。确认原件与对象均已核验后执行 `apply`。工具持有管理锁和四个平台的发布锁，逐件直连签发器验证 HEAD 与 Range，原子替换下载片段，执行 Nginx 配置检查和平滑重载，复验后才写入开关。再次执行 `check` 并从外网完整下载、比对 SHA-256。
5. 生效后如有异常，用相同入口执行 `/usr/bin/python3 -IB desktop-download-oss.py rollback`，再执行 `check`。这一步只恢复静态下载，保留 OSS 文件和版本记录。恢复后确认原路径 HEAD 为 200、Range 为 206。不要单独改开关。若在回退期间又发了新包，恢复 OSS 前先补传和核验新增原件。已签发的地址到期前仍可能使用。

签名进程异常退出由 systemd 拉起。若 OSS 或实例角色持续异常，需执行上述回退，避免自动将大文件流量倒回业务主机。挂载角色的权限按 ECS 实例生效，服务单元的出站限制不等同于给每个进程分配不同角色。不要给该角色追加旧版目录或桶级管理权限。
