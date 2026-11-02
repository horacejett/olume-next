# 云25市场宿主、构建与全冷备独立审阅（2026-11-03）

A 只读审阅根提交 `aa6921419e2a44aa6807e45b5ec26a654d889cd8`，未编辑根共享入口、配置或部署。发现两项 P2 配置兼容缺陷；6 项独立边界验证为 **3 通过 / 3 失败**，不能按根先前45项通过宣称所有配置均已验收。根已收到即时复现路径并暂缓实际切换；以下保留原始缺陷基线；根修复已提交为 `aadb8983c217b9f3194b6151efa3e4d8cd6f6d35`（云26），A 对该干净提交重新运行相同6项验证全部通过；最终提交绑定见末节。

上游仍为已锁定的 Cindy v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998` / Apache-2.0。此次审阅的是 OLUME 自有宿主和备份接线；市场公开协议、包读取实现及 direct-port/adapted-port 映射沿用市场专项，不宣称获得私有上游后台源码。审阅来源与关键文件 SHA-256 见 [manifest](market-root-review/manifest.json)。

## P2：合法公开地址写法使冷备失败

- 来源链：`apps/account-service/src/config.ts:14` 的 `serviceUrl()` 接受根 URL 并返回 `url.origin`；`services/runtime.ts:105` 用该值建立市场 authority；`scripts/full-backup.mjs:347` 却把环境原文直接传入市场校验器。
- 输入 `https://market.example.test/` 或 `https://MARKET.example.test:443`，合成账户和有效市场状态可正常打开并关闭；运行时 authority 均为 `https://market.example.test`。
- 预期：采用与运行时相同的身份规范化规则，完整冷备 create/verify 成功。实际：create 在 `validateState()` 报 `MARKET_STORE_IDENTITY_MISMATCH`，不产生完成备份。规范输入 `https://market.example.test` 的对照用例通过，独立发布包 verify 也通过。
- 建议：备份复用账户的根 URL 校验/规范化约定，不能只改既有 state.json 的 authority 或放松状态身份比较。补测尾斜杠、主机名大小写、默认端口等被配置层明确接受的等价输入。
- 原基线状态：`blocked`；根修复工作树已复验关闭，见末节。按部署示例的规范地址不触发；不能据此忽略合法配置的灾备失效。

## P2：启用市场后 localhost 开发配置无法启动

- 来源链：账户 `serviceUrl()` 接受 `http://localhost:8787`，旧宿主 `pluginMarket:false` 可以启动；`services/plugin-market/model.ts:66–72` 的显式回环 HTTP 白名单却只有 `127.0.0.1` / `[::1]`。
- 输入同一有效配置、同一合成数据目录。预期：启用市场仍接受既有 localhost 开发地址。实际：`createCloudRuntime({pluginMarket:true})` 报 `INVALID_PUBLIC_URL`；统一 `services/server.ts` 已固定启用市场，因此整个服务启动失败。
- 建议：明确统一账户和市场的回环地址合同，保持只允许显式回环 HTTP；不得扩展到任意 HTTP 主机。
- 原基线状态：`blocked`；根修复工作树已复验关闭，见末节。正式 HTTPS 地址不受该输入影响。

## 已验证和现有限制

| 链路 | 独立证据 | 原基线状态 |
| --- | --- | --- |
| 规范地址的有效市场状态 → 全冷备 → 独立 bundle verify | 使用实际账户 bootstrap、宿主、状态存储和冷备发布包，临时目录全程合成 | 通过 |
| 市场 socket 绑定失败 → 关闭已启动模块 → 释放自身锁 → 清除合成障碍后重开 | 遗留 socket 文件保持原样，service/companions/object/market 四类锁全部释放 | 通过 |
| 构建 → 固定审核入口 → manifest 摘要与许可证 → 本机控制 socket | 真实 Node22 独立 `market-review.mjs` 返回空待审列表；entry/bundle/backup SHA 匹配，jszip/gray-matter/zod 带许可证 | 通过 |
| 等价公开地址写法 → 全冷备 | 上述两个独立失败用例 | blocked |
| localhost 开发配置 → 启用市场宿主 | 上述独立失败用例 | blocked |

