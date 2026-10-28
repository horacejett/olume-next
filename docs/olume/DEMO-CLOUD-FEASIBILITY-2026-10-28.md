> 演示分支归档副本：原文描述主线核验时状态；本分支现状以 PROJECT-STATE 和 DEMO-ACCEPTANCE 为准。后续主线文件链接固定到归档提交。

# OLUME 临时云服务演示方案评估

日期：2026-10-28，Asia/Shanghai。评估基线 `b83af83a052dcf84d48dcf87f290a745b9f57edf`；底座来源仍为 `makecindy/cindy@6e12261af3121a1fc8f56a23481f3b99bb32787c`。本轮先评估，未创建演示分支、修改产品代码、连接登录账户或运行手机/Electron。

## 1. 需求与结论

维护者需要在 2026-10-29 演示新版：桌面继续以 OLUME 品牌、旧头像库及办公风格呈现，临时借用上游云服务；**手机远控必须包含，直接使用已有 Cindy 手机 App**，不赶做自有手机包。维护者确认已有可用 Cindy 账号，未提供或读取凭据。

**技术上具备较高可行性，建议作为独立、临时演示分支实施；尚不能宣称已经连通或全部云服务可用。** 客户端绝大部分原协议保留，使用官方手机 App 免除了手机改名、打包、签名和回调改造；同区域同账号、服务器接受当前构建、桌面权限及真实网络仍须验证。代码级核验支持“值得实施”，不代替真机验收。

预估为数小时级的配置/兼容适配与集中检查，再单独安排手机和现场网络验收；不把外部登录、额度、服务限制或移动版本差异的排查时间承诺为固定工时。最先验证手机链路，不能先做完外围美化再发现核心演示不通。

## 2. 已核验依据

公开、无认证 GET 的结果（没有发验证码、建会话、调用模型或 WebSocket）：

| URL / 路径 | 实际结果 | 证明范围 |
| --- | --- | --- |
| `https://auth.cindy.com.cn/api/auth/providers` | 200；phone=true，email=false，social=wechat/apple | 大陆登录配置可读 |
| `https://auth.cindy.app/api/auth/providers` | 200；email=true，phone=false，social=apple/google，存在验证码配置 | Global 登录配置可读 |
| 两区 `https://device-link.cindy.{com.cn,app}/api/device-link/devices` | 均 401 / UNAUTHORIZED | 路由可达且要求身份；不是设备查询或连接成功 |
| 两区 `https://hotfix.cindy.{com.cn,app}/cindy/endpoint.json` | 均 200 / schemaVersion=1 | 当前公开服务清单可读；不是各服务业务验证 |

把上述两个 providers 响应及两份清单交给**当前仓库真实 parser**离线解析，4/4 通过。使用 Node 22 `--experimental-strip-types` 导入 `packages/auth-client/src/types.ts:providerConfigSchema` 及 `packages/maker-shared/src/clientEndpointSchema.ts:parseClientEndpointManifest`；只读取本次公开响应，不调用认证接口。过程材料位于 `.codex-audit/demo-feasibility-public.json`，表格和结果作为受 Git 管理的证据正本。

源码对比与映射：

| 链路 | 源码依据与变化 | 结论 |
| --- | --- | --- |
| 手机账号与桌面登录 | `packages/auth-client/src/{client,types}.ts` 相对底座只新增可选 account 登录；原手机号、邮箱、social/SSO 流程保留；`main/authManager.ts` 保留 hosted callback/poll | 可按上游 providers 选择原流程，不强行走 OLUME `/api/auth/account/authorize`。官方托管网页仍会呈现官方身份 |
| 同账号设备连接 | `main/device-link/index.ts` 主要增补按端点/会话能力决定启停；`packages/device-link/src/{client,directPath}.ts` 未变 | 配置正确并登录后存在恢复原链路的基础；没有证明服务端无版本/设备限制 |
| 远程桌面 | `main/remote-desktop/{controller,nativeCapture}.ts` 及共享 ICE 实现未变；该目录产品差异仅两处显示文案 | 不必重写远控协议；屏幕捕获/输入仍要求系统权限，macOS 开发版原生辅助程序可能需本地编译 |
| OLUME 专用模型绑定 | `main/gateway-binding/service.ts` 请求 `/api/olume/gateway-binding`；设置页 cloud 登录后自动读取 | 上游不提供本仓自定义合同，演示模式须同时在 UI/main 明确停用，不向上游提交 OLUME 网关密码 |
| 个人预设头像 | `main/profileEdit.ts` 将预设转成 auth origin 下 `/assets/avatars/<id>.png` | 上游没有这些 OLUME 静态资源的已验证证据，不能仅恢复 auth 地址就开启保存；本地 Bot 头像/背景保留 |
| 端点与更新 | `clientEndpointResilience.ts`、`clientEndpointOrigins.ts`、`manifestService.ts`/`updateService.ts` | 固定演示所需业务地址，保持区域隔离；不能整份恢复远端配置后把官网、更新、反馈或遥测一并带回 |
| 分享链接 | `providerShareInvitation.ts` / `sharedTaskInvitation.ts` 改为 OLUME scheme | 与同账号设备发现不同；不将当前 OLUME 分享链接与官方手机 App 的互操作算作已通过 |

当前线上清单的 SkillHub 主机已是 `cindy-skill-hub.*`，与锁定底座中的 `skill-hub.*` 不同。因此后续不能盲抄旧 JSON，须固定并审查当次公开清单；不因这点自动升级整个上游。

