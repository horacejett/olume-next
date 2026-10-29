# OLUME 办公头像与背景

2026-10-27，0.0.6 开发批次。维护者要求沿用旧版 OLume 头像库，背景采用商务、政务、科技风格，避免二次元人物。只调整素材和既有入口，不重构客户端架构。

## 头像

来源、许可、旧项目 commit 与源文件校验值见 [随包来源说明](../../apps/desktop/resources/olume-avatars/README.md)。30 款原始 SVG 及其 256 × 256 PNG 位于 `apps/desktop/resources/olume-avatars/`；现有 OLUME 品牌图标仍可选，因此伙伴选择器共 31 项。

- `shared/presetAvatarIds.ts`：固定顺序，主进程和渲染进程共用。
- `renderer/lib/presetAvatars.ts` → `BotPortraitPicker.tsx`：本地 PNG 预览，选择后沿原 PNG 字节、校验、blob 和账本链路保存。
- `main/localDb/ipc/botAvatarSelection.ts`：新建伙伴默认头像直接读取同一目录，不再裁切原人物拼图。
- `ProfileEditDialog.tsx`：增加「头像库」，复用已有裁剪与取消守卫；原文件上传入口保留。保存依赖既有账户资料服务，真实云端上传未验收。
- `renderer/assets/head-image-{light,dark}.png`：首页装饰使用 `notionists-aria`；自定义主题覆盖仍有效。
- `forge.config.ts`：完整携带 `resources/olume-avatars`。

内置市场包升级为 **0.5.1**，每个清单同步更新图片 SHA-256 和真实授权来源。其余技能、任务与导入逻辑保持。

| 包 ID | 头像 ID（均带 `notionists-` 前缀） |
|---|---|
| engineer-bot | milo |
| nightly-audit-engineer | sage |
| startup-qa-bot | ivy |
| seo-aeo-desk | nova |
| cooper | leo |
| video-editor | luna |
| proto-bot | felix |
| ad-spend-watch | theo |
| apple-search-ads-review | zoe |
| sable-game-art | aria |

## 背景与生成记录

三个背景由本次内置 imagegen 工具生成，原图 1672 × 941；使用现有 Sharp 编码为 quality 88 WebP，完整随包提供。没有文字、人物、标识或真实政府机构名称；应用继续通过原有主题遮罩保证文字可读。生成图不是特定真实地点的照片。

| 设置名称 | 产品文件 | 风格 |
|---|---|---|
| 商务天际 | `apps/desktop/src/renderer/assets/wallpapers/olume/business.webp` | 清晨商务建筑、蓝灰与石灰色 |
| 政务雅序 | `apps/desktop/src/renderer/assets/wallpapers/olume/civic.webp` | 公共建筑、浅色石材、庄重简洁 |
| 科技之境 | `apps/desktop/src/renderer/assets/wallpapers/olume/technology.webp` | 金属与磨砂玻璃、克制的冷蓝科技空间 |

生成提示词记录（共同约束：16:9 横图，中央和左侧低对比留白，主要细节在右侧和底部；无人物、动漫、卡通、吉祥物、Logo、文字、水印、旗帜或徽章）：

1. **Business**：A single wide 16:9 photographic desktop wallpaper for a professional Chinese business and public-sector AI workstation. Quiet contemporary business district in early morning, restrained glass office architecture on the right, pale blue-grey sky, stone plaza at the bottom, muted cool-grey and warm limestone, diffuse daylight. Clear low-contrast central and left area for interface text; detail at the edges and bottom.
2. **Civic**：A quiet contemporary civic cultural center, pale limestone colonnade on the right, broad empty forecourt, trees along the horizon, soft overcast morning. Dignified warm grey and ivory, clean left and center. No recognizable real government building or official emblems.
3. **Technology**：A precision technology research space, brushed aluminium ribs and frosted glass, subtle cool blue fibre-optic lines on the right and bottom, spacious mist-grey center and left. Steel blue, graphite and silver, quiet industrial and editorial architecture. No fantasy city, robots or neon-purple lighting.

