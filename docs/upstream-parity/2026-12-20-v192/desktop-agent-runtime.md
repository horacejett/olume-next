# 桌面模型与内核补查

上游 [v0.1.192](https://github.com/makecindy/cindy/tree/1387bd356f1a3b21d3d7a3a6e50fecc3fcbab036) 的 Apache-2.0 代码及测试，沿用仓库的 LICENSE、NOTICE 和来源记录。对应的 Pi 目录见 [版本及供应商核验](./pi-runtime.md)。

## Codex 命令行和模型目录

- 桌面本地任务使用 Codex 时，`maker-host/index.ts` 获取实际启动路径。对于下载到本机受管目录的包，使用上游 `codex-cli-launcher.ts` 与 `tools/codex-package/codex-path-launcher.sh`，仅补入口或更新带有 OLUME 标记的旧脚本，不覆盖厂商文件。Windows 的 `runtime-configs.ts` 延迟检查受管目录，在 ripgrep 后加上完整包的 `bin`。不改全局 PATH。
- OLUME 另有随包离线内核，macOS/Linux 由 `forge-agent-runtimes.ts` 在签名前写入同一脚本，复制后复查执行权限。运行时不改动签名目录，不变更本批主线维护的 0.178.0 固定版本和官方下载。
- 已有 Codex 订阅的用户打开工作台或完成授权时，按实际内核包清单核对模型目录。目录缺失、不可读、版本落后或超过 24 小时，走原有 `refreshAgentLocalModels('codex', { credentialMode: 'oauth-bearer' })`。本代刚成功的 live 查询不会因缓存尚未回写重复发起，换号后旧响应不能广播。用户自配供应商及 OLUME 官方通道不走该订阅补拉。
- 定向桌面类型检查 14 文件通过。Vitest 覆盖 agent-binaries、Codex 目录与补拉、运行时配置、供应商切换、Pi 入口、二进制版本 IPC 等 29 文件，467 通过，1 项联网下载测试按原开关跳过。六种目标平台使用合成目录，另用临时脚本验证带空格路径及参数透传。未访问用户配置、真实账号或模型，未打包、签名或实测 Windows。
- 当前可用的是随包安装、启动和登录后补拉。后台无重启热更还依赖更新清单通知、正在运行的宿主切换及重载，不能用以上验收代替。
