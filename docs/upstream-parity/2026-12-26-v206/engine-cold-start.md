# 桌面内核冷启动与版本复查

基于 OLUME `81eed13224b01c2e686af3bc27980af6a2a814a9`。上游 v0.1.206 固定在 `ac1bb38cef9b53ef2f06cd29d8c39d88d8a19d87`，已核实包含 #16885 `724bf4c6d8a6e324cf2b1fddeea3ef32faf4387a`。复用该补丁在探测、版本 IPC、关于页的实现和三个测试文件中的四个原用例。保留本地严格首行解析、受管版本来源与厂商发行信息区分、Pi 选择和进程隔离。

## 入口与启动依据

- `src/main/bootstrap-electron.ts` 的 `check-environment` 依次检查 Claude Code、Codex、Pi。前两者必须返回就绪路径，Pi 仍为可选。Windows 随包资源从 `tools/agent-runtimes/manifest.json` 和当前架构的可执行文件及配套文件识别。
- `src/main/agent-binaries/index.ts` 的 `prepare` 在采用随包版本时单独读取进程输出，核对清单版本、路径和配套文件。严格检查继续要求版本完全相等。关于页的历史显示值不参与启动。常规受管安装、Linux 专用校验时限和更新器未更改。
- 探测默认等待 20 秒。记录 `bundled_runtime_timeout`、`bundled_runtime_aborted`、`bundled_runtime_missing` 或 `bundled_runtime_invalid`，失败撤销该次就绪路径。若启动前清单所需文件已缺失，日志记缺件文件名，继续原受管仲裁，保留后续故障原码。验证中移除配套文件也会阻止就绪。
- `src/main/maker-ipc/binary-version.ts` 仅为同一可执行文件合并在途的关于页查询，完成或失败均清理。进程返回时再核对当前路径与可用性。短暂超时保留已知版本并停用更新操作，确实不可用时显示未就绪。不会借授权外的窗口发起新查询。
- Linux 无随包候选或显式更新时不再为随包仲裁重复扫描回退目录。主线原文件单测复现两项失败，修复后原 Linux 入口 22 项通过。

## 验证

原上游测试先在旧实现上复现超时分类、重复拉起子进程和瞬时失败丢版本三项问题。六文件补丁落地后首轮 72 项通过。增加 OLUME 边界测试后又发现取消后迟到成功、随包文件失效和旧路径缓存等问题，修复后执行下列定向回归。

```sh
CINDY_PI_BINARY_UPDATE_SMOKE=0 pnpm --dir apps/desktop exec vitest run --maxWorkers=1 \
  src/main/agent-binaries/__tests__/ \
  src/main/__tests__/agentBinaryLinuxPrepare.test.ts \
  src/main/maker-ipc/__tests__/binaryVersionIpc.test.ts \
  src/renderer/components/settings/__tests__/AboutSection.binaryVersions.test.tsx
```

19 个文件，276 项通过，1 项联网下载 Pi 的自选测试未运行。使用桌面 tsconfig 的 TypeScript 编译器对 9 个改动文件做语法和语义检查，诊断为零。品牌术语检查、测试规范检查和 `git diff --cached --check` 均通过。整仓类型检查由集成轮执行。

在 macOS arm64、Node v22.22.3 隔离临时目录内用真实合成子进程执行 `--version`。同一脚本等待 6500 ms 后输出 `codex-cli 1.0.0`，旧实现 5006 ms 失败，候选 6535 ms 通过。延迟 40 秒的脚本在 20007 ms 被终止并识别为超时。主动取消在 2002 ms 返回 AbortError。四个隔离的 CODEX_HOME 均已删除。

Windows 覆盖合成 x64 随包目录、模拟 12 秒冷启动、错误版本、取消、超时及配套文件缺失，另有 x64 与 arm64 打包目录合同测试。未启动 Electron，未验证 Windows 真机或原虚拟机，尚不能确定 0.0.63 首启失败的实际原因。后续应在原环境全新安装候选包，核对内核失败码、首次开启和再次开启结果。未接触用户数据、在用服务、更新器、系统授权或计费。
