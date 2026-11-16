# 旧版 OLUME 模型与绘画迁移

国内 macOS 0.0.44 安装包包含旧数据导入入口。新版安装后使用独立数据目录，由用户通过「设置 → 任务导入 → 导入旧版 OLume 数据 → 选择副本」发起。同页默认显示「CLI 历史与分享文件」，通过上方按钮切换来源。工作台在没有可用模型时也提供快捷入口，退出登录时会先引导登录。旧 macOS 正式版的默认目录为 `~/.olume/`，如使用自定义数据目录，以实际配置为准。

选旧数据目录的稳定副本后，新版列出可导入的 Chat 和 Agent 历史、旧渠道以及定时任务。支持的历史及核验过的附件进入只读任务。模型渠道先保存为草稿，再打开现有连接编辑器核对和授权。定时任务先保存暂停草稿，兼容的时间规则可按要求显式重建为暂停任务。扫描和导入都只读取用户选择的副本。既有新版连接或已修改草稿保留原值。 [历史导入](iterations/legacy-import-ui.md) · [定时任务重建](iterations/legacy-paused-schedules.md)

旧版备份可留在用户电脑或用户自己的备份介质。提供给支持、开发或云服务的诊断只用匿名导出报告或合成/脱敏样例。

## 逐项映射

| 旧配置 | 迁入新版的行为 | 用户操作 |
| --- | --- | --- |
| `channels.json` v1、v2、v3，个人渠道名称、协议、端点、模型名和 ID | 在内存复用旧升级规则。更正 v1 两个火山默认名，v1/v2 仅将使用旧官方默认地址的千问切至既有 OpenAI 兼容地址。保留自定义命名和代理。标准供应商编辑器按当前 Pi 协议预填草稿 | 选择渠道。核对端点、填 API Key，按需另开 Claude Code/Codex 兼容性 |
| 旧模型启用与图片输入覆盖 | 旧启用状态在预览保留；草稿中的会话模型初始隐藏。旧「支持/禁用图片输入」对应新版显式支持/禁用，`auto`/缺失留给新版判定 | 连接授权后，在模型设置启用需要的模型并设默认 |
| 新增的上下文、推理档位、快速模式 | 优先使用新版可信目录、实际发现或用户明示能力。旧渠道没有这些字段时留空；自定义模型上下文显示采用现有 200,000 兜底，视为未核验，推理和快速能力不由名字猜测 | 私有端点在模型设置核对实际能力。缺少可匹配声明时保留安全默认 |
| 渠道中明确声明的 OpenAI Images 专用模型 | 同一可等价的 `/v1` 地址成为独立 Images 模型草稿，与同渠道文本模型分开展示。名称推测、不同协议或不等价地址提示手动设置。双能力模型保留会话用途，生图能力需要核对 | 保存草稿后添加授权，验证 Images 连接 |
| 旧绘画独立槽和默认来源 | 从 `capability-providers.json` 提示明确选过的来源；旧官方绘画展示可读模型 ID，按同地区新版账号重新核对。`chat-tools.json` 的早期明文 OpenAI Images 槽可带合规端点和模型 ID；较新的旧版对工具字段逐项加密，这些值仅提示，Google 兼容自定义代理和识图后备配置须人工处理 | 加密配置从旧版设置查看并在新版本机重填。Google 官方可用对应内置连接，不同网关和识图后备能力单独对齐 |
| 官方 Chat/Agent、旧登录、API Key、OAuth、订阅、团队凭据 | 官方模型以新 OLUME 账号连接原国内 `api.olume.cn` 或国际 `api.olume.ai`，按当前授权刷新目录。第三方 API Key 与授权历史留在旧版。旧工作区或会话绑定及 IM/定时任务的模型引用不替换当前全局选择 | 登录同区域，重新做官方模型绑定。第三方在新版按供应商规则重新填 Key 或授权 |
| 创作工作台任务、产物与未提交草稿 | 提交后的任务是旧 Agent 会话，受既有只读归档规则约束。仅副本内显式可核验的附件跟随。内嵌图像、只记录了工作区路径的生成作品与独立批量搬迁仍需后续支持。旧浮窗未提交草稿为内存态 | 可核验历史按现有入口导入。工作区原图可从旧工作区复制到所选新工作区，先保留源文件 |

旧来源 `26227bf615c7ec290e6e65731e0e91adb3d358db`，Apache-2.0。模型转换对应 `channel-config-migrations.ts`、`channel-wire.ts`、`model-capabilities.ts`。绘画对应 `capability-provider-service.ts`、`chat-tool-config.ts`、`local-credential-codec.ts` 和 `image-generation-runtime.ts`。用户系统入口、接线、创建及端点优先使用现有 `LegacyOlumeImportSection` → `LegacyImportController` → `provider-plan.ts`/`model-plan.ts` → `ProviderConnectionDialog` → `CustomProviderConfig` 和目标媒体目录。只读历史证据见 [Agent 归档](iterations/legacy-agent-history.md)，历史草稿行为见 [旧配置说明](iterations/legacy-provider-drafts.md)。

### 本轮验证

桌面 `pnpm --filter desktop typecheck`、14 个迁移/入口测试文件共 153 项、五语键一致性与设计台账检查通过。测试覆盖了 v1/v2 的默认值与自订路径、显式图片输入、Images 进入真实目标目录、实际连接编辑器保存、同一副本幂等/来源变动拒绝及匿名报告。旧仓纯配置和模型用途测试 12 项通过。测试使用合成配置、临时文件和本地宿主测试，不发请求或消耗真实模型额度。

2026-11-16 对照 0.0.44 构建清单 `dc260e34c35`，重跑 `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__ LegacyOlume HomeZeroModelAction --maxWorkers=2`，15 个测试文件、162 项通过。覆盖 Chat 和 Agent 归档、渠道映射、定时任务草稿与暂停创建、重复导入、撤销及界面入口，使用合成数据和隔离测试库。

### 剩余验收

国内已签名的 0.0.39 包曾用合成 v3 渠道副本验证设置入口、预检、保存草稿与撤销。0.0.44 DMG 已签名和公证；仍需以该包在独立配置中用脱敏或合成副本验收历史归档、模型重新授权与首个响应、兼容生图、暂停任务重建和撤销。Windows 和 Linux 跟发行矩阵单独验证。 [安装包证据](iterations/desktop-cn-package-2026-11-15.md)
