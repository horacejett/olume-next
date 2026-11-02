# 普通设备中继的最终会话核验

本批按总控提出的普通同账户 `ROUTED_KINDS` 双await竞态，交付基于根 `08ec661e4ba58fbe22f6855f3a2ac68a8323f84d` 的独立精确补丁。根运行时的改动只存在于补丁；未修改根/A工作树、版本、账户签名或部署配置。补丁及十文件前后摘要见 `docs/patches/session-delivery-fence-2026-11-02.{patch,json}`。它直接应用到上述已整合身份名片、keyring和scoped会话修补的根提交，不需要重放历史补丁。

上游基线仍为2026-11-02核验的 `makecindy/cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。普通帧消费者见 `packages/device-link/src/client.ts`，协议见 `packages/device-link-protocol/src/index.ts`；已有独立relay公开实现及测试保留在 `packages/device-link-relay`。本批是 `adapted-port` 的账户宿主会话边界修复，没有声称直接移植私有云后端。

## 行为和源码映射

| 行为 | OLume实现/验证 | 状态 |
| --- | --- | --- |
| 普通A→B及B→A中继须始终绑定有效会话 | `index.ts` 的 `currentForDelivery`；`service.test.ts` 双向撤销四项 | adapted-port |
| 最后一次异步来源鉴权结束后，来源和目的均为原有效路由 | `currentForDelivery`检查停止、closed、WS OPEN、access到期、移除中、同代route和同步session；过期、替换、断开BDD | adapted-port |
| 无分享/keyring时普通设备仍使用同一账户事实 | 必需 `DeviceLinkOptions.isSessionActive`；`runtime.ts` 无条件注入 `sessions.isSessionActiveSync` | adapted-port |
| scoped分享保留账户/成员/能力和授权代次 | scoped分支复用双方路由核验，同时保留原分享专用会话核验；sharing/direct/account/delegations回归 | adapted-port |
| 缺失核验器不能静默回退 | 构造器打开目录前拒绝；false、throw、Promise返回均不能投递 | intentional-divergence：配置收紧 |

旧普通路径先等待目的鉴权，再等待来源鉴权。第二次等待期间任一方注销，已取得的principal仍可能被用于投递。新增BDD用真实HTTP/WS连接，控制来源的第二次鉴权暂停；删去合成会话后再释放。维护间隔固定60秒，正常来源以同一连接FIFO的pong确认处理完成，撤销来源以原帧的错误回执确认，避免靠定时清理或sleep掩盖竞态。四项在未修补实现均失败，修补后通过；目的和来源注销均不收到迟到帧。来源access过期由既有异步鉴权断开4401，目的到期由最终投递检查拒绝。

`currentForDelivery`在最后一个await后检查两端；检查到send之间没有await。只读同步核验器返回值必须严格等于true。真实账户实现使用内存中的session事实，不触碰keyring；未初始化keyring且分享关闭的线上配置同样能使用这条路径。调用者遗漏核验器将明确失败，应接入当前账户事实后启动；不提供固定true兼容入口。分享配置可复用全局核验器，已有专用核验器仍保留额外限制。

## 验证与边界

```sh
node services/device-link/verify-session-delivery-patch.mjs /absolute/path/to/OLume-cloud
```

验证器在新的临时Git仓只读归档固定根提交，检查十文件before摘要，执行 `git apply --check`、应用补丁并核对after摘要，再借用已安装依赖执行：

- `tsc --noEmit -p tsconfig.json` 与 `tsc --noEmit -p apps/account-service/tsconfig.json`。
- `vitest run services/device-link services/runtime.test.ts --maxWorkers=2`：13文件263项全部通过，其中普通服务29项（新增12项）。
- 两个受必需配置影响的已有smoke脚本 `node --check`；仅修正合成会话接线，没有重跑浏览器/WebRTC和媒体实机smoke。

code-simplifier复核已完成：两个投递分支共用单一同步判断，测试和smoke复用各自真实合成会话Map，无新缓存、依赖、存储格式或重试循环。改动只涉及本批路径，既有来源帧、src覆写、远控开关、能力和分享代次校验均保留。

以上为macOS Node22上的合成账户状态和真实HTTP/WS验收。Linux/Windows未运行；本补丁无新增平台分支、Shell、原生依赖或打包资源。未启动Electron/手机、调用模型、初始化生产密钥或部署。该检查保证帧投递时有效性；已经发送的数据、已离线建立的WebRTC连接不由本批追溯撤回。共享任务云服务继续独立开发，未随本补丁开放新capability。

补充：扩大到独立relay包回归时发现 `packages/device-link-relay/olume/coexistence.test.ts` 是根服务测试范围以外的另一个构造器调用方。后续小提交仅为该合成账户夹具提供同一owner/region/device/session的同步核验，不修改运行时或原十文件patch。固定根+原patch+此夹具在 `pnpm exec vitest run --root .codex-audit/same-owner/stage/packages/device-link-relay --maxWorkers=2` 下4文件45/45通过。原263项与补充45项是不同范围，报告分别保留；总控整合时应一并带入此夹具修改。
