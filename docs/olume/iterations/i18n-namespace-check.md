# i18n 命名空间完整性检查修复

工作线 C，2026-10-28（Asia/Shanghai）。独立分支 `codex/i18n-namespace-check`，从干净的 `080529635058b2eef65e6194f6b1542b5a07a9d5` 开始。范围仅为既有检查器、测试辅助与本文；产品文案、UI、依赖、版本和根文档未改。总控负责整合与版本/状态同步，源码构建已转交 A，本线不再等待构建 SHA。

## 已确认的误报与来源

前批日志的 67 项提示已按主线 `f0008cf2049cc86b956dc9ae1e4ad0b39ff0c2d0` 只读复核：全部是 namespace 被检查器丢弃后的误报，没有由这些提示确认的真实缺键或错误 namespace。`gatewayBinding` 涉及 15 个键，`legacyOlumeImport` 涉及 55 个键，三个共用裸名称 `title/description/cancel` 重叠，合计 67 个不同裸键。五语均有非空字符串，两个 namespace 均已在 i18n 入口注册。

- 设置 → 通用 → 模型连接：`GatewayBindingSection` 使用 `useTranslation('gatewayBinding')`，包括 `errors.RESULT_UNKNOWN`、连接状态及授权表单。
- 设置 → 导入 → 旧版数据：`LegacyOlumeImportSettings/Section`、`LegacyOlumeProviderDrafts` 使用 `legacyOlumeImport`，覆盖副本选择、历史导入与旧渠道草稿。
- 同页旧定时任务草稿：`LegacyOlumeScheduleDrafts` 的 15 个 `schedules.*` 提示也属于 `legacyOlumeImport`，不是缺失的五语翻译。

原 [头像报告](avatar-presets-ui.md) 中“总控/D 正处理相关文案”的说法没有依据，在此撤回；D 的工作为 ASR 候选。无需根据这 67 项提示给 common.json 补重复文案。

既有工程来源仍锁定 Cindy `v0.1.115` / `6e12261af3121a1fc8f56a23481f3b99bb32787c`、Apache-2.0。本批修正本仓检查逻辑，不新增上游 UI/运行时移植。

## 改动与边界

| 路径 | 改动 / 采用状态 |
| --- | --- |
| `renderer/__tests__/i18nCompleteness.test.ts` | adapted-port：保留原 Vitest 检查入口；读取 `renderer/i18n/index.ts` 已注册的实际 resources/defaultNS/ns，按 namespace + key 检查五语。空的 KNOWN_MISSING 名单及其空检查移除，没有新增豁免 |
| `renderer/__tests__/i18nStaticCheck.ts` | 新测试辅助：复用现有 TypeScript AST 与符号绑定，避免把其他作用域或同名传输函数的 t 当作翻译。只建无库、无模块解析的内存 Program，不执行源文件，不做全仓类型检查 |
| 原有动态前缀与内联默认回归 | 保留行为：动态拼接不当完整键；默认值仅豁免当前调用，不能掩盖别处同 namespace/key 的缺键；复数候选仅在指定 namespace 内查找 |

支持直接 `useTranslation()`、字面量 namespace、数组默认第一项、导入/const 翻译别名、项目 i18n 实例的 `.t()`、显式 `{ ns: '...' }`、`namespace:key`、静态 keyPrefix 与普通插值选项。注册列表之外的词典不可用于通过检查；其他 namespace 的同名键也不可用于通过。未知绑定、动态 key/namespace、spread 选项、参数传入的翻译函数及跨文件 wrapper 记录位置与原因，不自动归入 common。

这不是完整的 i18next 静态解释器：不做跨函数参数传播、跨文件 wrapper 推导、可变对象的运行时追踪；自定义 i18n 实例、复杂 ns 数组覆盖、nsMode fallback、分隔符改写及 keyPrefix 与显式前缀组合可能未解析。未解析列表也包含名为 t 的非翻译函数，不能把其数量全称为未翻译 UI。检查通过只说明已解析调用通过。

## 验证

- Red：先给旧检查器增加明确 namespace 的最小用例，得到 **1 failed / 5 skipped**，它把 `gatewayBinding:title` 误作 `title`。
- Green：现有入口 **14/14 通过**，包含实际 renderer 扫描；最终完整单文件运行 **3.74 秒**，扫描用例约 **2.90 秒**。覆盖正确/错误 namespace、单语言真缺键、未注册资源、common/显式 ns、同名遮蔽、局部默认值、动态调用、自定义实例未解析和 Windows 路径规范化。
- 当前基线实际扫描 **8,764 个已解析调用**（其中 35 个有静态默认值）、**2,558 个未解析候选**：动态 key 1,579；未知绑定 971；动态/不支持选项 8。按调用计数，不与旧正则的去重 key 数量混算。
- 两个改动 TypeScript 文件 ESLint 通过；纯辅助模块定向严格 tsc 通过。完整 desktop typecheck 未运行，按分工由总控集中完成。Windows 路径用例为内存测试，不是 Windows 实机验收。
- code-simplifier 复核仅限本批：一个无 I/O 的辅助模块，资源查找与绑定解析分开；复用已有 TypeScript，不新增解析框架或产品运行时逻辑。未运行 UI 预览、完整桌面应用、真实服务或生产数据操作。

```bash
pnpm --dir apps/desktop exec vitest run \
  src/renderer/__tests__/i18nCompleteness.test.ts --maxWorkers=2
pnpm --dir apps/desktop exec eslint \
  src/renderer/__tests__/i18nCompleteness.test.ts \
  src/renderer/__tests__/i18nStaticCheck.ts
pnpm --dir apps/desktop exec tsc --noEmit --strict --skipLibCheck \
  --target ES2022 --module ESNext --moduleResolution bundler \
  src/renderer/__tests__/i18nStaticCheck.ts
git diff --check
```

默认诊断输出未解析原因计数与前十处位置；需要逐项审计时，在同一 Vitest 命令前加 `I18N_SCAN_VERBOSE=1`，输出完整位置列表。此开关仅控制检查器诊断，不改变通过条件。临时日志为 `.codex-audit/i18n-namespace-{red,green,final}.log`，关键证据已保存在本文。

下一动作：总控整合本提交，完成集中检查及根版本/状态同步。真实缺键应由后续具体证据触发修复；此次没有据误报修改产品资源。
