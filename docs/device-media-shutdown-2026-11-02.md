# 账户媒体成功上传后的停机保留

2026-11-02；候选 `codex/cloud-media-shutdown` 从已发布媒体 `25d49988825011285164e83308fc65d3f7c7188b` 建立（最初在根 `945b68af2` 上验证；该根基线尚未推送，因此将同一修复单独移到已发布基线上），只修改媒体适配及其测试/报告，不含 APNs，不修改根 runtime、备份、版本或部署。APNs 已独立提交 `018e53a99c5ebe3aea54eb263396c52dbd47fc58`。

## 原因与源码映射

本轮再次通过 GitHub release/ref API 确认 makecindy/cindy 最新正式版仍为 **v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`**，核对固定 LICENSE 为 Apache-2.0；原 LICENSE/NOTICE 保留。完整客户端、IPC、协议、存储、取消/恢复、平台与打包链继承 [媒体基线](upstream-account-media-2026-11-02.md)，本次重读原 MediaStore、原测试、适配层、鉴权包装、维护周期、runtime.close 与冷备测试。

| 行为 | 上游 → OLUME 源码映射 | 状态 |
| --- | --- | --- |
| 上传流、临时文件、rename/metadata、零长度 200 | 固定 `packages/device-link-relay/src/media.ts:receive` → 适配 `services/device-link/media.ts:runTransfer` 直接调用同类 | direct-port，原 23 个文件散列不变 |
| PUT 最终账户复核及停机 | 原公开内核无账户语义 → `current/runTransfer/cancel/close` | intentional-divergence，修复自有账户边界 |
| 周期鉴权、一次性 PUT、待提交读取 | 原预约/读取/清理 → `maintainOnce/handleBlob/presignGet` + `media.test.ts` | adapted-port，保留原 HTTP 合同并加提交屏障 |
| 200 后冷备恢复可读 | 原对象 metadata 恢复 → 根 `services/full-backup.test.ts` 的真实账户/HTTP/CLI 流程 | 本地合成链验证，部署未执行 |

原适配在 MediaStore 发出 200 后再 await current()；正常停机同时设置两层 stopped、取消所有 transfers，导致最后鉴权失败并删掉已经对客户端承诺成功的文件。根发现源目录和冷备恢复目录逐字节相同但 presign-get 404，符合这个删除发生在备份之前的竞态。

## 修复与边界

- PUT 对原内核提供一个无 socket 的标准 ServerResponse，只暂存原零长度成功响应；上传字节仍直接走原流式 pipeline，不缓冲文件，不覆写 HTTP 方法，不改原内核。GET/HEAD 继续使用真实响应。
- 内核落盘后，先校验真实账户和票据有效期、取消状态，再同步标记 committed 并向客户端发出 200；这三个步骤间没有 await。最终账户拒绝返回 403，停机/DELETE 取消则断流，均先清理对象后完成传输收尾。
- 已落盘但尚未最终确认的对象不允许 presign-get；重复成功 PUT 仍为 409，不能创建会误删已完成对象的第二次传输。
- cancel 忽略已提交或已经离开活动集合的传输，避免迟到维护结果回滚成功。真正的账户撤销在提交前仍拒绝；提交后的撤销阻止旧会话继续访问，已确认文件可由该账户其他有效设备重新预签名，不把账户撤销等同于删除全部历史对象。
- 正常停机仍等待在途流/删除/维护结束；在途 PUT 的 abort、DELETE、revoke、shutdown 继续清理临时文件。RAM 票据重启失效，文件和配额恢复语义不变。
- 保留原非 fsync 的落盘方式与 TTL；本修复保证正常受控停机，不声称断电/磁盘故障耐久。回退可关闭媒体配置保留目录；不推荐恢复旧适配的 200 后异步鉴权行为。

## BDD 与验收

新增 7 项：200 后立即关闭并重启读取；落盘/最终鉴权屏障上的 commit、shutdown、revoke、delete；维护鉴权跨越成功边界后的 shutdown/revoke。使用 Promise 屏障确定交错，未加 sleep，未放宽旧测试。先运行 4 项最终鉴权场景，旧实现均因 headersSent=true 而失败；修复后通过。

Node 22.22.3 / pnpm 10.33.2 / macOS；仅临时目录、随机合成账户、loopback，无依赖安装、服务器/真实客户端/付费调用。

| 命令 | 结果 |
| --- | --- |
| `pnpm exec vitest run services/device-link/media.test.ts services/device-link/service.test.ts services/runtime.test.ts --maxWorkers=1` | 根 `945b68af2` 基线上 56/56（媒体 32、设备 17、宿主 7）；发布基线媒体 32/32、宿主 6/6，设备 15 项单独复验结果见下 |
| `pnpm exec tsc -p tsconfig.json` | 通过 |
| `pnpm --filter @cindy/device-link-relay exec vitest run --maxWorkers=1 -t 'media relay'` | 固定原测试 2/2，另 43 项按名称跳过 |
| `node services/device-link/verify-media-client.mjs` | 原上传/下载/Range/完整性/删除通过，含 65 MiB 真正流式上传及独立 CJS 服务构建 |
| `node packages/device-link-relay/scripts/verify-upstream.mjs` | 原 23/23 文件未变 |
| 隔离根快照内 `pnpm exec vitest run services/full-backup.test.ts services/runtime.test.ts --maxWorkers=1` | 32/32（冷备 24 + 根当前宿主 8），包含原失败的 200 后立即停机恢复读取 |
| `git diff --check` | 通过 |

隔离快照位于 `.codex-audit/media-shutdown-integration/`：只读复制根当时已跟踪的工作内容，替换本候选媒体源码/测试，复用已有 node_modules。未修改根工作树；快照不是已提交或已部署版本。初次快照漏连工作区包 node_modules 导致缺少 zod，补齐已有依赖链接后上述 32 项通过，无依赖安装。根整合时仍需对最终合并产物复验，不能借此宣称已部署修好。

code-simplifier 复核：只增加票据 committed 这一明确边界，集中取消保护，保留原传输/收尾职责；没有加入新的任务框架、持久状态或无关重构。新增逻辑只用 Node 标准 http 对象，无 Shell/平台分支/路径变化；macOS 已测，Linux/Windows 与真实 Nginx/设备未实测。

发布基线复验时，与类型检查并行执行的旧 WS 到期测试出现 4408（idle）与 4401（token 到期）的时间竞争；该测试使用 70ms token / 80ms idle。媒体 32/32、宿主 6/6 通过，随后不改断言单独重跑设备文件 15/15 通过。此既有时间敏感项已在 APNs 报告记录，本媒体候选未改 WS 或其测试。两次基线的媒体源码/BDD diff 完全一致，类型检查再次通过。
