# 桌面插件账号登录超时

基线 `6d82850196247b8e4aa8c947e2a3f4c2395a14bb`，上游 v0.1.206 的 `994c3c7d210a86f2c09b154370521ec6da9611aa`（#24994，Kafeifei，Apache-2.0）。移入桌面登录回调、对应测试场景及五种语言的原版登录超时提示。

## 实际入口与适配

1. 「设置 → 模型供应商 → Antigravity → 登录本机 Google 账号」从 `ProvidersSection` 进入 `LocalPluginEngineProvider`。桌面预加载调用 `maker:plugin-engine:local-account-login`。该入口直接使用协议返回值，未启用上游通用订阅账号管理的异常传输。
2. `registerLocalPluginEngineIpc` 核对可信窗口、当前账号、可用引擎与浏览器登录方式。随后经 `loginPluginHarnessAccount`、注册表的 `loginAccount` 和 `registerGhostIpc` 内的 `callAccount` 到 `GhostNodeRuntimeBroker.handleRequest`。宿主无进展超时为 60 秒，有进度时仍沿用最长 11 分钟。未改变时间、许可、安装回执或本机账号范围。
3. 之前宿主的 `TIMEOUT` 在回调被丢成空值，协议只收到通用失败。设置页还会将插件自己返回的超时一并显示为通用失败。现仅为 `accountLogin` 保留 `timeout`。回调先复核账号代次及插件安装标识，设置页使用现有 `pluginLoginErrorKeys` 的精确映射。取消不报错，其他未知错误沿用原提示。界面不展示插件消息或代理内部细节。
4. 上游 `apps/host/src/plugins/runtime.ts` 在本地隔离 Host 无对应运行时。此项未新增独立 Host 插件登录、凭据或账号管理接口。

## 复核

从 `apps/desktop` 执行以下定向命令。

```sh
../../node_modules/.bin/vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/cindy-brain/__tests__/pluginHarnesses.test.ts \
  src/main/cindy-brain/__tests__/localPluginEngineIpc.test.ts \
  src/renderer/components/settings/__tests__/LocalPluginEngineProvider.test.tsx
../../node_modules/.bin/vitest run --maxWorkers=1 --minWorkers=1 \
  src/main/cindy-brain/__tests__/nodeRuntimeBroker.test.ts -t 'owner boundary change|stale owner|长任务续命'
```

- 修复前主进程回调和页面两项失败。修复后前三个文件 31 项通过，代理的超时、续期及账号边界 8 项通过。覆盖宿主超时、插件超时、工作进程退出、请求中途切号、安装版本变更、状态查询超时、取消及重试。
- 另在隔离目录复用现有假进程与测试夹具，把实际本地账号 IPC、注册表、生产回调接到真实代理及静默的模拟 stdio。虚拟时钟推进至 60,001 毫秒，一次登录请求返回 `timeout`。在 jsdom 以真实 i18next 资源分别点击五种语言的登录按钮，均显示对应文案，简体中文为「登录超时，请重新登录。」以上六项为本次临时联验。
- 按桌面 tsconfig 使用 TypeScript API 检查五个改动源文件与四个直接相关文件的语法和语义，通过。整仓类型由集成统一复核。未启动 Electron、真实插件进程或发起外部登录。
