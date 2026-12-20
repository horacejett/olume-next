# 语音核心与 Pi 启动检查

核验于 2026-12-20，基于桌面 `756e9dc19a`，本次变更在 0.0.65 签名后完成，未进入该安装包。

## 源码与差异

- [上游 Pi 启动修复 #21674](https://github.com/makecindy/cindy/commit/fe024846bd) 的入口判断和集成用例直接移植。用 Node 的文件 URL 处理路径，并比对实际路径，避免从包含井号、百分号或符号链接的路径启动时无输出。保留现有命令行协议和仅导入时不启动的行为。
- [上游语音核心](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/packages/voice-input-core/src) 按 Git 对象取回并核验 68 个源码及测试文件。对照上游，仅修改默认听写提示中的产品名并加一条品牌断言。保留词典同步历史键前缀，避免丢失旧版别名删除记录。包版本沿用 OLUME。许可证及 NOTICE 沿用仓库内声明。
- 对应 [#19296](https://github.com/makecindy/cindy/commit/9bee6c00eb)、[#19621](https://github.com/makecindy/cindy/commit/21e97b7fbc)、[#20237](https://github.com/makecindy/cindy/commit/8d3f0599f2)。语音核心支持分段整理、英文词内别名保护、复用本地声学特征计算结果，以及混合 ASR 提供方与回退。现有桌面沿用原供应商设置。没有启用额外录音上传、云端识别或收费通道。混合识别选择、宿主及 H5 入口仍待联调。

## 验收

1. 先跑上游新增用例，Pi 版本命令返回空字符串，声学首帧对数计算 20,562 次而期望 338 次。替换后两项均通过。真实 Pi 产物在带特殊字符的目录及链接下运行，均返回管理器 0.1.5、协议 1。
2. Pi 管理器类型检查与 316 项测试、语音核心类型检查与 383 项测试通过。桌面完整类型检查通过，107 个语音相关文件共 1,368 项通过。未连接真实语音供应商。
3. 单独把旧版 22 个测试文件放在新语音核心旁运行，305 项中 302 项通过。旧提示断言要求旧品牌，已用 OLUME 断言覆盖。两项旧停顿断言要求每次重发完整文本或回退已整理前缀。新版增量用例分别核对第三句独立发送、保留首句整理结果和补说的尾句。记录这些预期差异，不能将旧套件记成全绿。

从仓库根目录使用 Node 22 与 pnpm 10 复验。

```sh
pnpm --filter @cindy/maker-pi-manager build
pnpm --filter @cindy/maker-pi-manager bundle
pnpm --filter @cindy/maker-pi-manager test
pnpm --filter @cindy/voice-input-core build
pnpm --filter @cindy/voice-input-core test
pnpm --filter desktop typecheck
(cd apps/desktop && pnpm exec vitest run --maxWorkers=3 --minWorkers=1 $(rg --files src | grep -Ei '(voice|dictation|speakerGate|[Aa][Ss][Rr]).*\.test\.tsx?$'))
```

## 调度心跳与休眠观测

[调度修正 #20959](https://github.com/makecindy/cindy/commit/42ff06606b) 的四个新增用例在原实现均失败。调度心跳过去将全部长间隔写成系统休眠。现将有休眠事件、未发生休眠和无观测依据分开记录，不改变原有时间补偿、并发占位和任务超时判定。

- 复用 [上游休眠状态机](https://github.com/makecindy/cindy/blob/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036/apps/desktop/src/main/sleepAware.ts)、电源事件订阅、事件回放和调度选项，接到当前桌面启动及调度器构造。按平台默认值，macOS 仅观察，其他平台没有信号时记录未知。退出时停止观测。
- 以实际电源诊断、语音释放与调度观测三个入口验证一次挂起只增加一个底层监听。其他窗口与锁屏模块未全量改造。未接强制暂停、网络恢复控制和独立 Host，也未执行真实睡眠、解锁或旧定时任务。
- 调度器类型检查和 292 项测试通过。桌面调度、电源、语音释放及睡眠事件回放 34 文件通过 750 项，限 Windows 的 taskkill 用例跳过。此组在 0.0.65 冻结后完成。

```sh
pnpm --filter @cindy/maker-scheduler build
pnpm --filter @cindy/maker-scheduler test
pnpm --filter desktop exec vitest run --minWorkers=1 --maxWorkers=3 src/main/__tests__/sleepAware.test.ts src/main/__tests__/powerMonitorHub.test.ts src/main/__tests__/powerWakeDiagnostics.test.ts src/main/scheduler-host/__tests__ src/main/voice-input/__tests__/powerReleaseNotifier.test.ts
```
