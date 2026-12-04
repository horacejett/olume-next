# 2026-12-04 移动 H5 原声消息与国内登录故障

## 原声消息实现

维护者确认以按住录音、松手发送为主，滑出取消，点击录音作为备用。H5 保留 MediaRecorder 原声字节，最长 120 秒、8 MiB。移动端用授权会话查询新桌面的原声附件能力，网关先后核对设备、账号、会话清空代次和能力，再经现有中转及持久队列投递。消息记录引用桌面会话媒体库内的原件，手机与桌面均可点播。旧桌面缺少此能力字段。交付沿现有普通文件附件路径，未启用转写或模型原生听音。

复核上游正式 v0.1.155，commit `9e17d5bb9f61e85b27a743747276e4b1ffdcc319`，Apache-2.0 LICENSE blob `d645695673349e3947e8e5ae42332d0ac3164cd7`。原移动输入连接原生语音与转写。候选沿用固定 v0.1.130 的 Expo Web 会话、媒体播放器和已有附件合同，网页原声录制由浏览器提供。 [上游正式发行](https://github.com/makecindy/cindy/releases/tag/v0.1.155) · [移动端合同](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#h5-原声消息候选)

- Desktop 完整类型检查、265 项定向测试通过。四段实际编码的 WAV、Ogg/Opus、WebM/Opus 和碎片 MP4/AAC 通过桌面格式校验，两段视频误标被拒。远程授权及普通文件历史兼容回归通过。
- 移动 typecheck、38 项本地全量测试、Expo Web 导出与品牌守卫通过。使用合成录音在 Chromium 验证触屏、键鼠、迟到授权取消和发送原字节。网关测试覆盖并发去重、桌面回执恢复、拒绝旧桌面和上传时撤权。手机视口 WebKit 的 MediaRecorder 实际编码合成音轨为 5,313 字节 MP4，播放进度推进；同一份字节通过 H5 入口和桌面容器校验。
- 原声上传单独使用 11 MiB 请求预算，其余移动请求继续限制 16 KiB。Ubuntu 隔离验证覆盖声明大小、分块请求和会话来源。

## 0.0.56 重连误判与移动插件入口

维护者确认已运行 0.0.56，H5 仍提示更新，重载插件也始终失败。原交付用合成桌面直接声明支持录音，遗漏了桌面重连时的设备目录恢复。实际云发布 `c15965f777` 的 HELLO、实时 presence 和 REST 均保留 `web`。已在线网页的历史 presence 不会回放给晚接入的桌面。0.0.56 的目录白名单漏掉了网页，已授权 H5 在该顺序返回 `supportsOriginalAudioAttachments: false`。

- 桌面 0.0.57 将 `web` 纳入目录恢复，保持桌面、原生手机和网页各自的呈现逻辑。已授权自有任务以原判据收录音；远控撤权、账户隔离和共享任务限制继续由已有检查执行。263 项定向回归、桌面类型检查，以及真实 OLUME 云中继回环中 0.0.56/0.0.57 的两种接入顺序通过。
- H5 0.1.25 只有能力字段缺失才提示更新，明确不可用时给出会话状态，回到前台重新协商。0.1.24 插件重载重复触发 `ghosts:composer-list`，真实 Expo 页面两次收到 403。0.1.25 收起首页和会话插件管理入口、旧直达路径回首页。电脑上已启用的插件由任务继续调用。0.1.25 类型检查、38 项回归、正式构建品牌检查与 WebKit 会话验收通过。 [移动源码和发布记录](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#0125-移动会话语音与插件入口)

### 0.0.57 桌面签名与 H5 上线

- `m.olume.cn` 已于 17:07:35 切换 H5 0.1.25 `1cdfc9464429`。公网首页、启动文件、会话直达、登录回跳与语音上传鉴权复核通过，保留 0.1.24 回退。 [公网记录](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#正式移动入口)
- 国内 Apple 芯片 0.0.57 独立发行源码 `44cb9bdebf99a3179a0493e0e4fff9963302aa16`。Apple 公证任务 `496b0e20-49df-42d8-84b5-5b30ad432596` 为 Accepted，DMG 和应用均已装订、通过 Gatekeeper 和只读挂载检查。DMG SHA-256 `42a227d2fbc5ddc37b25a780ae72e0de0524bfd744d79f93f7904e6f23aff7a6`。发布路径 `apps/desktop/release/artifacts/cn/0.0.57/darwin-arm64/olume-next-0.0.57-arm64.dmg`。 [桌面发行源码](https://github.com/horacejett/olume-next/commit/44cb9bdebf99a3179a0493e0e4fff9963302aa16)

## 手机网页正式上线

维护者找不到按钮时，`m.olume.cn` 仍运行 H5 0.1.23，桌面正式 0.0.55 早于原声接收能力。12 月 4 日 15:38:12 启用 `m` 精确音频路由，15:38:55 发布 H5 0.1.24 `017d3fc`。公网首页及三个启动脚本、登录回跳、音频匿名及异源拒绝、其他路径请求上限均通过。旧 H5 与云账户、独立模型保持运行。H5 0.1.23 的回退目录已保留。手机刷新后可能需要重新登录。 [公网和回退记录](https://github.com/horacejett/olume-mobile/blob/main/docs/HTTPS-H5-AUTH.md#正式移动入口) · [上传路由台账](https://github.com/horacejett/olume-next/blob/codex/olume-cloud/docs/PROJECT-STATE.md)

用与公网首页摘要一致的 0.1.24 正式 Expo 构建，在 402 像素手机视口 WebKit 实走合成账号登录、打开完整任务页、已授权设备协商及录音。旧桌面能力时看到「请更新电脑端 OLUME 后发送语音」，新版能力时可按住说话或点击录音。使用合成音轨让 WebKit 实际生成 `audio/mp4`，原声约 3.8 KiB 经真实本机 H5 路由和设备中继输送至合成桌面，收到匹配请求 ID 和「电脑已接收语音」回执。页面未横向溢出。浏览器范围为 WebKit 手机视口及本地合成设备，物理 iPhone 麦克风、实际生产桌面联验另记。

## 桌面 0.0.56 安装包

国内 Apple 芯片 0.0.56 固定源码 `031c3af59b558c3ca92d59508d7ba2e1ce2da5b1`，从已公证的 0.0.55 最小回植原声接收、容器校验和播放。桌面全类型、189 项定向行为及实际编码格式校验通过。新版在已授权的个人活动任务中声明原声附件能力。

签名 DMG 的 Apple 公证任务 `15d41761-7da7-459a-b4d3-40093897e12d` 已通过，零问题。DMG 及内层应用签名、装订、Gatekeeper、只读挂载和必要许可文件已核验。安装包为 `apps/desktop/release/artifacts/cn/0.0.56/darwin-arm64/olume-next-0.0.56-arm64.dmg`，534,331,520 字节，装订后 SHA-256 `7eebbea2fd4b30a937c20a715eccf9923dcb764542cf5ec0fe5a6ad3fb5621b6`。同目录保存热更 ZIP 与 `build-info.json`。0.0.55 原安装包保留，可用于回退。 [固定发行源码](https://github.com/horacejett/olume-next/commit/031c3af59b558c3ca92d59508d7ba2e1ce2da5b1)

用户更新电脑端后，在手机打开 `m.olume.cn`，连接允许同账号远控的电脑，进入已授权的活动 BOT 会话。输入区提供「按住说话」和「点击录音」。按住方式松手发送、滑出取消。此次在独立环境验收，用户在用安装由维护者自行更新。

## PC 生成音频与登录故障

12 月 4 日在本机 Safari 打开国内正式 H5，点击登录跳至 `c.olume.cn`，登录表单前返回 502。启动本机已安装的 OLUME 0.0.53 同样提示暂时无法登录。该版本也早于历史 BOT 音频取件所需的桌面 0.0.55；已从签名的 0.0.55 镜像独立打开桌面，本机原安装保留。

09:51:55，统一云 0.1.45 的 Node.js 进程耗尽 V8 堆内存并异常退出，nginx 与移动 H5 仍在运行。受限入口启动同版本约 0.7 秒后退出。通过阿里云 Cloud Shell 调用云助手读取日志，核对本机 ext4 卷、已退出的旧 PID、五个独占锁及两个无监听的审核 Unix 套接字。将这七个临时文件归档到 `/var/lib/olume-cloud/recovery-20261204-Qidb4s`。10:32:25 由原 `olume` 用户重新运行精确 0.1.45 发布，公网健康 200、正式登录页可达、H5 匿名 session 401。初始复核 cgroup 内存约 130 MiB，上限 1 GiB。按原状态和配置恢复，暂未定位内存增长的来源。旧版生产站点未操作。

Safari 在故障恢复后走正式 OLUME 独立账号和通道账号入口，提交给定凭据后两种方式均返回账户信息校验失败。桌面 0.0.55 已打开目标 BOT，移动登录页已为维护者打开。实际点播等待同账号成功登录，需核对加载成功及播放进度。此前合成播放结果见 [独立验收](bot-history-audio-2026-12-02.md)。
