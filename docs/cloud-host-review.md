# 统一云宿主独立只读审查

2026-10-31，专项 A。审查路径 `/Users/horacejett/Documents/OLume-cloud`，HEAD 为 `2c3b4586f2d2cf2d9bb649abf432d27e736fadf3`，对象为尚未提交的宿主与 cloud 打包扩展。未修改主线、未安装依赖、未运行缺少 B/C 模块必然失败的 typecheck/test/build。此报告写在 A 工作树，不表示集成验收通过。

## 确认的缺陷

### P2：部署 preflight 示例缺少必须的位置参数

`deploy/README.md:16` 当前命令为：

```sh
node --env-file=/outside/cloud.env operations.mjs preflight
```

`apps/account-service/src/operations-cli.ts:6` 对 preflight 显式传空 env，`operations.ts:26–29` 要求至少两个参数 `preflight <候选配置绝对路径>`。因此即使 `--env-file` 成功加载配置，示例仍会进入用法错误并退出 1，部署者无法按指引完成预检。建议改为：

```sh
node operations.mjs preflight /outside/cloud.env
```

这是静态可确认的命令合同不匹配；没有读取或构造用户的真实配置来运行该命令。

## 已核对的实现路径

- `runtime.ts:22–34,95–98`：账户锁先获取，模块创建失败的 catch 尝试关闭已成功创建的模块，再释放账户锁。单独账户的 `openFileStore` 已负责自身打开失败时清锁；本次未发现这段账户清理被直接遗漏。
- `server.ts:22–25`：监听端口异步错误会设置失败退出码并调用 runtime.close；与 smoke 中端口冲突检查对应。成功启动后 SIGINT/SIGTERM 复用幂等 close。
- `runtime.ts:53–67,75–89`：原始 upgrade socket 在异步鉴权前加入集合；不合法 target/停机中的新升级被拒绝；超时和 finally 都会 destroy 集合中的连接。不能只依赖 Node closeAllConnections 处理已升级连接，当前代码已补该路径。
- `runtime.ts:70–92`：停止监听后，并行启动模块 close 与 HTTP drain；排空计时器取消账户流并关闭 HTTP/upgrade 连接，最后释放账户锁。账户流仍通过现有 reader.cancel 解除挂起 read。
- `build-release.mjs:35–39`：cloud-server 与账户 server/operations 统一输出在 `apps/account-service/src/`。内联的 `config.ts` 所用 `../../../` 仍回到产物根，头像 `../resources/avatars/` 仍指向已复制的图片目录；没有把 cloud bundle 放到不兼容的根层级。
- `build-release.mjs:49–53`：cloud 模式提供 createRequire，使 ws 的 CommonJS Node builtin require 可用。锁定 ws 8.21.1 的 `lib/buffer-util.js:115–132` 捕获 bufferutil 缺失并保留 JS 实现，`lib/validation.js:136–150` 优先使用 Node isUtf8 并捕获 utf-8-validate 缺失；两个 external 是可选加速依赖，当前来源支持回退。
- `build-release.mjs:71–105`：esbuild 三个入口共用 metafile，许可证收集覆盖所有实际输入；ws/LICENSE 位于已安装包根，现有收集规则能够包含。根 LICENSE/NOTICE、预设头像来源 README 和内部协议包的 Apache 来源仍保留。是否在最终产物中齐全须在 B/C 合入后核验，不能把源码静态核对当成产物清单已通过。
- `build-release.mjs:141–152`：cloud 的 dirty 范围增加 services、协议包、root scripts/deploy/package.json，能标记本次宿主 WIP。standalone 与 cloud 使用同一散列/许可证算法，未新增另一套分叉构建器。

## 待集成核验，不预判为已证实的运行缺陷

读取时 `services/device-link/` 与 `services/companion-cloud/` 均尚未出现，不能核对构造失败内部清理、close 的实际合同和 pending 请求跟踪。以下是需要覆盖的明确条件：

1. **模块 close 与在途 HTTP 的次序**：宿主会立即调用模块 close，同时等待 HTTP drain。需要确认 B/C close 会等待已进入 handler 的持久操作，或取消并等待其完成，不能先释放模块写锁而让旧请求继续落盘。账户的存储 close 检查不能代替模块自己的边界。
2. **排空期限不等于所有 close Promise 的期限**：10 秒计时器只 abort/destroy 网络连接；`Promise.allSettled([...module.close(), httpClosed])` 本身没有超时。如果 B/C close 等待的握手/认证/任务不会随连接销毁完成，finally 和账户清锁仍会一直等。须结合实际 close 代码验证，不应直接在超时后释放仍有写任务的锁来掩盖未完成清理。
3. **异步升级和停机相交**：需要让鉴权/升级处于 pending 时发起 close，验证 socket 关闭后不会迟到建立 WS/presence，不留下可重新使用的旧身份，不产生未处理 rejection。现有 socket 集合是必要措施，但不能替代模块在 await 后检查关闭状态。
4. **部分启动失败**：在账户锁成功、B 成功、C 构造失败时，验证 B 和账户都释放锁；随后同目录再次启动成功。现有双开测试只验证账户根锁被占用，未覆盖此后半程失败。
5. **产物 WS 与上传入口**：当前 cloud smoke 只额外验证 `/api/device-link/devices` 和 `/v1/me` 的 401/200。它仍主要执行账户 SSE/恢复演练，没有真实 bundle 内 WS hello/注销/待握手 SIGTERM，也没有超过 16 KiB 的伙伴附件上传。源码 runtime.test.ts 的设备 WS 测试不能证明 bundle 的 ws 分支、可选依赖回退和模块正文路由可用。

`runtime.test.ts` 已包含同端口真实 PKCE、设备/伙伴身份隔离、退出后访问失效、双开/重启及设备删除链路。这些是有价值的集成覆盖，但当前未运行，不替代以上生命周期场景。

## 审查快照

以下 SHA-256 对应本次读取结束时的 WIP；主线可能继续变化，复验需先核对差异。

| 文件 | SHA-256 |
| --- | --- |
| services/runtime.ts | `57a33094a2dedc540748b54908c55d4f65f9e5744a42e4b83033fb2580ab9c39` |
| services/server.ts | `0ad526845ac5037010f6d9a49486099d82ec078eb48a65b903b59f8a95d7076c` |
| services/runtime.test.ts | `0bbc8c176879307a86afba114657513f2c4b4b60342984ada179b259a8150ed5` |
| apps/account-service/scripts/build-release.mjs | `77e4aaa5206ec3c6d014c281314989d533f010737964b332c64ea5470adbd40c` |
| apps/account-service/scripts/deployment-smoke.mjs | `28157c7ea8c426a09e53ce1c8bbcd0e3af79c118284f1e06c93a797fbe5d8dbf` |
| deploy/README.md | `6a1d270ea868f1a6c6b3c97cffd3716f4c878a7af91d197352e88a8fdcdddd02` |

当前结论：1 项确定的部署文档缺陷；核心路径静态核对未发现可直接确认的资源/打包错误。模块生命周期和真实产物联动仍未验证，待集成后再做有针对性的独立合成复验。没有启动 Electron/手机、联系真实网关/模型、读取生产数据或执行部署。
