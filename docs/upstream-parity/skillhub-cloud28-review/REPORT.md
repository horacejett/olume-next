# cloud28 SkillHub 根接线独立审查（2026-11-03）

**结论：所审快照没有复现阻断接线的缺陷。5 项独立验收全部通过；完整产品/生产可用性不在本结论内。** 根源码只读，所有运行和新增测试都在 A 工作树的忽略目录隔离副本中完成。未安装系统规则、切换 current、调用真实账号或第三方服务。

## 固定对象与证据

- 根目录 `/Users/horacejett/Documents/OLume-cloud`；实际 HEAD `bb8fb7687423de5296d946600f62239e11fb0dce`，并非仅凭委派消息中的旧 HEAD。2026-11-03 03:46:19 +08:00 读取 1002 个受版本管理或当时已列出的非忽略文件，复制后逐一复核没有复制期间变更。
- 根当时有 13 个 tracked 修改和 2 个新增 smoke 文件；[snapshot.patch](snapshot.patch) 保存相对上述 HEAD 的精确增量。里面还包含根并行的伙伴修复，以保持实测快照一致；本报告不评价该伙伴修复。
- [snapshot.json](snapshot.json) 记录实际状态、71 个相关文件 SHA-256、补丁摘要及完整本地清单摘要。完整清单位于 `.codex-audit/cloud28-skillhub-review-2026-11-03/snapshot.json`，SHA-256 为 `3b7fb672f095010e3c44793659ade213d6b178275903394c9fd6da6182d3971c`。收口时根 HEAD 与重点 10 文件散列仍一致。
- SkillHub 消费者/规则来源保持 Cindy v0.1.121 `727afb1ad6902176e2ec55254154b900c489a998`、Apache-2.0；C 的来源指纹、原测试和私有后端缺口见根 `docs/skillhub-baseline-2026-11-03.md`。本审查只验证根接线，未重新移植上游实现。
- 本副本生成的 bundle 用于实际 CLI/HTTP/加密冷备验证；因副本位于 A 工作树中，构建器读取的 Git 元数据不是根候选版本。本结果**不是根同 SHA 干净发布包验收**，该步骤仍由 root 在最终提交后执行。

## 行为、源码与独立验证

| 重点 | 核查路径 | 结果与范围 |
| --- | --- | --- |
| 停机锁与正在上传的对象 | `runtime.ts:close/closeSkills` → review control close → SkillHub close → repository work 收敛 → writer lock → account close | 真实慢 PUT 写出 `.tmp`、审核 socket 保持半条指令时开始停机；审核连接断开，上传临时文件清除，根/技能/插件锁和 socket 均释放；同目录可重新启动。`adapted-port` 接线验收通过 |
| 审核 socket 启动失败 | runtime 构造 catch 与 SkillHub/store/review-control | 预先占用实际 Unix socket，启动稳定报 EADDRINUSE；本次账户、伙伴、对象、插件、技能锁全部清除，外部占用 socket 保留。没有误删别人的监听入口 |
| 会员 ID 与 scope | `sessions.readMembership` 调 requireActor，从当前账户正本返回 id/kind；identity/catalog/tickets 每次复核 | 真实 PKCE 登录 alice/bob，内部 owner/sub 与 membership 分开。待审内容对 bob 的 native/market/team 六类查询全拒绝；批准 public 后仅 market 放行，批准 private 后仍不可被 bob 读取。覆盖详情、文件清单、文件正文、scan、版本、下载 |
| 全冷备与实际 ZIP | root `lockSource`/scanData/checkSkillHubBytes → C inventory/validateSkillHubBackup | 已有根测试覆盖实际审核 CLI、批准下载、归档、独立 bundle verify、复制恢复、旧会话/票据失效。新增：改真实 ZIP 并重算 size/zipSha 后，仍因 folderHash/文件清单不匹配拒绝；同长度非 ZIP 加正确 hash 也拒绝；任意 `operator.tmp` 不被瞬时文件规则吞掉。失败无 COMPLETE，源锁释放 |
| 空目标安全决定限制 | root newTarget 拒绝所有已有目标；恢复仅读快照 | 实际先备份 approved，再通过真实审核 socket revoke；恢复到全新目标后，旧源保持 revoked，目标仍为快照 approved，新登录可下载。旧票据已失效。这是明确的恢复边界，不应写成“所有安全决定已恢复” |
| 构建/入口 | server 显式 skillHub=true；build-release 打入 review CLI 与 full-backup validator；deployment-skillhub-smoke 走真实产物 | 库默认关闭、发布 server 显式启用，HTTP 不提供审核管理权限。实测同 UID 私有 socket、CLI、字节下载与加密冷备；最终干净发布物、Ubuntu、新 CLI schema3 未在本快照验收 |

## 可复跑用例与结果

新增用例在 [runtime.case.ts](runtime.case.ts) 和 [backup.case.ts](backup.case.ts)。它们复用固定根测试的登录/建库/真实发布构建夹具，未替换业务函数、网络或校验器。`prepare-tests.mjs` 在写入前核对 71 文件摘要，拒绝向根工作树写入，已有不同文件也拒绝覆盖。

复跑时先从 `bb8fb7687423de5296d946600f62239e11fb0dce` 建立隔离 checkout，在那里应用 `snapshot.patch`，使用锁定且已安装的依赖，然后执行：

```sh
git apply /absolute/path/to/skillhub-cloud28-review/snapshot.patch
node /absolute/path/to/skillhub-cloud28-review/prepare-tests.mjs /absolute/path/to/isolated-checkout
node node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts services/audit-skillhub-runtime.test.ts services/audit-skillhub-backup.test.ts
node node_modules/vitest/vitest.mjs run --config audit.vitest.config.ts services/runtime.test.ts services/full-backup.test.ts services/skillhub-cloud/http.test.ts services/skillhub-cloud/backup.test.ts services/skillhub-cloud/review-control.test.ts
```

macOS arm64 / Node 22.22.3 / Vitest 3.2.7：

- 原专项 HTTP/审核/backup：3 文件 **21/21**。
- 根 runtime/full-backup：2 文件 **53/53**，含实际产物构建和加密恢复，25.66 秒。
- 独立验收：2 文件 **5/5**，03:49:18 开始、3.93 秒。共 7 个不同测试文件、79 项，不重复累加。
- 原始日志为忽略目录下 `baseline-tests.log`、`host-backup-tests.log`、`independent-tests.log`。首次隔离运行缺少 workspace 内部包链接，两个根 suite 未收集；仅补齐隔离目录依赖链接后复跑 53 项全绿，没有改实现或断言。此依赖准备错误不列为根缺陷。

## 未覆盖与后续边界

此次没有新增可复现代码缺陷；不据此宣称无风险。scope/会员/锁/真实字节冷备已有证据；schema3 管理增量尚未进入所审快照，须单独复验。SkillHub 专属受限系统 wrapper/安装器尚未实施，本批也未修改 market26 待安装文件。

空目标恢复后的密码、账户停用、技能撤回/下架等快照之后决定仍须在切换前人工或受控流程核对，不能靠 sessionsRevoked 或旧 URL 403 代替。没有 Windows/Linux、真实原生 UI、线上切换、代理 200 MiB 或同 SHA 最终发布包验证。源代码不新增平台 Shell/路径，但 Unix 审核控制面 Windows 明确不支持。

code-simplifier 局部复核仅整理独立用例与快照生成入口，不改根实现、版本、README、AGENTS 或共享配置/备份。
