# 已有自建中转的 Agent-Net 初始化文件导出

基于桌面 `1b23743629`。复用上游 v0.1.206 的 #24712（`8d8dad59f1d34b8aa90cd6cc67a595a9df95ded4`，kafeifei，Apache-2.0）原始导出处理、命令解析、五语文案和测试。保留现有项目许可与署名。

## 使用和实现

在「设置 → 远程连接 → 中转服务」展开已完成的「我的服务器中转」，点击「导出 Agent-Net 初始化文件」，在系统保存窗口选择目标位置。默认文件名为 `agent-net-bootstrap.json`。即使当前使用官方中转，也可导出该电脑已完成部署的自建中转。操作不切换路线、不连接服务器、不部署或重启服务。

- 入口经过 `RemoteControlSection → RelayServicePanel.DeploymentCard → useSelfHostedRelayState → preload.selfHostedRelay.command → registerSelfHostedRelayIpc → exportAgentNetBootstrap`。本地只保存一条服务器部署记录，按传入的 relayId 精确匹配。沿用主进程原有本机命令分发和受信窗口检查。上游多部署列表、独立宿主命令转发不在本次变更内。
- 主进程只接受命令名与符合格式的部署 ID，保存路径由原生窗口决定。选择前后均要求登录和系统安全存储可用，重新读取部署凭据并核对主人公钥。账号代次变化、切换本地模式、授权失效、记录不匹配均拒绝。取消时不会调用初始化函数。
- 沿用已有 `ensureOwnerAgentNetBootstrap`。用户确认保存后，若尚无主人证书或需要续期，会按原流程在本机安全存储创建或续期。有效证书复用。只导出网络 ID、名称、根公钥和逐字段列举的主人证书，证书含账号标识、设备标识、公钥和签名。凭据、令牌、私钥和密钥种子不进入文件。新建文件请求权限 0600。保存失败返回通用错误，不回传路径。
- 已核对已有消费者 `packages/agent-net-relay/src/cli.ts` 读取 JSON 和 `server.ts` 验证主人证书、网络归属。未更改原密钥处理或算法。

## 2026-12-26 验证

- 在原注册入口先复现导出命令返回 `INVALID_PARAMS`。改后对 `selfHostedRelayRuntime.test.ts`、`agentNetRuntime.test.ts` 执行定向 Vitest，18 项通过，另 57 项未选。覆盖原有部署回报和中转归属、受信窗口、跨账号及切回、取消、错配证书、拒绝外部路径、重复导出和保存失败。用固定合成样本核对设备互联与 Agent-Net 两端的公钥一致、原有证书校验通过、第二次读取不改写存储。
- 增量 TypeScript 5.9.3 严格检查改动的 5 个源文件，0 错误。
- 全局 `pnpm ui:check --changed=HEAD --engine chromium --theme all` 在扫描已有其他页面时遇到 7 处测试桩缺少导出，涉及 `useRemoteBots`、`useDeviceLinkDeviceList` 等。单独使用 `ui:check --entry` 挂载本次真实组件，简中明暗两种主题 2/2 通过，已查看总图。另经离线 Chromium 挂载组件、状态钩子和模拟 preload，简中、繁中、英语、日语、韩语共 15 场景通过，检查点击、键盘、仅发送一次指定 ID、错误提示、未完成部署不展示、窄屏和溢出。
- 本次只在内存中模拟对话框、文件、账号、凭据与部署，不生成真实部署材料。未启动 Electron，未实测系统保存弹窗、钥匙串、真实中转导入或生产用户环境。

定向复验命令

```sh
pnpm --filter desktop exec vitest run --maxWorkers=1 src/main/device-link/__tests__/selfHostedRelayRuntime.test.ts src/main/device-link/__tests__/agentNetRuntime.test.ts -t 'bootstrap|export|trusted local|native dialog|original owner|mismatched owner|missing owner|revalidates login mode|远端转发|保留登录凭证|delayed uninstall|does not clear a new account'
```
