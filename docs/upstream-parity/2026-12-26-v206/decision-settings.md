# 自有 System One 模型与决策模型管理

本批在远程决策提交 `44712799df` 之上，按上游 v0.1.206（`ac1bb38cef`，Apache-2.0）核对。移植 `5bf2b2b847`（#24793）的自有模型配置与原回归、`f67518e6de` 和 `248f7ec72c` 中的分类、模型管理、官方目录与准入校验。开关、手动选择和组件用例按该版本最终文件核对。

## 使用与实际调用

1. 桌面设置的「模型供应商」中编辑自定义连接，填写该服务的模型 ID，在「模型类型」选择「决策」，点击「添加模型」并保存。适用于支持 TypeSafe System One 的服务。相同 ID 改回自动识别会移除手动指定的协议。
2. 供应商模型列表按「决策」「重排」分组。组内开关写该供应商下对应型号的停用设置，关闭后保留原分组。旧偏好已关闭的模型需显式重新启用。它们不出现在对话模型选择器中。
3. 在已授权的工具上下文调用 `model_decisions`，使用 `action=list_models` 查询，以返回的 `provider_id` 和 `model` 选取自有模型。同名不同供应商分开处理。原生调用使用该供应商的 `/v1/systemone`。未选择自有模型时，原有官方默认选路保持不变。

## 迁移与修复

- `ProviderConnectionDialog.tsx` 写入 `mode=evaluation` 和 `nativeApi=typesafe-system-one`。更新 `packages/model-providers/src/modelAccessBean.ts` 的协议枚举后，桌面存储校验和 SQLite 往返均保留这两个字段。当前桌面编辑连接时可直接操作手填区，原测试改用已有的 `render` 挂载。
- 联验发现上游原配置测试没有覆盖存储后再选用。本地 `buildUserProvider` 会按聊天引擎协议把手填模型改为默认隐藏，导致 `resolve` 返回空。仅明确声明上述类型及协议的配置跳过聊天默认值重算。保留显式关闭和用户的可见性偏好。合成测试贯通真实内存 SQLite、目录构造、本机选路、System One 请求组装和合成响应，停用后再次提交在派发前被拒绝。
- `ownModelsCore.ts` 让设置页可用性与执行共用相同的自有供应商、模型、路由、认证和停用条件。设置页仅获取可用标识。授权与派发仍走原有复查。官方目录使用 OLUME 既有网关和当前账号的目录快照。能力协商只增加决策与重排类型，保持旧协议头兼容。没有增加云端请求地址、变更登录、模型池、支付或远程授权。
- `active-catalog.ts` 重建官方能力列表，清空旧快照时清掉旧型号。设置写入经 `providerHandlers.ts` 核验供应商归属和账号代次。类型分类、可见性、目录和禁用测试覆盖隐藏偏好、供应商或型号停用、缺少凭据、同名不同供应商、清空替换目录和账号切换后拒绝旧写入。
- 五语言说明回归发现 Kimi K3.1 在内置表中缺少描述匹配。复用上游 `shared/modelDescriptionKey.ts` 的型号规则，保留本地已有的网关 ID 处理。决策和重排型号不借用同名前缀的聊天描述。

## 验收与边界

- 桌面完整类型检查通过。补充联验和自有模型默认值修复后，复查 25 个桌面变更文件，模型供应商包完整类型检查通过。仓库缺少默认的 `origin/main` 引用，按专项实际基线 `origin/codex/v206-remote-decisions` 复验 `check:test-hygiene` 通过。
- 桌面 21 个测试文件 1,015 项，模型供应商包 63 个文件 1,680 项。合计 2,695 项通过。
- Chromium 组件检查通过 30 项。两种主题、五种语言覆盖手动配置保存、能力列表和混合列表，实测选择、保存后的字段、开关关闭及重开。首次预览错误地等待编辑态展示完整 ID，修正为检查真实选择状态和保存载荷。视觉复核后对齐能力分组说明。
- 复验命令见下。主进程使用合成目录、内存数据库和模拟传输。未启用 Electron、真实模型、真实凭据、计费、线上发布或真实设备联测。官方型号是否可用仍取决于 OLUME 云端实际返回的目录和接口。
- 本批仅支持本机 System One。远程决策宿主仍按原范围排除此协议。上游 #17493 的插件页面交互式模型选择器另需通用宿主 `ghostModelPicker.ts`、授权、页面绑定、预加载桥及渲染容器，目前分支不具备这组依赖。本批没有挂载孤立的插件选项。独立 Host、模型池和企业托管媒体能力也未纳入本批。

```sh
pnpm --dir apps/desktop typecheck
pnpm --dir packages/model-providers exec tsc --noEmit
pnpm --dir packages/model-providers exec vitest run --maxWorkers=2
pnpm ui:check --page model-advanced --case decision-connection --theme all --locale all --engine chromium
pnpm ui:check --page model-categories --case all --theme all --locale all --engine chromium
GITHUB_BASE_REF=codex/v206-remote-decisions pnpm check:test-hygiene
( cd apps/desktop && pnpm exec vitest run src/main/{maker-host/__tests__/{providerService,activeCatalogXdAvailability,providerCatalogRealmReload,custom-provider-store,activeCatalogDiscovery}.test.ts,maker-ipc/__tests__/providerHandlers.test.ts,model-access/__tests__/modelsSyncRefresh.test.ts} src/renderer/components/settings/__tests__/CustomProviderDialogAccessibility.test.tsx src/renderer/__tests__/{modelManagementActions.test.tsx,unifiedModelList.test.ts,modelManagementPresentation.test.ts,sourceSwitch.test.ts,modelManagementState.test.ts,unifiedModelSelection.test.ts,unifiedModelPanelRendering.test.tsx} src/renderer/lib/__tests__/modelDescriptions.test.ts src/main/cindy-evaluate/__tests__ --maxWorkers=2 )
```
