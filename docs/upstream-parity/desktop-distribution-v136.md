# 下一代 OLUME 国内 macOS 分发准备与撤回

检查基线为 Cindy `v0.1.136 @7227e8311a2d782f399323b21483c072fb1353b8`，Apache-2.0，LICENSE Git blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。从官方仓库取得清单、更新服务、preload 和打包逻辑的固定源码，并逐一核对 Git blob。OLUMENext 验收基线为 `f0036d4533ac677dee5558809dbca6d4ce9724fe`。 [官方固定源码](https://github.com/makecindy/cindy/tree/7227e8311a2d782f399323b21483c072fb1353b8/apps/desktop) · [许可证](https://github.com/makecindy/cindy/blob/7227e8311a2d782f399323b21483c072fb1353b8/LICENSE)

| 行为 | 上游来源与本仓入口 | 实施状态 |
| --- | --- | --- |
| 分区与通道名称、安装器与热更对象 | `manifestService.ts` 的 `manifest-darwin-arm64[-beta/-canary].json` 与 `app.{version,installer,hotfix}`。`ci/package-lib.mjs` 定义包名和 `build-info.json`。 | `adapted-port`。由 `ci/local-desktop-release.mjs` 从本机正式制品生成既有协议，写入版本化目录。 |
| 制品身份、发布和撤回 | `package-desktop.mjs` 与 `ci/lib.mjs` 已有签名公证流程。固定源码的发布侧交给独立构建仓消费 `build-info.json`。 | `adapted-port`。本机工具验证产品、地区、平台、源码、大小、摘要、Apple Team、公证、Gatekeeper 及 DMG/ZIP 的相同签名应用。发行清单按预期当前版本和同文件系统原子替换。撤回选择已暂存的前一版，保留已发不可变字节。 |
| 原生下载、热更替换与已安装版本比较 | `updateService.ts`、`updateScriptMacOS.ts`、`updateVersionPolicy.ts`；macOS shell 生成器与上游 blob `335cb4dd4982fe170fd7d4f6e066f7c2e2bf6c3e` 一致。 | `direct-port` 路径实测。当前 ARM64 使用既有下载和签名制品。更新后收到较旧清单会拒绝降级。 |
| 启动查更、已暂存撤回和失败恢复 | 两仓 `preload.ts` 的 `checkAppUpdate` 都保留启动跳过。`updateService.ts` 对已 ready 的进程重新检查时，可丢弃清单已撤回的补丁。 | `direct-port`。同一实际 0.0.39 进程在线轮询时验证撤回，删除下载的 0.0.40 ZIP 和补丁记录。手动「检查更新」在 ready 时返回当前状态。在线撤回只有在客户端观察到新清单后才生效，不能立即阻止旧补丁的手动应用。Mac 替换执行器仍先移除旧 bundle 再移动新 bundle，移动失败需要保留安装包人工恢复。 |
| Apple Silicon 上 Rosetta x64 向原生 arm64 升级 | v136 `fetchAppUpdateManifest` 在适用条件下读 ARM64 清单，以版本和通道代次选择目标，并传递 `targetArch` 给安装状态。 | `not-started`。本批实际包对为原生 ARM64。Rosetta、Windows 和 Linux 的制品和更新验收独立进行。 |

## 本地分发操作

```sh
node apps/desktop/scripts/ci/local-desktop-release.mjs stage \
  --root "$release_root" --build-info "$bundle_build_info" --team-id "$apple_team_id"
node apps/desktop/scripts/ci/local-desktop-release.mjs promote \
  --root "$release_root" --version 0.0.39 --expect-current none
node apps/desktop/scripts/ci/local-desktop-release.mjs withdraw \
  --root "$release_root" --version 0.0.39 --expect-current 0.0.40
```

`stage` 需要实际版的 DMG 与热更 ZIP 同放在构建元数据目录。`promote` 或 `withdraw` 可传 `--channel release|beta|canary`，默认 `release`。撤回需要当前版本和已验证的回退版本。此目录是发布操作者受控的暂存区，清单旁没有服务器管理配置或密钥。对外静态路由只需发行对象和对应通道清单，清单短缓存，版本化对象长缓存，先放对象再原子切换清单。

正式产品的 `cdnBaseUrl` 目前为空。回环验收使用客户程序既有 `XDT_CDN_BASE_URL` 进程级覆盖。对外启用仍需独立、正式 OLUME HTTPS 路径以对应静态目录，核对版本化对象的摘要、TLS、缓存和渠道访问，再用填写该自有地址的签名公证包实测。初次分发通过安装包进入指定渠道。现有 `0.0.39` 和本批 `0.0.40` 不会自行发现未填写的 CDN。服务端和旧版资源未参与本批操作。

## 证据

- 已公证 `0.0.39` 重新过真实制品门禁后进入本地分发目录。从同一回环 HTTP 全量下载 531,743,820 字节的安装 DMG 和 488,081,811 字节的热更 ZIP，分别匹配原发布摘要 `67bca10b…9f3c`、`30992e4e…dd43`。
- `f0036d…` 的 `0.0.40` 在隔离源码目录构建并用 Developer ID 签名，系统默认钥匙串启动烟测通过。该版本仅供本机更新演练，未公证。用现有签名公证 `0.0.39` 真实桌面进程从本机清单下载 `0.0.40`，客户端落盘 ZIP 为 488,082,302 字节，SHA-256 `3c1e33456dbc985908912ebeee8a8b2f50b37c9318f2345d802604dbec6d6239`，补丁记录与文件匹配。
- 从真实下载副本运行未改的 macOS 更新脚本，用测试 `open` 包装器把新进程限定在临时安装副本和独立配置目录。实际替换到签名 `0.0.40` 并验证新进程、可执行文件、版本、签名、更新锁与临时 ZIP 清理。真实新进程读取回环 `0.0.39` 清单后记录 `Skipping app downgrade from 0.0.40 to 0.0.39`。实际 GUI 的系统 LaunchServices 重启路径、旧版本数据向后恢复仍待验证。
- 随后在未应用补丁的另一实际 `0.0.39` 进程验证了在线撤回。2026-11-16 00:05:02（北京时间）轮询读到回退的 `0.0.39`，日志显示 `ready=0.0.40` 后丢弃补丁。本机确认 ZIP 与 `patch-info.json` 已删除，临时安装仍是 `0.0.39`。首轮临时路径超过 Unix socket 长度，第二轮触发移入系统 Applications 的提示。最终演练使用短路径下的 `Applications` 子目录，并禁止写系统 Applications 和真实用户目录。
- 正式制品暂存实测拒绝错误的 Apple Team 和未公证的 `0.0.40` 元数据，失败路径未写版本目录或活动清单。原生请求、轮询、补丁撤回及系统替换日志已集中保存到同一审计目录的 `runtime-evidence/`。
- `local-desktop-release.test.mjs` 2 项通过。桌面 `manifestService`、`updateService`、`updateScriptMacOS` 共 128 项通过。`pnpm --filter desktop typecheck` 和差异检查通过。详细本机证据保存在 `.codex-audit/local-desktop-release.5laPW8iI/`。
