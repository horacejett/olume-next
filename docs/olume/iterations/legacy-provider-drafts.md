# M02：旧渠道的无凭据草稿

核验日期：2026-10-27；收尾复核：2026-10-28（Asia/Shanghai）。工作分支 `codex/legacy-provider-drafts`，基线 `409e0397ed85ba2399fccac2c0147a58958b47a4`。仅合成数据、本地开发，不触碰旧生产、真实用户目录、钥匙串或网络。

## 源码基线与决定

- 旧 OLume：`26227bf615c7ec290e6e65731e0e91adb3d358db`，本地只读源码，Apache-2.0；Cindy：`v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`，Apache-2.0。保留仓库现有 LICENSE/NOTICE。
- 旧入口 `ChannelSettings.tsx` → `ChannelForm.tsx` → preload `createChannel/updateChannel` → `ipc.ts` → `channel-manager.ts` → `channels.json` v3。旧读取器会升级并写回配置、注入默认渠道，故不得调用。
- `channel-config-migrations.ts` v1→v2 改历史名称、v2→v3 改官方 Qwen 端点；本批只转换 v3，不隐式执行这些迁移。
- `channel.ts` 的个人渠道来源默认为 personal；`channel-wire.ts` 为 Chat 协议与鉴权表。Pi 旧桥会结合内置目录改写协议/地址，不能把 Chat 地址等同于旧 Agent 运行语义。
- `channel-manager.ts` / `secure-storage.ts` 的 API key 是 OS 身份绑定密文；Codex/xAI/团队凭据另有结构和刷新。均不导入、不解密、不复用旧登录。
- 新版 `provider-import/providerImport.ts` 提供现有配置解析与验证，`maker-host/custom-provider-store.ts` 存连接，`secrets/providerSecretStore.ts` 存当前 owner 的秘密。`ProviderConnectionDialog.tsx` 是新建与编辑入口；连接配置没有可持久化的独立禁用草稿字段。因此草稿保留在 owner 隔离的导入域，使用既有原子配置写入与锁；不写连接表、密钥库或活动目录。

## 实施结果

| 行为 | OLUME 实现 / 验证 | 实施状态 |
| --- | --- | --- |
| 指定副本、具名选择 v3 个人渠道 | `provider-plan.ts:prepareProviders`，复用 `ReadOnlySource`、来源哈希和窗口 token；`providers.test.ts` 点名第二条、源 bytes/mtime 不变 | `adapted-port` |
| 声明协议与模型配置 | 旧 `channel-wire.ts` → 显式 Pi wireProtocol；`provider-import:parseProviderImportPayload` 继续负责标准模型/端点解析；不生成官方目录 marker | `adapted-port`，不宣称旧 Agent 内置目录路由等价 |
| 保留和遗漏信息 | 名称、协议、安全地址、模型 ID/名称、原模型开关仅作预览；未知字段只显示固定分类，不显示字段名/值；能力与来源、计费、旧激活状态不继承 | `intentional-divergence` |
| 无凭据、无活动连接草稿 | `provider-drafts.ts` 位于当前 owner 的 `legacy-olume-import/providers/`，使用 `atomicWriteFileSync/readAtomicFileSync` 和既有进程锁；不访问连接表、secret store、媒体或运行时 | `intentional-divergence`；目标没有独立禁用草稿模型，保留在导入域 |
| 重新配置入口 | `LegacyOlumeProviderDrafts` → 现有 `ProviderConnectionDialog` 新建预填 → 既有 `createCustomProvider` / Main CRUD / `custom-provider-store` / `providerSecretStore`；预填不会读旧连接密钥 | `adapted-port`；实际输入凭据和保存由用户随后操作，保存也不等于连接验证 |
| 模型与授权范围 | 只预填 Pi，所有模型 `defaultEnabled:false`；标准编辑器可手动添加其他 runtime、重新填写凭据；旧 OAuth/Codex/xAI/团队/托管渠道仅列不支持原因 | `intentional-divergence`；特殊授权的自动转换未实施，走已有供应商设置手动配置 |
| 幂等、编辑、撤销、恢复 | owner + 旧 ID/创建时间形成稳定摘要；完整 channels 文件变化需重扫；已保存/改名记录不覆盖；revision 校验；仅撤销未修改草稿；`.bak` 恢复、写后中断可重试 | `adapted-port`，新增目标侧迁移合同 |
| owner、窗口与迟到结果 | Main 写前/回执返回前检查，Renderer generation 丢弃迟到结果；编辑器预填在 A→B→A 后不能保存或探测；ID 在获取宿主文件锁前验证 | `adapted-port` |

草稿改名是明确用户覆盖，保存在原导入记录中，之后导入或撤销均不清除。导入后的正常供应商连接有独立 ID 和生命周期；撤销草稿永远不删除或编辑这些连接。未修改的已撤销草稿不会被重复导入自动复活。中断记录可用重新扫描后的副本重试；来源检测不是防特权程序篡改文件时间的原子文件系统快照。

