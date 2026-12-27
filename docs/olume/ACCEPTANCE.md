# 验收与待决策事项

**第一百一十六批**　桌面类型检查、5 套 66 项原生构建相关测试和 plist 校验通过。隔离编译产物均已核验内嵌名称，未申请系统权限。

**第一百一十五批**　桌面 59 套 1977 项和类型检查通过。两套桌面服务实例使用合成账号连接独立 SQLite 服务，再验全员广播、明确点名与确认。

**第一百一十四批**　桌面类型、五语、品牌检查及远程 109 套 2114 项通过。合成 WebRTC 回环验证启用、退出和撤销。未触碰实际桌面输入。

**第一百一十三批**　飞书、钉钉、企微、Telegram、Discord 与共用层 78 套 1303 项通过。没有给在用 IM 发消息。

**第一百一十二批**　远程相关 108 套 2098 项及五语、品牌检查通过。浏览器回环只发送最终中文一次，按设备关闭映射后改发原始按键。

**第一百一十一批**　桌面 61 套 2450 项、跨包和插件 187 项通过。复核提示词和卡片 385 项通过，后者与前两组有交集。桌面类型、术语、翻译和词表检查通过。

**第一百一十批**　108 套 2089 项通过。Chromium 双页回环验证自动切屏、关闭跟随、手动移动和旧连接提示失效。未操作系统真实窗口。

**第一百零九批**　群聊 59 套 1973 项、共享 13 套 191 项，远程启动失败和普通忙碌分开验证。

**第一百零八批**　远控 108 套 2083 项，Chromium 两窗口本机 WebRTC 回环通过，未切用户真实屏幕。

**第一百零七批**　桌面 59 套 1968 项、共享 189 项和两次双实例联调通过。普通成员的按钮、管理员设置和主进程分别验证。

**第一百零六批**　桌面群聊 59 套 1964 项、共享 13 套 189 项，两账号联调启用前拒绝及开启后发出，未操作在线群。

**第一百零五批**　远控 108 套 2072 项、Rust 隔离 13 项和 Windows MSVC 交叉检查通过。未改动真实显示器，未打包 EXE。

**第一百零四批**　远控与设备状态 106 套 2042 项、桌面类型检查通过。新旧端中继本地回环通过。移动网页 0.1.74 公网检查通过，未做实体机远控。

**第一百零三批**　58 套 1893 项桌面、12 套 183 项共享和类型检查通过。两账号联调确认标题、管理权限、限频、跟帖和锁定。

**第一百零二批**　桌面 104 套 1921 项与类型检查通过。Chromium 查看器和采集页在同一租约切换三种线路，模拟源经本地 WebRTC 连续解码。未接实体设备及公网 TURN。

**第一百零一批**　桌面 58 套 1888 项、共享层 12 套 183 项及类型检查通过。双实例对隔离 0.1.61 验证发帖和回复限频、锁定拒绝及解锁后可回复。

**第一百批**　桌面 102 套 1881 项，设备链路 68 套 1816 项，桌面类型检查通过。Chromium 本机回环解码 3 帧、56 个立体声音频包，断开后释放采集。未验证跨网 TURN 和真实 Windows 桌面。

**第九十九批**　桌面 58 组 1,881 项、共享契约 12 组 183 项、类型检查通过。模拟领取和交付验证普通群、话题群均不混入其他主线内容。

**第九十八批**　远控及相邻模块 101 组 1,868 项、桌面类型检查和捕获构建通过。Windows MSVC 目标 Cargo 检查通过，无实体 GPU 试用。

**第九十七批**　桌面 58 组 1,879 项、共享库 11 组 166 项和类型检查通过。实际输入框组件验证发帖等待时仍能回复，管理员不受限。

**第九十六批**　桌面 96 组 1,772 项，设备连接 67 组 1,774 项，类型检查和查看器构建通过。浏览器以模拟屏幕核对拖出与合并，实体多屏待验。

**第九十五批**　桌面 58 组 1,875 项、共享 11 组 166 项及两侧类型检查通过。补齐归档群只读保护后界面 193 项又通过。隔离桌面与 0.1.59 SQLite 服务验证连续跳过和错误执行标识拒绝。

**第九十四批**　桌面 95 组 1,751 项及类型检查通过。拆并窗、关闭子屏、失败回退和旧代次拒绝均为模拟窗口测试，未做实体双机验收。

**第九十三批**　桌面 95 组 1,746 项、类型检查通过。合成屏幕覆盖副屏断开和共享会话下的独立授权。未做实体跨屏操作。

**第九十二批**　桌面远控 95 组 1,743 项、设备协议 67 组 1,773 项及两层类型检查通过。没有双机或实体多屏实测。

**第九十一批**　桌面 49 组 1,658 项、共享 11 组 161 项及桌面类型检查通过。独立双客户端经真实本地 HTTP 和 SQLite 服务验证仅作者可查询、主会话与话题游标相互独立。未在两台实体设备上复验。

**第九十批**　桌面 95 套 1630 项，设备 7 套 127 项和共享查看器 1 项通过。尚未实测 Windows、双机和系统剪贴板。

**第八十九批**　类型检查、47 套 1648 项和共享层 10 套 156 项通过。两套隔离客户端接入本机真实 HTTP 及 SQLite，未操作用户群。

**第八十八批**　93 套 1548 项和类型检查通过。Xvfb 与模拟 GNOME 用例通过，未验证真实双机输入或用户剪贴板。

**第八十七批**　桌面 25 套 1311 项、共享层 10 套 156 项和类型检查通过。尚未实测操作系统通知中心。

**第八十六批**　Xvfb 原生测试和桌面回归通过，未在实际 GNOME 会话操作。H5 线上已核对资源与登录跳转，群操作为隔离双浏览器测试。

**第八十五批**　双账号提醒设置互不影响，群内已读重复上报去重。未向真实账号发送通知。

**第八十四批**　远程桌面与区域截图 86 套 1405 项通过。实机待验系统授权、手动遮屏、切屏和解锁。

**第八十三批**　区域截图回归、独立构建和桌面类型检查通过。未截取用户桌面、未分发应用。

**第八十二批**　138 条迁移检查通过，未升级用户库。双账号入群、一次转让退出、解散隐藏在隔离实例通过。系统级快捷键与真实用户未验。

**第八十批**　桌面两套隔离会话经真实 HTTP 到本地群聊服务，发现并修复撤回请求正文丢失。审核在生产尚未开启。

**第七十九批**　输入框订阅、远程视图关闭和会话切换回归通过。群聊多附件连续预览通过双浏览器回环，H5 正式站仍为 0.1.70。

**第七十八批**　新增 21 个应用快捷键，剩余 9 个涉及面板、导航、静音及系统注册。可信本机用量明细有 SQLite 及 Chromium 证据。群主交接仅通过双浏览器合成账号验证。