## 3. 建议的演示分支范围

后续实施建议分支 `codex/olume-demo-cloud`，与 `codex/olume-foundation` 独立，保持主线自有云方向。演示分支的具体例外需写入其 AGENTS/README/CHANGELOG，不能把临时服务选择变成主线默认或取消 TapDB 规则。

| 保留/调整 | 建议做法 |
| --- | --- |
| 桌面品牌与身份 | 保留 OLUME 名称、Logo、旧头像库、办公背景、独立应用身份；使用独立 demo profile、新设备 ID 和明确设备名称，不加载已有 OLUME 凭据/数据 |
| 必须先恢复 | 同区域 Cindy 登录、Device Link、远控 ICE/TURN、演示所需文件路线；手机和桌面用同一 Cindy 账号 |
| 模型执行 | 用该账号实际具有额度的上游通道，或桌面显式配置的 BYOK；选择与费用在真实演练前明确，不读取现有生产凭据或承诺免费 |
| 其他业务云 | 云 Bot/Chat、语音、技能/插件只按实际演示路线逐项验证；入口存在或 URL 返回不算完整可用。官方 IM 绑定不自动恢复 |
| OLUME 专用功能 | 演示环境隐藏并在 main 拒绝自有网关换绑、预设头像云保存等不兼容写入；已有本地迁移/归档代码不回退，但演示不读取真实旧数据 |
| 仍保持关闭 | TapDB 永久关闭；自动更新/热更、手机更新、自动日志/反馈上传、支付等不随业务端点恢复。下载必要运行资源与执行更新分开处理 |
| 服务来源 | 主界面品牌保持 OLUME；登录处/关于中明确临时云服务提供方，并链接实际服务条款。官方浏览器登录、验证码、OAuth 授权页的域名及品牌可能可见，不能承诺这些页面全部改为 OLUME |
| 数据与回退 | 新 profile 隔离本机状态，但同一 Cindy 账号的云记录仍共享，不能宣称云端也完全隔离。仅用演示材料，不抢占已有主力电脑、不自动连接在用 IM；退出演示会话并停用分支即可回到原主线，必要时移除本次新设备登记 |

恢复原版应用自动更新会有拉取上游安装包或热更载荷的风险，不能作为“全部云服务恢复”的一部分；若保留 CDN 资源下载，必须另有更新禁用与回归证据。不能通过解除跨区信任、忽略服务器鉴权或伪造客户端身份来掩盖不兼容。

TapDB 禁用约束覆盖我们维护的 OLUME 代码。本次使用的官方手机安装包未经我们修改，其统计行为取决于实际官方版本和设置，不能套用 OLUME 桌面的禁用结论；本轮没有核查该手机安装包的真实出站行为。

## 4. 账号、服务条款与品牌边界

本次阅读了官方 [中国大陆条款](https://protocol.xd.cn/cindy/agreement.html) 和 [Global 条款](https://protocol.xd.com/cindy/agreement-1.0.html)（均标示 2026-07-26 生效）。第 7 节区分源码 Apache-2.0 权利和在线 AI Gateway 服务，第 2 节约束账号使用，第 6 节涉及服务额度/计费。**源码允许二次开发，不等于自动取得以自有品牌提供或转售其全部在线服务的授权。** 未找到明确的白标云服务许可，不能给出已获此授权的结论；同样不把这一未确认项夸大成“所有修改版正常登录都被禁止”。

此次建议限于维护者自有设备、合法可用账号的演示准备，保留真实云服务说明；向客户分发并长期承接多人使用、转售服务等是另一范围，需要单独核实相应许可和服务条件。隐藏手机画面细节不改变服务来源，也不把第三方云称为已上线的 OLUME 自建云。没有联系上游或代表维护者接受新协议。

## 5. 实施后的验收与停止条件

1. 集中完成受影响包 typecheck、登录/能力/端点/跨区和 TapDB 定向回归；涉及 UI 先 Chromium 组件检查，不每改一处重跑整仓。
2. 安排一次获准的真实桌面＋现有手机验收，由维护者完成正常登录与所需系统权限；不导出账号密码/token。
3. 手机能发现并选中 demo PC，创建独立演示任务，收到流式结果，处理权限、取消和重连；测试只使用明确的演示文件及已确认模型来源。
4. 若展示实际屏幕操作，独立验收屏幕录制、辅助功能、画面、输入与断开。任务控制成功不能代替全桌面远控成功。
5. 至少按现场网络验证；若需跨网，再用手机蜂窝网络实测 ICE/TURN 和重连。退出/重启后再连一次，保存真实版本、结果及回退入口。
6. 确认没有恢复自动更新、TapDB、生产 IM 或自有网关密码写入；云端原有设备/主力电脑不被误接管。

若正常登录、服务端授权或当前手机协议不兼容，先明确阻断点；不绕过平台访问限制，也不将未通过的手机远控列入已可演示。已有账号消除了注册前置，但不证明额度、机型版本或全部服务权限。

## 6. 本轮交付范围

只读源码、公开接口及官方条款核验，正式记录评估和后续可审查范围。没有创建开发分支、改变端点/产品行为、重启预览、登录账号、发送验证码、调用收费服务、绑定外部账号或修改旧生产。仅文档版本递增，应用代码和此前 typecheck 结果不变；文档与 diff 检查记录到 ACCEPTANCE。