URL 只允许现有供应商支持的 HTTP(S)；userinfo、全部 query 和 fragment 使整个地址拒绝显示和转换，不猜参数是否无害。回环、私网、自托管地址不因网络位置被拒绝。凭据密文、OAuth/Cookie、header/env 与未知扩展内容不进入 Renderer、草稿或报告；导出报告同时去除名称、地址和模型 ID，只保留匿名序号、数量及固定原因。未调用旧渠道管理器、自动迁移器、后台刷新、模型探测或任何凭据 API。

## 验证记录

- BDD RED：新 `providers.test.ts` 经真实 `LegacyImportController.handle` 扫描渠道副本，初始失败为没有 `preview.providers`。临时目录先规范为 realpath；测试目录均由系统临时目录创建，不读取真实 HOME/userData。
- `pnpm --dir apps/desktop exec vitest run src/main/legacy-olume-import/__tests__ src/main/provider-import/__tests__/providerImport.test.ts src/renderer/components/settings/__tests__/LegacyOlumeProviderDrafts.test.tsx --maxWorkers=2`：首次整合 **143 / 143**，6.20 秒（测试体 2.74 秒，宿主模块依赖收集占主要时间；没有整仓测试）。含原预检 32、Chat 17、执行拒绝 2、既有 provider-import 75、新草稿 14、界面 3。
- 补齐回执账号检查和锁路径校验后，新增部分定向运行 **19 / 19**（草稿 16 + 界面 3），最终复核 1.30 秒。真实业务入口、原子文件和读取器；只将宿主依赖与故障时序注入测试，不调用实际网络或系统凭据。
- 现有 `CustomProviderDialogAccessibility.test.tsx -t 'retains standalone Images|cancels a pending manual create|does not submit a hydrated key' --maxWorkers=2`：**3 / 3**，1.96 秒，其余 60 项未运行。覆盖编辑、创建取消、已保存密钥保护。
- 旧只读源码运行 `bun test packages/shared/src/types/channel-wire.test.ts apps/electron/src/main/lib/channel-config-migrations.test.ts`：**9 / 9**，174 ms；仅纯对象协议与迁移测试，没有调用旧应用、配置读取器或用户目录。
- `pnpm exec tsc -p .codex-audit/legacy-tsconfig.json --pretty false`：相关入口、测试和 fixture 类型检查通过；非全 Desktop tsc。
- `pnpm check:i18n`：五语言 key 一致，保留存量 1369 条警告；韩语 Provider 译名按术语表修正，`check:i18n-glossary` 结果见收尾记录。
- UI：`pnpm ui:check --changed=409e0397e --case legacy-provider-flow --theme all --locale all --engine chromium` 首轮 **10 / 10**；实际组件、现有编辑器与样式，已目检 light 草稿、dark 编辑器及 overview。`--case legacy-provider-narrow --theme all --locale zh-CN` **2 / 2**；目检发现窄窗标题拥挤后修正，再按五语言全尺寸复验。最终路径和结果见收尾记录。

## 集成与边界

新增动作复用现有强类型 `legacy-olume-import:request`，无需新增 bootstrap/preload/vite-env/SettingsView 修改，因此本批无需 integration.patch。必要供应商边界仅导出现有纯解析函数、增加编辑器无凭据新建预填及其 owner 校验；不改 gateway-binding/model-access 认证规则。根版本、CHANGELOG、状态正本由统筹整合，本分支仅本地 DCO commit，不推送。

macOS 上执行的是主进程合成测试和 Chromium 实际组件预览；没有启动 Electron 或操作真实钥匙串、账号、模型/IM/调度。Windows/Linux 仅静态核对路径全部使用 path API、锁 ID 为摘要、沿用已有跨平台原子备份/锁、fsync 使用 r+、无 Shell/平台二进制/图标/打包依赖变更；未运行这些平台。没有真实连接验证、网络切换、生产数据导入或服务部署。旧系统仍可并行运行。

本批完成的是安全配置草稿与可达的既有重新配置入口；完整旧数据迁移仍为部分完成。剩余：特殊 OAuth/团队渠道的专门迁移合同、模型能力/计费等语义转换、暂停调度/Bot/技能/记忆，以及经具体授权后的真实数据和跨平台实机验收。不得把草稿可保存或编辑器可打开写成凭据已迁移、模型可用或服务已发布。


## 收尾记录（2026-10-28）

- 最终 UI 命令：`pnpm ui:check --changed=409e0397e --case legacy-provider-flow,legacy-provider-narrow --theme all --locale all --engine chromium`，**20 / 20** 通过，15.8 秒；证据 `.codex-audit/provider-ui-final/changed-9hdC2l/`。已查看 overview、浅/深色真实编辑器、390 px 窄窗草稿。窄窗改为名称独占一行，按钮自然换行；字段组用可访问名称避免 sr-only legend 的误报。
- `pnpm check:i18n-glossary`：无新增违规，存量 18 条待裁决提示不变。相关 `tsc` 最终通过。`code-simplifier` 复核限定本次变更，简化固定错误映射，保留现有组件与凭据入口。
- 上述 143、19、3、9 属于不同阶段/来源的检查，存在重叠，不能相加声称独立测试总数。全 Desktop typecheck 与版本/状态整合交由统筹。
- 交付维持本地 DCO 提交，不 push；本批不加入暂停调度等下一阶段工作。真实环境、凭据、生产切换与 Windows/Linux 实机验证仍未执行。
