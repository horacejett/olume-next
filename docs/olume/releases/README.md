# 桌面安装包与更新日志

## 范围

仅用于 OLUME 新桌面产品的正式分发。维护者授权本次打开独立更新通道。首次用浏览器下载安装，0.0.67 起从「设置 → 关于」检查。主窗口发现更新时按版本提醒，用户自行下载安装。新通道不会安装补丁、退出工作台或改写旧版更新源。原 Agent、组件和插件更新仍走各自原路径。

国内版从 `https://c.olume.cn/desktop-updates/` 读取同一系统和架构的清单。原站静态提供页面和公告。安装包原链接跳转到深圳私有 OSS，下载流量由 OSS 承担，独立于登录与 BOT 应用。云仓 [部署记录](https://github.com/horacejett/olume-next/blob/27bb45df8599e38656734bf56b2877760d8003f8/docs/desktop-updates-2026-12-27.md#oss-下载切换)。回退时只撤回本平台的清单、页面及索引，保留历史安装包和日志。已安装的应用不会被自动降级。

## 旧版通用客户端与新通道的边界

2026-12-28 只读核对旧版 OLume 的 main 分支 ac41af3ca 和独立 olume-update-service 的 5935dc4。以下是旧版代码和部署模板约定，本次没有访问两站的受保护接口。

- 旧版通用客户端登录后约 2 秒检查一次，随后每 4 小时检查。主进程按登录地区选择 api.olume.cn 或 api.olume.ai，使用设备令牌获取 `GET /desktop-updates/v1/releases?platform=…&arch=…`。可用性按系统与架构判断。版本目录默认缓存 30 分钟。入口见旧桌面仓的 `apps/electron/src/main/lib/updater/auto-updater.ts` 和 `apps/electron/src/main/lib/github-release-service.ts`。
- 旧服务由 Caddy 转发给独立更新服务。服务读取版本元数据与更新日志，向所配账户校验接口验证登录。用户点击下载后，客户端向 `POST /desktop-updates/v1/download` 提交版本、系统与架构，浏览器通过私有 OSS 的 V4 签名地址下载。链接默认 120 秒内可发起下载。见旧更新服务的 `src/server.js`、`src/olume-auth.js` 和 `src/oss-download.js`。
- 新版国内通用包从 0.0.67 开始使用独立的公开静态清单。第一次进入主窗口会检查，同一版本去重提醒，另可手动检查。用户点击固定链接时，独立签发服务返回 302，浏览器直接从 OSS 下载。GET 和 HEAD 分别签发，临时地址默认 120 秒内有效。重试时重新访问原链接。两代都由用户决定下载与安装。不要将旧版地址改指新站，两代清单和鉴权方式不同。

12 月 28 日切换前回读四个平台清单，仅 darwin-arm64 提供 0.0.67。页面和更新日志匹配该版本，DMG 响应的长度与清单中的 656,300,579 字节一致，首段 512 字节返回 206。此次只做分段检查，完整下载结果见下方首发记录。

## OSS 下载验收

北京时间 2026-12-28 10:40:29 已切换，保留 0.0.67 已公证原包。无需重新安装，新旧书签均可用。国内版仅 darwin-arm64 发布，另三个清单仍返回 404。未重打包或执行 Windows 安装。独立云提交 `27bb45df85`，客户端安装后运行的代码未改动。

- 版本清单、公告索引、0.0.67 公告和页面的 SHA-256 与切换前一致。公开 DMG 地址响应 302，正文长度为 0。跟随一次跳转，指定 OSS 对象返回 200、附件头及 656,300,579 字节。发行器完整回读验证下方首发 SHA-256。WebKit 和 Chromium 分别从下载页点击「下载 Mac 版」，收到 OSS 下载事件和正确文件名后取消。两项检查分别验证完整性与点击行为。
- 公网 Range 在 1 MiB 偏移起读取 32 MiB，返回 206。同期清单、公告索引、健康检查及下载页用时 41、124、128、250 毫秒。单次抽样不代表容量或延时承诺。
- 当前 DOM 和版本清单仍引用本站永久地址。不得保存临时签名或跨平台复用。桌面版 typecheck 和 23 项发行测试通过。Windows 仅用模拟包验证上传、签名跳转和摘要错误处理。云端验证、回退及与旧版管理工具的兼容条件见上方部署记录。

## 每次发行

1. 每个系统和架构独立维护版本，分别使用 `darwin-arm64`、`darwin-x64`、`win32-x64`。Windows ARM64 暂无正式构建。不得用另一个平台的版本、包或公告补位。
2. 在本目录的对应平台下编写 `<版本>.json`，使用用户能看到的正式文案并更新根 CHANGELOG。核对上游正式标签和目标范围，完成实测与类型检查后冻结提交。打包时显式指定该平台版本。
3. 校验本次 build-info、产品、签名、架构、版本、摘要和公告。Mac 验证公证票据、Gatekeeper、只读挂载和包内代码身份，Windows 在构建机校验 Authenticode 和指定发行证书。按当前平台准备安装包、页面和日志，最后切换对应清单。未通过时保持当前通道不变。
4. 验证公网清单、日志、实际下载内容和其他平台清单未变化。将版本、签名、摘要、验收与回退位置写入交接记录后才算发布。

## 发布命令

在发行仓库根目录运行 `pnpm release:channel`。先提交对应平台的中文日志和源码，再从冻结提交生成正式构建。以打包时显式指定的版本和生成的 `build-info.json` 为准。仓库根目录的工具版本、另一系统的最新版本都不代表本次发行版本。

Mac 示例使用当前签名团队和受信任的 SSH 配置。Windows 示例在已配置发行身份的 Windows 构建机执行，`$env:OLUME_SIGNER_THUMBPRINT` 是预先确认的发行证书指纹。两条命令各自独立，暂存目录须尚不存在。省略 `--publish` 可验证并预览，不会上传。SSH 既可使用本机配置也可显式传 `--identity <本机密钥路径>`，私钥和凭据不得入库。

```sh
pnpm release:channel --root "$TMPDIR/olume-$VERSION-darwin-arm64" \
  --build-info "apps/desktop/release/artifacts/cn/$VERSION/darwin-arm64/build-info.json" \
  --team-id "$APPLE_TEAM_ID" --publish
```

```powershell
pnpm release:channel --root "$env:TEMP/olume-$Version-win32-x64" --build-info "apps/desktop/release/artifacts/cn/$Version/win32-x64/build-info.json" --windows-thumbprint "$env:OLUME_SIGNER_THUMBPRINT" --publish
```

使用已支持 OSS 的发行工具，不能从旧版发行脚本直接提交。桌面发行机仍通过 SSH 将制品暂存到深圳，服务器读取 `/etc/olume-desktop-oss/enabled`，在平台锁内将包上传至 `olume-update/olume-next/desktop/`。只有内网完整回读、SHA-256、长度、分段响应核验通过，才放置本地回退原件。签发探测失败时不更新公告、页面和清单。公网验收仅允许安装包单次跳转到指定 OSS 的同名对象。上传与回读使用同一 ECS 角色，客户端无需 OSS 密钥。

每次只读写一个平台。命令自动选择匹配的日志并生成下载页，校验签名和摘要，保留历史公告、校验远端上一份清单，分平台加锁切换并从 HTTPS 完整回读。首发可以一并补齐更早的日志。更新时保留仓库里同平台的历史日志。客户端只读取同一系统和架构的清单，不发放热更 ZIP。

- 若上传或切换前失败，查明原因后换空目录重试。若其他发布者已更新同平台，先比对新清单，不覆盖相同版本。
- 若切换时出错，安装脚本恢复本平台三份可变文件。若公网校验出错，先检查线上实际版本和 SHA-256，不重复提交。备份位于输出中的 `backup=` 目录。人工回退要先取得该平台锁，确认线上仍是本次版本，按照清单、索引、下载页的顺序将备份原子放回原路径。首次发布没有旧指针时仅撤下这三项。回退后复查公网及其他平台。
- 发版记录应明确区分已通过真实安装包验证的系统和仅用测试数据验证的系统。新版本完成全部公网验收后，将实际链接、提交、回执及摘要写入本页。

## 验收记录

- 0.0.66 已于 12 月 26 日交付。App 与 DMG 均通过公证，DMG 回执 `c4789c49-ed25-4d36-a530-26cdaa40a7c4`。首次切换需手动安装。升级前请完整备份，旧程序不得直接打开升级后的数据。
- 0.0.67 国内 Mac Apple 芯片版于 2026-12-27 12:19（北京时间）发布。[下载页和版本日志](https://c.olume.cn/desktop-updates/darwin-arm64.html) · [DMG](https://c.olume.cn/desktop-updates/desktop/0.0.67-darwin-arm64/olume-next-0.0.67-darwin-arm64.dmg) · [平台清单](https://c.olume.cn/desktop-updates/manifest-darwin-arm64.json)。0.0.66 及更早版本先用浏览器手动安装一次。历史日志不表示旧安装包也已上架。

### Mac 0.0.67 实际交付

| 核验项 | 结果 |
| --- | --- |
| 软件来源 | 应用冻结提交 `00c4d15a3f0afc13faa2968c3f5d4a3cfbe26e79`，用 `4633910e60` 的发行工具发布。后续构建脚本和 Windows 专项不改变这份 DMG。 |
| Apple | App `c3fadc5f-8ad6-44d6-8215-13f177e5bbd0`，DMG `18df6446-21b0-4c11-974a-68b5b08903ff`，两者均为 Accepted，装订及 Gatekeeper 复核通过。 |
| 公网文件 | 656,300,579 字节。SHA-256 为 `7f1f758ef2613ebc03ef42ba97d5b5a5b32455baefba4ef0e4e1d7de9d10d6b6`。公网完整下载与本机逐字节一致，校验下载页、清单、两版公告、索引与 DMG 的全部六份摘要。 |
| 应用实测 | 在 Mac 上只读挂载公网 DMG，在隔离目录启动签名应用，检查全新安装数据、0.0.65 合成库升级和重开。137 个 SQL 文件与 49 个脚本匹配。测试任务、HTML 消息和暂停的定时任务保留，重开未重复迁移，备份副本恢复到原版本。未覆盖用户应用或触碰真实资料。 |
| 通道实测 | Electron 使用本次通道代码访问线上清单及两版公告，Apple 芯片为当前版，模拟较低版本时可更新。Intel Mac、Windows x64 和 ARM64 清单均为空。WebKit 和 Chromium 的 375 与 1120 像素视口、键盘展开历史及两种引擎的真实下载动作通过。未在实体 iPhone 上验收。 |
| 发布及回退 | 首发备份目录 `/srv/olume-desktop-updates/backups/darwin-arm64/lRUjnxTVdY`，切换前该平台无清单、索引及页面。Ubuntu 合成目录演练了并发过期提交拒绝、切换中断恢复和重试，Windows 原清单未改变。 |
| 验收范围 | 桌面与 Host 类型检查通过，主进程相关 185 项、渲染端 142 项、打包相关 44 项和通道相关 10 项测试通过。五种语言、两种主题共 40 组更新入口截图检查。Windows 构建、签名与实机安装另行记录。 |

首次 DMG 分片上传中断，复用已公证的应用重新封装并通过直传取得上述有效回执。没有发布中断的安装包或热更 ZIP。后续构建工具在明确收到上传中断且无审核回执时切换线路一次。首次上线后公网回读遇到连接关闭，单独重做校验成功。后续只重试断开的 GET 一次，不重做远程提交。

### 12 月 27 日静态服务的并发下载记录

以下为迁入 OSS 前的历史对照。4 MiB/s 限速仅适用于回退后的静态下载。

首次完整下载期间，同一测试网络上的 Electron 清单检查和浏览器访问出现超时，单独请求正常。并发下载 32 MiB 时清单最慢 3.61 秒、健康检查最慢 5.03 秒。只对静态安装包采用每个请求 4 MiB/s 的发送速率，清单、日志、页面与登录等业务保持原配置。没有限制包大小、用户数或并发数。云端变更及回退命令见[部署记录](https://github.com/horacejett/olume-next/blob/9bbabde3b882424a289bf9e454b2c49bdf7ab32f/docs/desktop-updates-2026-12-27.md#安装包限速)。

公网复测同样的 32 MiB 区间，HTTP 206，用时 8.19 秒，逐字节比对通过。四次清单检查最慢 0.98 秒、四次健康检查最慢 1.33 秒。最终发行工具完整回读六份文件用时 156.73 秒，SHA-256 全部一致。在完整下载期间再次执行 Electron 通道查询和 WebKit、Chromium 打开页面及下载操作，全部通过。上述为单条外网线路的结果，尚未做多用户容量压测。

## Windows 0.0.67 构建修复

从 `4633910e60` 打包时，Forge 分别构建远程桌面的两个 Rust 项目。`windows-host/src/capture.rs` 引用了 `windows-input/src/desktop.rs`，使用后者的锁屏接口时必须在自己的清单中启用 `Win32_System_Shutdown`。已原样采用 [上游补丁 ce719f7c50](https://github.com/makecindy/cindy/commit/ce719f7c509d5a37fdd0a058f4f7af79e519e858)，不改锁屏行为和依赖版本。

在 Mac 使用 Rust 1.100.1 和 Windows MSVC 目标，旧清单复现 E0432。修复后分别在两个目录执行 `cargo check --release --locked --target x86_64-pc-windows-msvc` 均通过。后续涉及共享 Rust 源文件的迁移，要对每一个引用它的 crate 独立执行这项检查。原生链接、EXE 打包和签名由维护者的 Windows 环境完成。发布之前核对 Windows 公告日期和实测结果，不能使用 Mac 的公证和版本代替。

Windows 提交 `9ff140e3c9` 只修复编译清单并准备对应日志，不替代维护者的本地发行签名配置。另查出主程序与更新器的 ICO 缺少 24 像素尺寸，PNG 使用了带透明边距的 1024 像素母图。待按[更新器规则](../../dev-rules/cindy-updater.md)确认后，使用已有脚本同步生成 Windows 专用图标并在 Windows 验证任务栏和托盘。不得为通过测试降低图标要求。