静态审阅确认：备份先逐文件解密认证、计算实际摘要，再把已核验元数据交给市场引用校验器；加入市场独占锁，忽略明确的临时文件与 socket；只允许新目标恢复，不覆盖已有目标。宿主使用正式账户 authenticate/profile/membership 适配，市场目录为 `<dataDirectory>/plugin-market`。构建将市场备份校验器打入独立产物，审核入口内容与 wrapper 固定合同相符。以上不扩大到本轮未运行的全部行为覆盖。

现有限制保持：空目录旧快照无法推断快照之后的下架、撤销或投稿授权变更，须恢复前核对；清空账户会话不等于恢复后续市场决策。Unix 审核入口不支持 Windows，socket 路径有按字节的长度上限，macOS/Linux 验证不能外推。每次 current 更新都会关闭旧批准记录对应的全部九个委派动作，包括只读动作；须按既定管理员流程安装匹配 CLI 与批准记录，不能自动放宽或回退。A 未操作生产审核、安装 sudoers、访问真实账户或执行真实插件。

## 可重复验证

[review.test.ts](market-root-review/review.test.ts) 是便于根复验的相对路径版本；须在已包含市场源码的根 checkout 使用显式配置运行：

```sh
pnpm exec vitest run --config docs/upstream-parity/market-root-review/vitest.config.ts
```

A 实际使用 Node `22.22.3` / macOS arm64、Vitest `3.2.7`，命令：

```sh
node node_modules/vitest/vitest.mjs run --config .codex-audit/market-root-review/vitest.config.ts
```

实际执行的审计副本从固定快照加载 full-backup，其余导入固定 commit 的根源码；执行前后所审文件散列无变化。完整原始输出 `.codex-audit/market-root-review/integration-review-final.log`，82 文件快照清单 `.codex-audit/market-root-review/manifest.json`。两轮有重叠，最终只计6项，不累加次数。测试使用临时合成密钥和账户、空市场状态；不冒充真实用户提审/审批或生产恢复。根45项及双平台发布 smoke 为根的其他证据，不计入A独立通过数。

有限 code-simplifier 复核：测试复用一个短路径 fixture 和正式构建/存储入口，避免重新实现账户、状态或审核协议；不在只读审阅期间重构共享生产代码。


## 根修复的独立复验

根仅导出账户原有 `serviceUrl()`，冷备在市场身份比较前调用该函数；市场 HTTP 白名单只补入既有 `localhost`，未允许任意 HTTP 主机。A 未修改这些共享文件。2026-11-03 02:54，本地相同 Node22/Vitest、相同6项断言再次运行，结果 **6/6 通过**。依赖正式 build-release 生成的新 bundle，实际审核 CLI 和备份 verify 同样通过；未以断言放宽取得绿灯。

本次是根待提交工作树的验证，关键文件 SHA-256 已记录在 manifest 的 `fixedVerification`，执行期间无变化；不能将 WIP 结果写成某个尚未生成的发布 commit。原始日志为 `.codex-audit/market-root-review/integration-review-fixed.log`。本轮未操作 Ubuntu、生产配置或安装入口，最终干净发布与双平台验收仍由根负责。


2026-11-03 02:55:55 对正式 DCO 提交 **`aadb8983c217b9f3194b6151efa3e4d8cd6f6d35`** 再次运行相同6项验证，**6/6 通过**。执行后根工作树干净，所审修复文件散列与前述 WIP 验证完全一致；记录见 manifest 的 `committedVerification`，日志 `.codex-audit/market-root-review/integration-review-aadb8983.log`。两项缺陷的本地独立复核已关闭。部署状态及 Ubuntu 最终包仍以根的专项验收为准，不由本报告推断上线。
