# 桌面安装包与更新日志

## 范围

仅用于 OLUME 新桌面产品的正式分发。维护者授权本次打开独立更新通道。首次用浏览器下载安装，0.0.67 起从「设置 → 关于」检查。主窗口发现更新时按版本提醒，用户自行下载安装。新通道不会安装补丁、退出工作台或改写旧版更新源。原 Agent、组件和插件更新仍走各自原路径。

国内版从 `https://c.olume.cn/desktop-updates/` 读取同一系统和架构的清单。服务器静态提供安装包、页面和公告，独立于登录与 BOT 应用。云仓 [部署记录](https://github.com/horacejett/olume-next/blob/d29b95e068e7fa8d188b60d3a8017f56c903c934/docs/desktop-updates-2026-12-27.md)。回退时只撤回本平台的清单、页面及索引，保留历史安装包和日志。已安装的应用不会被自动降级。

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

每次只读写一个平台。命令自动选择匹配的日志并生成下载页，校验签名和摘要，保留历史公告、校验远端上一份清单，分平台加锁切换并从 HTTPS 完整回读。首发可以一并补齐更早的日志。更新时保留仓库里同平台的历史日志。客户端只读取同一系统和架构的清单，不发放热更 ZIP。

- 若上传或切换前失败，查明原因后换空目录重试。若其他发布者已更新同平台，先比对新清单，不覆盖相同版本。
- 若切换时出错，安装脚本恢复本平台三份可变文件。若公网校验出错，先检查线上实际版本和 SHA-256，不重复提交。备份位于输出中的 `backup=` 目录。人工回退要先取得该平台锁，确认线上仍是本次版本，按照清单、索引、下载页的顺序将备份原子放回原路径。首次发布没有旧指针时仅撤下这三项。回退后复查公网及其他平台。
- 发版记录应明确区分已通过真实安装包验证的系统和仅用测试数据验证的系统。新版本完成全部公网验收后，将实际链接、提交、回执及摘要写入本页。

## 验收记录

- 0.0.66 已于 12 月 26 日交付。App 与 DMG 均通过公证，DMG 回执 `c4789c49-ed25-4d36-a530-26cdaa40a7c4`。首次切换需手动安装。升级前请完整备份，旧程序不得直接打开升级后的数据。
- 0.0.67 独立通道已通过 Electron 网络空通道检查、单元测试及类型检查。上一版实际 DMG 已用于本机暂存演练，未对外发布旧包。Windows 安装与升级未实测。

## Windows 0.0.67 构建修复

从 `4633910e60` 打包时，Forge 分别构建远程桌面的两个 Rust 项目。`windows-host/src/capture.rs` 引用了 `windows-input/src/desktop.rs`，使用后者的锁屏接口时必须在自己的清单中启用 `Win32_System_Shutdown`。已原样采用 [上游补丁 ce719f7c50](https://github.com/makecindy/cindy/commit/ce719f7c509d5a37fdd0a058f4f7af79e519e858)，不改锁屏行为和依赖版本。

在 Mac 使用 Rust 1.100.1 和 Windows MSVC 目标，旧清单复现 E0432。修复后分别在两个目录执行 `cargo check --release --locked --target x86_64-pc-windows-msvc` 均通过。后续涉及共享 Rust 源文件的迁移，要对每一个引用它的 crate 独立执行这项检查。原生链接、EXE 打包和签名由维护者的 Windows 环境完成。发布之前核对 Windows 公告日期和实测结果，不能使用 Mac 的公证和版本代替。