**第七十七批**　Host 782 项、跨窗口及任务容量 320 项，Chromium 预览 16 项通过。插件安装、临时 SQLite 存储、工具事件和详情页面已回归。尚未验证真实跨机和第三方插件。

**第七十六批**　已在隔离环境验证运行组件更新、重复检查不再下载、订阅停用和切换账号。正式产品独立安装包通道保持不变。运行组件的下载清单仍需独立提供，未验证公网下载与受管安装。

**第七十五批**　已验证模拟账号切换、两代 Codex 的本机线程压缩、离线随包启动和遮屏多语言页面。未实际锁屏，未在真实双机、Windows 或计费模型上验证。运行组件后台监听和界面设置单独核验。

**第七十四批补验**　冻结 227c4814b5，在隔离工作树执行五套真实 CLI 远程任务验收和报告复读，23 项通过、1 项 Windows 专属跳过。模型服务为本地回环。云端 BOT 同库切换、回退预检及公共目录正式站 6 种组合已核查。

**第七十四批**　上游 14 种启动、切换场景已用桌面控制端和执行端实际传输格式复验，另测加速档与旧设备拒绝。真实双机与独立 Host 中的定时执行仍单列。

**第七十三批**　用户批准凌晨低峰期更新云与移动网页、保留 Windows 手动遮屏、同步修正主程序与更新器图标。Windows 安装及真机验证仍由用户安排。已核验移动网页正式站点匿名路径，登录互发、实际手机播放和真实账号跨设备测试仍单列。