旧 `cindy-*` 背景 ID 仍可读取，但显示上述中性背景，停止下载对应的旧人物视频。其他已保存的旧中性背景保持原兼容路径；新选择列表只展示三个新背景、无背景及自定义背景。默认仍是无背景，不强改用户设置。

## 加载与登录图标（0.0.11，2026-10-28）

维护者要求恢复旧版浅色圆环并缩小启动图标。复用其既有 OLume 自有品牌素材 `apps/electron/resources/olume-logos/olume-cool.png`，按本次请求授权使用；不新增第三方素材。旧仓来源提交为 `4de146addfd08b27c2af2e6766ceb43096cb6362`，核验时旧仓 HEAD 为 `26227bf615c7ec290e6e65731e0e91adb3d358db`。文件 SHA-256：`107a281d87adde62b819585337d66a0de6c89923ea5e3dce4b0bb8aefc92c5a3`。

- 原始 1024×1024 PNG 不经编辑，复制到桌面 `assets/login/hero.png` 与 `hero@2x.png`，两者字节一致。浅白底蓝紫圆环替代深蓝底版本。
- `LoginBrandStage` 是加载与登录共用的品牌层；显示边长从设计画布的 `934×0.6` 调整为 `934×0.4`（缩小 1/3），保持水平居中和原显示底边。字标、面板、主题及启动状态机沿用现有路径。
- 新增 `login-brand` 单页场景，真实挂载品牌层、登录页与加载页，替换登录/初始化数据源；Light/Dark × 1280×800 / 800×600 × 两页面共 8 项通过并查看截图。证据：`artifacts/ui-check/changed-azRWtZ/overview*.png`。不触碰当前账号、不发起真实登录；此截图验收不代表云端鉴权或完整启动实机复验。
- 检查命令：`pnpm ui:check --changed=HEAD --theme all --viewport 1280x800,800x600`。Windows/Linux 未实机复验；本次只涉及随包 PNG 和 renderer 样式，无平台分支变更。

## macOS 菜单栏单色标志（0.0.14，2026-10-29）

维护者要求将菜单栏人物头像改为 OLUME 单色标志。原样复用旧仓自有 `apps/electron/resources/olume-logos/iconTemplate{,@2x,@3x}.png`；来源提交 `4de146addfd08b27c2af2e6766ceb43096cb6362`，沿用本次明确授权。未生成新素材或新增依赖。

| 文件 | 像素 | SHA-256 |
| --- | --- | --- |
| `iconTemplate.png` | 22×22 | `22f3be2663ee0704c7d41992ebee10d9f0d67d0e7b75e4d25a4c2d660a000819` |
| `iconTemplate@2x.png` | 44×44 | `cf72fde77ef0eeab5b65286e3f35a090fae0cfc5ce52e4c33bb51461d6d64696` |
| `iconTemplate@3x.png` | 66×66 | `f6538a81fc2f10f28d0f3320572b0b761fb3ec54637921a97cd12fb7c7712095` |

三份资源放在 `apps/desktop/native/menubar/`。Swift helper 将它们组合为 18pt 的 Template NSImage；系统自行处理菜单栏背景与选中时的颜色。设置预览、产品余额标志及打开主窗口按钮复用同一资源。删除旧人物路径和手动深浅主题监听；原 `cindy:mark` 协议值保持兼容，显示与无障碍名称统一为 OLUME。开发态复制清单和 Forge 随包清单同步携带三份 PNG。Windows/Linux 的现有 OLUME 图标路径不变。

## 边界

- 已保存的自定义头像、已导入伙伴头像、用户上传背景不覆盖；在编辑入口可主动换成新头像。
- 外观皮肤选择列表移除 `cindy`、`erika`、`annie` 人物款；已有皮肤 ID 和原生动画资源保留兼容，不将静态图冒充动画图集。
- 原素材文件可为兼容留在源码中，不代表仍在新选择列表展示。
- 本批次只覆盖桌面端；不宣称 Mobile、完整安装包、真实个人资料上传或全功能交互已验收。

源码链路、实施状态和验证结果见 [基线映射](../upstream-parity/BASELINE.md) 与 [构建验证](BUILD-VALIDATION.md)。