**第七十二批**　[两个版本的 Codex 子进程长会话验证](../upstream-parity/2026-12-26-v206/mainline.md#第七十二批)已通过。仅用临时目录、合成对话及本机 HTTP。尚无付费模型、正式客户端及跨机安装验收。云与 H5 维护窗口、Windows 手动遮屏和更新器图标待确定。

**第七十一批**　[本机模型能力和服务端回归](../upstream-parity/2026-12-26-v206/mainline.md#第七十一批)。两版 Codex 仅运行本机目录发现，未请求推理。待核原生档位和引擎热更新。既有 BOT 连接切换窗口、Windows 遮屏策略和更新器图标仍待确认。

**第七十批**　[新旧目录联测](../upstream-parity/2026-12-26-v206/mainline.md#第七十批)使用 127.0.0.1 真实 HTTP，新版目录的 515 项元数据不表示账户已获 515 个模型权限。独立云切换、真实模型请求与安装验收另计。

**第六十九批**　[模型组、容量与宿主清理回归](../upstream-parity/2026-12-26-v206/mainline.md#第六十九批)。已验离线浏览器和本地目录，未调用付费模型，真实账号、跨设备与安装包待测。

**第六十八批**　[本地实测](../upstream-parity/2026-12-26-v206/mainline.md#第六十八批)包含 Chromium 价格详情和身份提示，合成设备直连、目录失效与撤权，独立 Host 回环。仍需实体设备中转断开和直连到期、真实报价及正式包验收。未部署。

**2026-12-27**　[第六十六、六十七批](../upstream-parity/2026-12-26-v206/mainline.md#第六十六批)已覆盖同题分答、首次编辑保留、连接校验失败和恢复、离席保护状态机。仍需跨实体设备断网和账号切换、实际 Codex 提问和系统遮屏验收。Windows 遮屏策略保持现状，未改更新器图标。正式环境、签名与生产回退未执行。

**2026-12-27**　[第六十四、六十五批](../upstream-parity/2026-12-26-v206/mainline.md#第六十四批) 通过隔离工作簿进程、真实组件交互、共享包及桌面类型检查。未启用系统级离席遮屏、未操作真实 IM、数据库和浏览器资料。

**2026-12-27**　[第六十二、六十三批](../upstream-parity/2026-12-26-v206/mainline.md#第六十二批) 通过桌面类型检查、侧栏交互和 H5 独立回环。未验公网发布、真机、付费模型、安装签名或重启续跑。

**2026-12-27**　[第六十、六十一批](../upstream-parity/2026-12-26-v206/mainline.md#第六十批)覆盖本机 WebSocket、隔离浏览器与 Ubuntu 代理。仍欠真实外部平台、两台实体设备、Windows 主机、实际语音供应商和线上回归。

**2026-12-27**　[第五十七至五十九批](../upstream-parity/2026-12-26-v206/mainline.md#第五十七批)使用独立 Host 子进程、合成 HTTP/WS、内存 SQLite 和一次性云库。仍缺线上 H5、真实双机、供应商和 Windows 验收。

**2026-12-27**　[侧聊、回答、专线和浏览器配方](../upstream-parity/2026-12-26-v206/mainline.md#第五十五批)已做独立验证。未做真实跨端、Discord 和站点执行。云 CLI 完成隔离 Ubuntu 正反向演练及故障拉起，线上保持原版本。H5 0.1.65 仍待切换，早期预备文件不是本版。

## 2026-12-27 远程模型与通道

已检查目录重复请求、登出和撤权、两版 Codex 进程、Telegram 429 退避、图片解析和 Discord 恢复。尚未连接真实消息平台、跨公网协作或验证 Windows。H5 和云端新提交尚未切换线上。[验收详情](../upstream-parity/2026-12-26-v206/mainline.md#第五十三批)

## 2026-12-27 远程委派和日程

[第五十二批](../upstream-parity/2026-12-26-v206/mainline.md#第五十二批)已通过委派重放、真实日程索引、双浏览器和超大帧回环。移动端登录及传输仍为合成，未实测手机、Windows、真实订阅或公网协作。

## 2026-12-27 会话、共享与本机模型

[第四十九至五十一批](../upstream-parity/2026-12-26-v206/mainline.md#第四十九批)通过隔离回归和桌面类型检查。真实企业微信、飞书群授权与撤销，Linux 真机安装、跨公网断线以及运行中用户的升级窗口仍未验收。H5 切换可能要求重新登录，未切换线上。

## 2026-12-27 弱网、传输及 Host

[第四十八批](../upstream-parity/2026-12-26-v206/mainline.md#第四十八批)修复先运行上游样例复现的排队和恢复问题。桌面相关 124 套 2,723 项通过，另有 Agent Net 11 项跳过。独立 Host 311 项通过。跨设备公网和 Windows 安装仍待实测。

## 2026-12-27 自动化和插件回归

[第四十七批](../upstream-parity/2026-12-26-v206/mainline.md#第四十七批)已覆盖排队中断、跨账号重试、预热取消和列表刷新。未连接在用 IM，未激活用户任务。跨电脑执行、Windows 和正式安装包另验。

## 0.0.52 首发桌面与发行门禁

桌面 9 文件 123 项定向（含 TapDB 禁用），身份/文档/端点 23 项、类型、生产源码构建及差异检查通过。四个工作流通过 actionlint，模拟正式 push 和手动 dispatch 各通过 363 文件卫生检查，SQLite 6 项验证通过。正式远端运行与原生安装按独立证据登记。 [源码与证据](iterations/launch-desktop-identity-2026-11-10.md)


## 2026-11-10 上线清单核验

[上线开发清单](LAUNCH-BACKLOG.md) 记录客户端与云远端基线、当前线上版本、正式分支 CI 和发布记录、真实入口与首发放行条件。文档合同 10 项、15 处相关本地链接、13 个连续任务编号及差异空白检查通过。本批仅更新文档，客户端和云版本保持原值。类型、业务与安装验证沿既有专项证据。

## 0.0.31 云服务交付台账（2026-10-31）

服务独立0.1.2 `b16c5c44c`已核实GitHub，相关类型、13文件174项及独立产物smoke通过；干净发布候选50个文件散列复核。范围、完整命令和保留缺口见 [云开发交接](CLOUD-DEVELOPMENT-2026-10-31.md)。客户端本批仅文档/根版本，文档合同10项与diff检查通过；不重复上一产品批次的类型或实机。不代表服务已上线或手机可用。

## 0.0.30 桌面通用修复集成（2026-10-31）

`2437b4212` → `36f1ae24c`，桌面 0.0.15。专项证据：494 项通过、1 项原有 Pi 在线 smoke 跳过，80 个 Chromium 组合通过，完整 desktop typecheck 与两处 Swift typecheck 通过。总控已审查关键资源/原生身份/更新仲裁代码，并查看最终内置模型品牌明暗总览；主线合入后集中执行 `pnpm --filter desktop typecheck` 通过（2026-10-31）；文档合同与 `git diff --check` 通过。完整命令、资产摘要、差异与来源见 [R03 报告](iterations/formal-client-fixes.md)。没有安装/签名/Electron/真实手机验证；源码构建早于最后图标修改，最终图标有组件构建与测试证据，不将旧 bundle 记成最终包。

## 0.0.29 云服务分离与并行接续（2026-10-31）

独立服务树 `codex/olume-cloud@c47b3a077279cf18fec3f968a356e0d94a04d13b` 已核实远端，来源客户端 `53ff7082bd52481f3724e633eee6d7cfb0dac713`，版本 0.1.0。独立安装、服务根与共享包 typecheck、7 文件 / 119 项账户回归通过；具体证据在服务分支 docs/PROJECT-STATE.md。本客户端批次只改统筹文档与根版本，文档合同 10 项及 diff 检查通过，不重复产品测试。新候选仍在开发，未切端点、启动 Electron 或操作旧生产。范围见 [云开发交接](CLOUD-DEVELOPMENT-2026-10-31.md)。

当前状态：**部分完成 / 开发中**，最后更新 2026-10-28。

本文件维护验证证据与待验收范围；工作状态、待决策与下一步统一在 [项目状态与接续](PROJECT-STATE.md) 更新，专项调研是历史证据，不代表对应功能已完成。

## 当前证据

- 私有仓库已创建；源码基线 v0.1.115，commit 见来源文档。
- GitHub LFS 配额不足：当前 5 个资源共不足 1 MB，改为普通 Git 文件，内容不变。
- 原 OLume 开发仓、用户目录、生产通道未修改。
- Node 22.22.3 / pnpm 10.33.2 已准备。依赖严格按锁文件安装（安装时使用宿主兼容 Node 24，后续检查使用锁定 Node 22）。
- 品牌批次：desktop/shared 类型检查通过；原始基线 18 项与适配后 41 项测试通过；i18n 三项检查通过。
- 端点与统计批次：251 项定向测试通过，desktop/shared 类型检查与端点门禁通过。
- 账户批次：服务 34 项、auth-client 131 项、桌面登录/IPC 268 项自动测试通过；相关类型检查及五语门禁通过。
- 账户服务与桌面入口已实现，未部署或真实联调。桌面 29 个生产 Vite 目标和 4 个远程 bundle 已完成源码构建；这不包含 Electron / 原生辅助程序打包、签名或真机验收。
- 桌面收尾：Bot 数据库链路 595 项、品牌/启动 43 项、开发身份脚本 100 项、设置/源码入口 118 项、分发资源/源码查询 184 项、反馈工具 8 项、打包参数 12 项通过。
- 同毫秒 Bot 快照读取旧记录的问题已复现并修复，未改数据库 schema。详细命令与边界见 [构建验证](BUILD-VALIDATION.md)。
- 系统边界收尾：216 项路径/通知/授权/浏览器配置测试通过（6 项 Linux 真实事务测试跳过），43 项版本启动/导出/更新脚本测试通过；Bot 595 项再验证通过。共享技能目录、Linux 安装标记和深链使用自有身份。
- 维护者授权启动后，0.0.5 已在 macOS arm64 独立 `preview` 沙箱打开，启动器返回 `ready`；跳过登录后进入本地工作台，已查看实际窗口截图。此结果仅覆盖启动和首页展示，不代表 Bot 执行或完整功能验收。
- 0.0.6 办公视觉：旧版 30 款头像、10 个内置伙伴模板、个人头像库与三款本地背景已接入；157 项定向测试、类型检查、五语与品牌门禁通过。头像和背景明暗主题 × 五语组件截图已目检。已保存的个人/伙伴头像不覆盖，可在编辑入口主动换图；个人资料云端上传仍未联调。
- 0.0.6 独立 macOS 测试版已重启并返回 `ready`，真实外观设置确认三款背景可见；未更改现有壁纸选择，保留窗口供维护者查看。
- 0.0.7 TapDB 长期禁用：屏蔽桌面启动调用，并固定禁止桌面与移动端统计入口执行 SDK；原实现保留。80 项定向测试、三个相关包的类型检查通过；本轮未重启真机或抓包。规则已进入根 AGENTS。
- 服务迁移、大功能对齐、旧数据迁移的三个源码调研已完成并归档，详见 [专项交接](NEXT-PHASE.md)。大功能调研复现了 326 项定向测试；服务和迁移调研未执行真实服务/用户数据验证。不把历史展示等同于 Agent 续跑，也不提前承诺加密 API Key 可无缝迁移。
- 根文档批次 0.0.8 建立统一状态、决定、工作台账与接续要求；桌面仍为 0.0.7，没有新增产品实现、服务部署或真机验证。

## 0.0.11 三线首批整合（桌面 0.0.8）

三个独立分支从同一基线实施，专项提交已同步 GitHub，总控审查后按 A→C→B 无冲突合入。只更新源码、测试与文档；没有部署、真实用户数据读取/导入或桌面重启。完整命令、源码映射、差异与恢复限制分别见以下报告。

| 专项 | 实际验证 | 仍未完成 |
| --- | --- | --- |
| [账户 HTTP 闭环](iterations/account-offline.md) | 5 文件、52 项通过；服务类型检查通过。13 项使用真实 Node HTTP 桥与本机假网关，包含 SSE 取消后的连接释放、凭据撤销/恢复 | 真实网关、浏览器/桌面登录、独立身份源与部署 |
| [旧数据只读预检](iterations/legacy-preflight.md) | 32 项合成 BDD、独立严格类型检查与格式检查通过；内容/目录/mtime/ctime 不变、路径拒绝、预算和脱敏验证 | IPC/UI、实际导入、凭证迁移、归档与超大历史、原生续跑 |
| [客户端云能力](iterations/cloud-capabilities.md) | 18 文件、526 项通过；heartbeat-client 类型检查与端点守卫通过；覆盖自配模型、owner 切换及 TapDB 禁用回归 | 完整出站审计、真实 WebSocket/Electron/跨设备，资料不可用提示仍为通用错误 |

上述 610 项为互不重叠的本批定向测试，不代表整仓、生产或全部 Bot 端到端通过。macOS 上运行 Node 测试；Windows/Linux 只完成对应源码静态复核，未进行运行/打包验收。code-simplifier 复核保持小范围边界与明确职责，没有扩大架构改造。

总控在集成 checkout 使用 Node 22.22.3 / pnpm 10.33.2 完成：

```sh
pnpm --filter desktop typecheck
pnpm check:dev-docs
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs --update
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs
git diff --check
```

完整桌面类型检查通过；文档合同 10 项通过；卫生门禁 363 个存量基线文件范围通过。自动收紧只删除心跳测试已修复的 `resetModules: 1` 条目，没有增加豁免。变更文档 61 个本地链接检查、版本差异与常见凭据格式扫描通过；人工复核确认新测试仅含合成数据。类型检查只在三线合入后集中运行一次，没有重复执行整仓业务测试或重启 preview。

## 0.0.14 账户身份与恢复（账户服务 0.0.3）

[实施报告](iterations/account-identity.md) 记录固定来源、入口映射、实现差异和操作命令。专项提交 `7997733d` 已核实同步远端并合入 `e329b3f7f`。65/65 定向测试、服务 typecheck、真实 Node CLI 的 check/backup/restore smoke 通过；V1 schema 保持不变。总控复核身份/绑定/迁移/存储及恢复实现；文档合同 10 项、测试卫生门禁（363 个基线文件）及 diff 检查通过，没有重跑无关桌面全量检查。

合成测试覆盖旧会话归属、同名同号不合并、替换绑定、取消/迟到请求、写盘失败恢复、快照会话撤销，以及旧产品 Cookie/Key/额度不被修改。真实网关会话、配额共享、生产卷耐久性与部署尚未验证。桌面显示名、绑定 UI、完整独立登录体系仍待接入或实现。

## 0.0.15 桌面第二轮整合（桌面 0.0.9 / IM 0.0.2）

固定 Cindy 基线仍为 `6e12261af3121a1fc8f56a23481f3b99bb32787c`，旧 OLume 为 `26227bf615c7ec290e6e65731e0e91adb3d358db`；行为/文件/测试映射及 `adapted-port` / `intentional-divergence` 等状态在各专项报告中维护。主线按 D→C→B 串行合入，C 共享资料入口补丁在 B 完成后应用。

| 专项 | 验证与边界 |
| --- | --- |
| [Chat 历史导入](iterations/legacy-import-ui.md) | 51 个合成用例通过（32 预检、17 导入/回执/报告、2 真实宿主执行拒绝）；真实目标 SQLite 事务、FTS 与媒体账本，不启动生产 DB worker。五语双主题 10 场景、设置入口 2 场景及取消/窄窗等通过；总控查看最终具名候选截图。Agent 工具历史、原 SDK 续跑与凭证/调度未导入 |
| [云边界与显示名](iterations/cloud-readiness.md) | 第一阶段 26 文件/830 项、显示名阶段 132 项通过，包含重叠，不相加。云状态 30 场景及显示名 50 场景五语双主题组件验收；27 类网络源码审计，不等于抓包。头像/账单/支付保持关闭 |
| [钉钉文件回传](iterations/dingtalk-files.md) | IM 包 105 项、桌面适配 12 项、IM 类型检查通过；真实生产发送链与假 HTTP 验证。既有收尾套件中品牌断言仍写旧名称，总控改为当前 OLUME 后单例通过（其余 147 项该次未运行）。平台真 Bot 未联调 |

总控集成检查：首次桌面 typecheck 发现 SkillHub 旧 mock 缺少两个新资料能力字段，已补全该文件所有 6 处（其中 5 处此前产生类型错误）；没有弱化类型或产品能力。修正后该文件既有 82 项测试通过（1.51 秒），完整桌面 typecheck 通过。一次修正脚本断言失败没有写入，提前启动的复查仍读到旧文件并失败；最终结果来自修正落盘后的独立复查，不把失败执行计作通过。

```sh
pnpm --filter desktop typecheck
pnpm --filter desktop exec vitest run src/main/skillhub/__tests__/installService.test.ts --maxWorkers=2
pnpm check:dev-docs
pnpm check:endpoints
pnpm check:i18n-glossary
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs
git diff --check
node scripts/check-dco.mjs --base 64966a5bb9a26d65888a37933ccc67a09552dc97 --head HEAD
```

文档合同 10 项、端点、五语术语、测试卫生门禁（363 个存量基线文件）、DCO 及 diff 检查通过，未增加测试豁免；术语表保留既有 18 个 proposed 告警。code-simplifier 复核保持真实入口和持久化复用，只做必要共享胶水与旧测试合同修复。未启动真实桌面、未测试安装包、未连接真实模型/IM/ASR，也未读旧用户副本或修改任何生产服务。Windows/Linux 为源码路径检查，不能称为运行验证。

## 0.0.16 第三轮整合（桌面 0.0.10 / 会议插件 0.1.0）

绑定、会议、配置与发行来源/行为映射仍以固定 Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c`、旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db` 为基线，见各专项报告；实现方式与未完成行为分别标记，不以专项单测代替实际上线。

- [通道绑定](iterations/gateway-binding-ui.md)：专项初版 241 项定向测试、70 项五语双主题绑定场景通过。总控合并两组 i18n namespace 并串行接入 main/preload/设置/类型声明；补丁因 B 已添加的导入入口导致部分上下文不匹配，按同一最小增量手工合并。集成中文双主题默认流程 2/2 通过并查看 overview；这不覆盖完整 SettingsView/真实 Electron。
- A 合同复核发现初版未等待已经发出的 rotate：迟到轮换可撤销绑定后已恢复的新 key，而本地仍为 ok。C 已修复串行边界和实际登录 sid 恢复，避免未知结果永久阻断新的登录。最终范围 18 文件/261 项、核心 81 项及文案 14 项通过（有重叠）；A 复核最终 SHA `1c8e3a8976` 的实现/测试摘要无实质变化，两个问题已关闭。
- [会议音频归档](iterations/meeting-library.md)：新增 15 项行为/唤醒协议/打包测试、1 项真实 HTML 与独立逻辑页的 Chromium 预览通过；插件 JS 的严格 JSDoc typecheck 与 Lint 通过。复现旧会议 5 项、现有寄存/释放 15 项；不将不同范围和重复执行简单累加。五语双主题宽窄窗口 20 张及失败图通过预览检查；真实宿主 zh-TW 仍回退英文。
- 总控在集成目录运行 `pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts plugins/olume-meetings/.tests/package.test.ts --maxWorkers=1`，2/2 通过，0.67 秒；生成 `plugins/olume-meetings/olume-meetings-0.1.0.cindy`。查看中文窄窗深色播放界面。包未安装/发布，原音频、旧用户数据和生产服务均未操作。
- [旧模型配置草稿](iterations/legacy-provider-drafts.md) 已合入 `6021a6f66`：分阶段 143 项、最终新增范围 19 项及原编辑器 3 项通过（有重叠，不相加）；旧协议纯测试 9 项、相关类型检查、术语和最终五语/宽窄/双主题 20 场景通过。复用现有供应商编辑器，未创建活动连接、读取旧密钥或探测模型。
- [发行准备](iterations/release-readiness.md) 已合入 `863948c6f`：355 项通过、6 项 Linux 事务跳过，限定类型/语法/Lint 通过。独立产物名称与 product 已修复；完整 deepLink 测试仍含 29 项旧协议断言，临时适配后有 2 项真实分享缺陷，已派下一轮修复，不能将绿色定向集写成整仓全绿。

总控完整 typecheck 首轮发现测试导入扩展名与 Testing Library 选项不兼容：8 处 `ByRoleOptions.exact` 已删除（字符串 name 本身精确匹配）；尝试仅改 4 个直接 import 后，复查仍暴露账户服务内部 `.ts` 导入。最终保留既有服务源码与跨包测试，**只在桌面 `--noEmit` typecheck 命令允许 TS 扩展名**，不排除测试、不放宽 strict、不改运行期构建配置。相关 2 文件/39 项回归通过；最终完整类型检查结果见下方，前两次失败不计为通过。

总控查看配置草稿中文深色窄窗截图，沿用专项五语/宽窄/双主题证据；绑定中文双主题和会议 Forge/inspect 在集成目录的复验见上文。code-simplifier 复核保留明确的 IPC/服务边界和现有供应商编辑器，只补最小共享注册，不顺带重构。

```sh
pnpm --filter desktop typecheck
pnpm --filter desktop exec vitest run src/main/gateway-binding/__tests__/binding.test.ts src/renderer/components/settings/__tests__/GatewayBindingSection.test.tsx --maxWorkers=2
pnpm check:dev-docs
pnpm check:endpoints
pnpm check:i18n-glossary
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs
git diff --check
node scripts/check-dco.mjs --base 79e378558daaeb957095224093026c56c87e4028 --head HEAD
```

最终完整桌面 typecheck 通过（`0.0.16-desktop-typecheck-verified.log`）；文档合同 10 项、端点、术语、测试卫生门禁（363 个存量基线文件）、DCO 和 diff 检查通过，术语表仍有既有 proposed 提醒。专项分支已精确同步 GitHub，主线随本批 DCO 提交后核验远端。会议插件尚无录音/ASR/总结/大文件；未安装插件、未重启真实桌面、未操作真实数据或生产服务，无真实宿主媒体账本/GC 或跨平台运行证据。

## 0.0.17 调度预演与账号边界（桌面 0.0.11 / 账户 0.0.4 / device-link 0.0.1）

本批已串行整合；上游基线保持 `6e12261af3121a1fc8f56a23481f3b99bb32787c`，旧 OLume 保持 `26227bf615c7ec290e6e65731e0e91adb3d358db`。精确映射、采用方式和失败/修复证据在下列报告，不将合成验证当作真实服务或平台验收。

- [分享深链](iterations/share-deep-links.md)：最终桌面 217 项与共享 36 项通过，上游原始 32 项复现通过；共享包类型检查通过。桌面接收和 providerShareGuest 二次解析接受 OLUME 协议并拒绝旧协议，网页落地页尚未闭环。共享源码仍有 2 条上游既有 ESLint 错误，未伪称该命令通过。
- [Bot 运行链](iterations/bot-runtime-acceptance.md)：生命周期/恢复/配置等 61 项、精选 IPC 14 项通过；新增 7 个独立场景。修复异步读取/事务后切账号及同 ID Promise 混用。总控沿真实 callback 发现第二处：旧 routine resume 在等待后仍通知当前账号运行体；C 用真实服务/监听器与合成 engine 复现，补一处现有 scope 校验，后续 87 项通过（与先前有重叠）。完整 Agent/工具/Electron/IM 仍未验收。
- [暂停调度草稿](iterations/legacy-schedule-drafts.md)：85 项含真实 SQLite/虚拟调度时钟，最终新增范围 15 项复跑；旧纯规则 27 项和 runtime 15 项、新调度时区/月末 60 项通过，重复范围不相加。D 定向复核后修复窗口间隔文案与每候选重复 hash 全文件，2 个回归先红后绿、相关 16 项通过；目标 cron/间隔/窗口/次数语义不降格，仍无执行入口。
- [服务部署预检](iterations/account-rollout-preflight.md)：5 文件/61 项通过，包含 4 个真实 CLI 子命令的合成 smoke；账户包 typecheck 通过。预检仅比较显式配置、检查候选状态，无网络或写入，结果不等于部署授权。实际共享网关额度、反代限流、卷容量与灰度/回退外部条件已逐项列出。

总控在所有本轮修复合入后运行完整 desktop typecheck，一次通过；账户服务及 device-link 类型检查通过。调度最终界面五语 × 双主题 × 宽窄 **20/20**，17.4 秒，已查看 overview 及中文深色窗口规则截图。此预览使用真实组件与合成 IPC，不启动 Electron；原生目录/真实账户/生产数据仍未验证。

```sh
pnpm --filter desktop typecheck
pnpm --filter @olume/account-service typecheck
pnpm --filter @cindy/device-link exec tsc --noEmit
pnpm ui:check --page legacy-olume-import --case legacy-schedule-flow,legacy-schedule-narrow --theme all --locale all --engine chromium
pnpm check:dev-docs
pnpm check:endpoints
pnpm check:i18n-glossary
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs
node scripts/check-dco.mjs --base 13ce1825b7e4360ee37873fb2420ba4a465c21c6 --head HEAD
git diff --check
```

文档合同 10 项、端点、术语、卫生门禁 363 个存量文件、DCO 及 diff 检查通过；既有术语提醒保留。code-simplifier 复核沿用原身份守卫、资料/迁移存储和 CLI，只增加必要参数、scope 校验、单次摘要和展示分支。未进行源码全包构建、安装/签名、真实服务或跨平台实机验收，不把以上测试计数相加成整仓通过。

## 0.0.18 个人头像与 Agent 历史（桌面 0.0.12 / 账户 0.0.5）

基线仍为 Cindy `6e12261af3121a1fc8f56a23481f3b99bb32787c` 与旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db`。本批产品提交截至 `715aa17f0`，公共 preload/renderer 资料声明由总控串行应用；保留五语调度 `intervalWindow` 修正。来源映射和实施状态分别在以下报告。

- [头像服务](iterations/avatar-presets.md)：32 项预设测试及相关范围共 93 项通过；后续真实 Node loopback HTTP 桥与假网关共 18 项通过，覆盖改名保留旧头像、保存/静态 PNG、刷新/重登和无效请求整体拒绝。素材模块相对路径和许可清单已核对，不修改网关资料。
- [头像客户端](iterations/avatar-presets-ui.md)：179 项定向通过；A 交叉复核发现缺失/null/错头像的 200 响应误报成功，补三项先红后绿，相关 5 项通过。总控整合后二次运行该 5 项通过。预设组件 20/20、影响检查 292/292 使用隔离 Electron fixture，具体偏差见下段；真实组件/生产 CSP 的双主题 loopback 图片检查为 Chromium。目检中文头像库及深色预览。
- [Agent 归档](iterations/legacy-agent-history.md)：14 文件/250 项通过；清空与摘要追加范围 176 项最终通过。A 独立 SQLite 复现清空隐藏历史，B 修复后保留正常标题/置顶；旧摘要用例改用当前深链构造器，保留隐私断言。真实磁盘重开、回执丢失、源零修改、幂等、撤销和 owner 隔离均为合成证据。五语/双主题/宽窄 Chromium 20/20，正常任务分叉页面 1/1；总控查看 overview 和中文深色窄窗工具记录。复杂 SDK 上下文、未验证媒体和原生续跑保持未完成。
- [会议合同](iterations/meeting-transcription.md)：8 个新合同探针、插件相关 23 项及旧纯函数 26 项通过；总控整合后 8 项复验通过。只证明现有上传、凭据和取消边界；不代表 ASR 已实现或运行。基座候选不在本次主线中。

总控在全部运行改动和修复合入后，一次完整 `desktop typecheck` 通过，账户服务 typecheck 通过。TapDB 禁用定向 1 项通过。文档 10 项、端点、五语结构 13,463 keys、术语、卫生门禁 363 个基线文件和 diff 检查通过；保留 1,369 条既有翻译警告、18 条 proposed 术语提醒。两项既有文件级 ESLint 错误仍记录在头像报告；i18nCompleteness 的 67 个 namespace 误报已核实，检查器修复另批推进，不能把该失败命令说成通过。

```sh
pnpm --filter desktop typecheck
pnpm --filter @olume/account-service typecheck
pnpm --dir apps/desktop exec vitest run src/main/__tests__/authProfileUpdate.test.ts --testNamePattern='显式预设保存|预设沿真实|只 PATCH 显示名' --maxWorkers=2
pnpm --dir apps/desktop exec vitest run src/renderer/__tests__/olumeTapdbDisabled.test.ts --maxWorkers=2
pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts transcription-contract.test.ts --maxWorkers=2
pnpm check:dev-docs
pnpm check:endpoints
pnpm check:i18n-glossary
pnpm check:i18n
GITHUB_BASE_REF=codex/olume-foundation node scripts/check-test-hygiene.mjs
git diff --check
```

临时主线日志为 `.codex-audit/0.0.18-*.log`；关键证据保存在本节及报告中。code-simplifier 复核保留既有资料/归档事务与消息组件，新增固定 ID 分支和必要只读守卫，不另造用户状态或消息系统。本批未构建最新源码 bundle，交后续独立工作树集中执行；未启动产品应用或用户 profile，未部署、使用真实用户数据/付费服务、安装签名或跨平台实机验收。

## 0.0.19 翻译检查与源码构建验收（桌面 0.0.13）

检查器 `27dbd1fa5` 串行合入为 `9efbff234`；构建报告 `50492d892` 合入为 `39d781cfa`。固定来源仍为上述 Cindy 与旧 OLume commit，没有引入新的运行时或依赖。检查器为 `adapted-port`，以现有 TypeScript AST 和导入绑定替换丢弃 namespace 的扫描，详见 [实施记录](iterations/i18n-namespace-check.md)。code-simplifier 复核保持无 I/O 的辅助模块与实际资源检查分离，没有顺带重构产品。

- 集成目录 `pnpm --dir apps/desktop exec vitest run src/renderer/__tests__/i18nCompleteness.test.ts --maxWorkers=1`：**14/14，通过，4.35 秒**；8,775 个已解析调用（35 个有静态默认值），2,559 个未解析候选单独报告。动态 key、未知绑定等没有被视为覆盖完成。旧 67 个误报关闭，不改写 0.0.18 的失败事实。
- `pnpm --filter desktop typecheck`：**通过，退出码 0**；在候选 ASR 类型检查退出后错峰执行。账户服务和产品运行时未改，无需重复该服务测试或上轮全部业务回归。
- [0.0.18 源码构建](iterations/bundle-acceptance-018.md)：独立工作树精确基线 `6524a8364`，`pnpm build:bundles` **通过，43.63 秒，4 个远程 bundle / 29 个生产 Vite 目标**。依赖、锁文件和 SQLite 原生模块没有变化，原预览输出没有被写入。警告为 1 个空值运算、6 个 eval、33 个混合导入和 2 个较大 chunk；未对旧基线重建，不能宣称全部为存量警告。

临时日志为 `.codex-audit/0.0.19-i18n-namespace.log` 与 `.codex-audit/0.0.19-desktop-typecheck.log`；关键证据以本节和报告为准。本轮未启动 Electron、未做产品/安装包/实际服务验收。ASR 独立候选及正式暂停任务入口不在此批主线验收范围内。

文档合同 10 项、测试卫生门禁（363 个存量基线文件）与 diff 检查通过，未增加豁免。专项原提交均已精确同步其 GitHub 分支；主线随本批 DCO 提交后核验远端。

02:17 候选审查归档：主线只收录 [ASR 候选报告](iterations/meeting-asr-candidate.md)（文档来自候选 `dfeb931a9`）、[Host 审查](iterations/meeting-asr-review.md) 和 [UI 审查](iterations/meeting-asr-ui-review.md)。候选类型检查、323 项宿主/批准兼容、34 项插件检查及 Chromium 预览由 D 执行；A 19 项和 C 21 项/DOM 复验有重叠，不累加。两项设置竞态在 `c6ec8a624` 关闭；完整 Host/真实 ASR、录音/总结仍未测或未实现。主线没有新增 ASR 运行代码，插件基座门继续生效。

新增上线阻断：A 在后续独立登录候选中复现模型绑定替换改变登录身份归属，已进入修复；服务尚未部署。此前账户合同测试没有覆盖该组合，不能据其通过掩盖新发现；最终修复与回归另批验收。

## 2026-10-28 白天核验补记

四个专项约 02:24 因使用额度耗尽中断，主线仍为 0.0.19。身份修复 `147932211` 的 113 项测试及账户类型检查通过，但仅本地提交、未合入/推送；后续密码实现未提交。正式暂停重建的最终定向回归 232 项通过，Chromium 20 场景中 12 通过、8 个窄窗口失败，且最终代码尚未提交，不能以较早检查覆盖。ASR 候选已推送但未通过基座合入门。证据、未验证项和下一步见 [夜间工作核验](NIGHT-REVIEW-2026-10-28.md)。本次只核对和更新文档，没有重新运行产品类型、业务测试或应用。

## 0.0.20 中断项恢复：固定登录身份

原提交 `1479322116bfcb1f8cdc3c73bbb6e0769a61fdc9` 经源码审查，合入 `b5e804072`。主线执行 `pnpm --filter @olume/account-service typecheck` 退出 0，`pnpm --filter @olume/account-service test` 为 7 文件 / 113 项通过，覆盖原身份、换绑、跨设备会话、V1/V2 迁移和失败回退。结果日志 `.codex-audit/account-identity-resume-tests.log`，只含合成数据。未重跑不受影响的桌面或启动真实应用；独立密码及暂停调度尚不在本批完成范围。code-simplifier 复核保留清楚的身份/模型边界，无额外重构。

## 0.0.21 中断项恢复：正式暂停调度

B `a5cbff8629afac24888bcba771a05a8da404a97a` 合入为 `9087b0533`。实现及映射见 [暂停调度](iterations/legacy-paused-schedules.md)，C/D 报告分别合入 `a4cedbb44` / `4b88d84b3`，见 [UI 审查](iterations/legacy-paused-schedules-ui-review.md) 与 [后端审查](iterations/legacy-paused-schedules-review.md)。原 8 个窄窗口失败由真实布局修复关闭；不是跳过检查或 force 点击。

主线集中验证：

- `pnpm --filter desktop typecheck`：通过，退出 0（`resume-desktop-typecheck.log`）。
- `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__/paused-creation.db.test.ts src/main/legacy-olume-import/__tests__/schedule-rebuild.db.test.ts src/main/scheduler-host/__tests__/storage.db.test.ts src/renderer/__tests__/schedulerTemplateEntry.test.ts --maxWorkers=2`：4 文件 / 72 项通过，6.96 s（`resume-schedule-integration.log`）；覆盖真实 SQLite 与普通编辑器回归。
- `GITHUB_BASE_REF=codex/olume-foundation pnpm check:test-hygiene`：通过，363 个存量基线文件，未增加豁免。首次未指定实际集成分支因不存在 origin/main 而失败；修正参照分支后执行，未修改脚本或基线。
- `pnpm check:i18n`：五语 13,480 个 key 一致；保留 1,369 处同值等提示，未据此批量修改无关文案。
- 术语门发现新增简中两处“会话”不符合 Session 译法，按任务复用语义改为用户可理解文案，`pnpm check:i18n-glossary` 通过（18 处待裁决提示保留）。候选原 20 场景和 C 独立 20 场景后，针对这两处文案再运行 `pnpm ui:check --page legacy-olume-import --case legacy-schedule-rebuild,legacy-schedule-rebuild-narrow --theme all --locale zh-CN --engine chromium`：**4/4，通过，11.6 s**；证据 `artifacts/ui-check/legacy-olume-import-ZOKBd1`。这是最终简中文案的补充证据，不将候选摘要伪称与本次文字完全相同。

code-simplifier 复核保留现有 Scheduler、mapper、锁和编辑器，无独立执行系统。旧规则不等价范围、SQL 结果未知不盲目重建、真实系统/数据/跨平台未验收，均保留在专项报告。本次不启动新的迁移范围。

## 0.0.22 中断项恢复：独立密码与最终收尾

A 原提交 `666859dfced97228835cd33e91c1771fccbc8a34` 合入为 `d9187c52f`。源码链路、V2 信任限制、V4 迁移/降级与范围见 [独立登录报告](iterations/account-independent-login.md)；固定认证来源修复见前述 0.0.20。已有身份新验证后设置密码、网关离线同 owner 登录及模型失败隔离已实现，不代表开放注册或完整身份恢复体系。

主线执行（Node 22.22.3 / pnpm 10.33.2）：

```sh
pnpm --filter @olume/account-service typecheck
pnpm --filter @olume/account-service exec vitest run --maxWorkers=2 --minWorkers=1
```

类型检查退出 0；测试 **7 文件 / 119 项通过，4.60 s**，日志 `.codex-audit/resume-account-final-tests.log`。HTTP 21 项包含真实 Node HTTP、共享 auth-client、假网关离线与恢复表单；存储 14 项包含真实 scrypt、临时密文迁移、重启/备份恢复、取消/过期及事务失败。数据均为合成，不访问旧用户目录。A 的最终 Chromium 四组生产 HTML/HTTP/PKCE 流程也通过，命令及截图位置在专项报告；主线账户运行代码与该提交一致，没有重复启动浏览器或无关整仓检查。

code-simplifier 复核保留 KDF、页面、认证、串行事务的现有分工；没有追加重构或依赖。主线之前已完成桌面类型、72 项调度集成、五语/术语门和最后 4 个简中 Chromium 场景，本次账户变更未改桌面代码。最终 `pnpm check:dev-docs` 10 项、指定实际基准分支的 `check:test-hygiene`（363 个基线文件）及 `git diff --check` 通过；DCO 与远端精确 SHA 在收尾提交后核验。

四个专项本轮均结束；范围及提交汇总见 [白天收尾补记](NIGHT-REVIEW-2026-10-28.md#白天中断项收尾补记)。按维护者指令不开始新工作。未部署、未启动 Electron、未实测安装或跨平台；开放注册、密码修改/找回、MFA、完整会议、真实迁移与生产运维仍是产品缺口，不计为这次额度中断项。

## 0.0.23 上游整合原则记录

仅更新长期规则、用户说明、D15/U01 与升级流程及根版本，不修改产品源码、依赖或上游基线。`pnpm check:dev-docs` 10 项及 `git diff --check` 均通过；无受影响代码包，不重复 typecheck、业务测试或实机。0.0.22 的实现验收仍为前述历史证据，不记作本批重跑。

## 0.0.24 云服务与手机连接只读核验

[核验报告](CLOUD-SERVICE-AUDIT-2026-10-28.md) 固定本地 `e293ac6e1` 与公开上游 `2ef024d78443011b2fbf7e4b601d3c703a5b3ceb`，不合并上游。源码核对覆盖随包端点、桌面能力、账户路由、移动 auth/device-link/WebRTC/文件/推送及 Android 原生凭据目录；明确代码实现、配置启用与线上验证的区别。

本次执行 `pnpm --filter @cindy/maker-shared exec vitest run src/__tests__/olumeBundledEndpoints.test.ts --maxWorkers=1 --minWorkers=1`，3/3 通过；`pnpm check:endpoints` 通过，但脚本不覆盖 Kotlin 原生地址，缺口已登记 N01/R02。公开网址仅 GET/HEAD：两个既有 API 首页 200，不证明业务正常；两个官网在本环境未证实可达。手机源码与许可证通过官方 GitHub 固定 ref 核验。

`pnpm check:dev-docs` 10 项、改动文档本地链接与 `git diff --check` 通过。仅文档及根版本变化，无受影响应用代码，不重复 typecheck；没有读取凭据/真实用户数据、登录生产、使用模型/ASR/IM、部署或运行手机/Electron。

## 0.0.25 演示方案评估证据

[临时演示评估](DEMO-CLOUD-FEASIBILITY-2026-10-28.md) 固定主线 `b83af83a0`，公开读取两区 `/api/auth/providers`、CDN `/endpoint.json`（均 200）及未认证的 `/api/device-link/devices`（均 401）。4 个公开配置响应通过当前 `providerConfigSchema` / `parseClientEndpointManifest`，不等于已登录、已取得额度或手机连接通过。原同账号传输、桌面控制/捕获与共享 ICE 文件相对底座未变；分享 scheme 差异单独保留。

本轮 `pnpm check:dev-docs` 10 项、本地 Markdown 路径与 `git diff --check` 通过。仅文档/根版本变更，无受影响产品代码，不重复类型检查；没有启动开发分支、Electron/手机、认证会话或收费调用。官方条款事实与未确定的服务使用范围见报告，不标记为已获得白标服务授权。

## 待推进

本轮追加统筹证据（0.0.26）：比较 `1542d0ac1` / `390e92f0c` / `1299e626a`，选择中间基线并创建 `codex/olume-demo-cloud`；远端起点精确核实为 `390e92f0c793091780f4475128237a8fd1e0653d`。新会话已派发且执行只读准备，但 `create_worktree` 因未附加新仓目录被拒，尚未产生实现；需维护者在侧栏处理目录授权，见 [DEMO-HANDOFF](DEMO-HANDOFF-2026-10-28.md)。主线文档合同 10 项、本地链接和 diff 检查通过，无产品代码变化，不重跑类型或实机；新分支实际功能仍待实现与验收。

接续核验（0.0.27）：维护者明确要求代理自行处理目录问题后，演示会话建立原生 Git 工作树 `/Users/horacejett/Documents/OLume-next-demo-cloud`；总控通过 `git worktree list --porcelain`、目标目录 `git status --short --branch` 与 `git log -1` 核实分支和起点。新会话已继续准备依赖与实现。Codex 项目添加入口未开放给管理工具，Computer Use 明确禁止操作 Codex 自身界面；App 项目关联与 managed worktree 附加仍未完成，不能写成已修复。目录待办不再要求维护者操作，工作命令显式指定独立目录。主线本批仅协调文档和根版本；文档合同 10 项、本地链接 109 处及 diff 检查通过，不重跑类型/业务/实机。演示源码验收由演示会话另行记录。

本夜验证偏差（2026-10-28）：头像专项两次 `ui:check` 使用默认引擎，实际 summary 为 `electron`，分别是 `cloud-service-availability-cPIDR0` 的 20 个预设场景和 `changed-Qpqc97` 的改动检查。这是隔离的合成组件运行器，没有启动产品应用或加载真实用户 profile，但仍超出本夜“不自行启动 Electron”的约定。总控已要求各专项后续显式选择 Chromium，补充根规则；不以补跑或修改报告抹去此次事实。独立 loopback/CSP 检查使用 Chromium。

- [x] 桌面主要品牌、默认伙伴、登录/分享/更新器/DMG 资产与对外入口覆盖审计。
- [ ] 移动端原生身份、图标、独立账户接入与完整品牌验收（本轮桌面结果不覆盖 Mobile）。
- [x] 独立身份与数据目录的纯逻辑检查（真实系统注册待验收）。
- [x] 账户服务合同、网关适配及客户端入口（本地自动测试；真实接入未验收）。
- [x] 桌面更新源及未部署云服务默认关闭，部署后逐项验收启用；TapDB 按长期原则始终禁用，不在待启用清单内。
- [x] macOS 宿主源码构建及 Windows/Linux 分发资源静态测试。
- [ ] 完整原生打包、跨平台 CI、签名和安装验收。
- [ ] 核心 Bot 的集中端到端验收：模型、工具、权限、取消、重启恢复、调度及约定 IM 路径（V01）。
- [ ] 账户服务生产运维及实际网络验收（N01 / O01）；27 类入口源码审计、本机合成备份恢复已验证，生产卷和真实环境未验证。
- [x] 旧 OLume 预检用户入口与完整 Chat/附件只读导入及合成验收（M01 / M02）；未操作真实旧用户数据。
- [ ] 完整会议听记、旧调度精确策略与其他数据导入（F01 / M02）；本地音频归档、Agent 只读历史、旧模型配置和暂停草稿已交付，复杂 SDK 上下文/执行恢复未完成。
- [ ] 自有更新、失败回退与持续合并上游的回归流程（R01 / U01）。
- [x] 本轮定向测试、相关类型检查与代码简化复核。
- [x] 0.0.6 macOS 开发版真实启动与本地首页预览；后续版本未重启实机。空服务登录提示已完成组件验证。

## 待决策与外部条件

决定、建议和执行依赖统一维护在 [PROJECT-STATE.md 第 6 节](PROJECT-STATE.md#6-待决策事项) 的 Q01–Q08，包括测试环境/模型预算、账户身份、会议方案、迁移范围、发行平台、实机验收与正式外部入口。本文件不再保留第二份待决策列表，避免两个版本互相矛盾。

只在具体步骤依赖时确认对应事项，其余已授权工作继续推进；未确认的外部服务不伪装为已上线。

## 0.0.28 正式开发恢复核验（2026-10-31）

本轮核对正式 checkout 的 `git status --short --branch`、最近提交、全部 worktree 与会话状态：正式分支停在 `d6f5ebc00`，工作区干净，产品实现仍为 0.0.22 收尾批次。演示分支当前 `03294ee9a`，来源提交与验收记录证明有可复用客户端修复；本轮只读该分支，未把其真实手机/安装包证据移作正式验收。

已派发 R03 通用客户端修复候选与 O02 自有服务部署候选；派发不等于实现或检查完成。主线仅更新协调文档/根版本，文档合同 10 项、本地链接 109 处及 diff 检查通过，不重复产品类型/实机；新候选交付时按实际影响完成类型和行为测试。没有切换云端点、启动 Electron、修改生产或读取真实凭据/用户数据。
