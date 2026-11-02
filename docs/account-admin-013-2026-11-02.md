# 账户 wrapper 与 0.1.13 兼容性修订（2026-11-02）

**历史账户路径修订（未安装）**：现已追加名片密钥三条固定动作，当前候选与安装/回退只见 [账户与名片管理报告](account-key-admin-2026-11-02.md)。下文保留 0.1.13 兼容证据，禁止直接安装旧 `ec399b817`。 旧 wrapper 把 `/var/lib/olume-cloud` 当数据目录；正式部署使用 `/var/lib/olume-cloud/data`，上层是 olume 的 HOME。只把 DATA 加上 `/data` 仍会因旧 `trusted_path(DATA.parent)` 要求 HOME 归 root 而失败。本次修正这两处合同，没有修改账户算法、根工作树、共享运维 helper 或 sudo 范围。

现在只允许固定 HOME 与 data 两层归 olume:olume、不可组写/其他用户写，上级 `/var/lib` 及其祖先仍须 root 控制；所有层均检查真实类型，拒绝软链。状态与额外锁检查指向 `data/state.enc`、`data/service.lock`。root 管理的配置仍由原 Node CLI 解析，Python 不读取密钥或解密账户库。

## 精确兼容证据

只读根 **0.1.13 / `fd6e5e210182bb9b6dbcf858797b7e95c9ec8eb0`** 的入口、账户 lifecycle、status、preflight、config；检查时根 HEAD 为文档提交 `2861453085cbd74b95306eea5de791a6840b2636`，这些文件与 fd6e5e210 无差异。使用既有 `/private/tmp/olume-cloud-0.1.13-fd6e5e210` 的精确发布物副本测试，核对 version/sourceCommit/sourceDirty=false 和 manifest 的每项 SHA；未重新编造该发布物或接触真实数据。

| 合同 | 0.1.13 证据与结论 |
| --- | --- |
| 发布入口/摘要 | `operations.mjs` 仍为固定单行 import；wrapper 的 current/manifest/两个入口 SHA 校验通过 |
| preflight | 原 CLI 返回 V5、无迁移、checked/stateCheck=checked，符合原 wrapper 条件 |
| 四操作 | 真实 Node 执行 create → disable → revoke-sessions → enable，输出字段与 wrapper 白名单一致；重复创建与已有实例锁仍拒绝 |
| 账户授权代次 | 根 `account-status.ts` 保留 `max(now, previous+1)` 与 restore 防回退；wrapper 透传同版 CLI，不维护第二份代次或修改结果合同 |
| 实际目录 | 修复固定 `HOME/data`；新增测试真实走祖先检查，允许 service-owned HOME，拒绝可写上级及错放 HOME 根的 state |
| 委派 | sudoers 未变，只 `(olume)` 四个完整命令；无 root、通用 Node/Python/shell、restore、任意配置路径或新增 systemctl 权限 |

采用状态为 `intentional-divergence`：OLUME 运维边界修复，复用现有 V5 CLI；不声称来自公开上游账户服务端。

```sh
PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH" \
  OLUME_ACCOUNT_TEST_RELEASE=/private/tmp/olume-cloud-0.1.13-fd6e5e210 \
  python3 -I -B deploy/alicloud/test_olume_account_admin.py
/usr/sbin/visudo -c -f deploy/alicloud/olume-account-admin.sudoers.example
pnpm exec tsc -p tsconfig.json
```

**19 项通过，12.431 秒，无跳过**；sudoers 语法、根 typecheck 通过。实际 CLI/加密文件/进程/管道/信号/锁测试在临时目录，主机 UID/所有权、systemd 安装状态模拟；不是 Ubuntu root/sudo 或真实账户操作验收。code-simplifier 复核保持两个固定目录的直接循环，无通用路径配置、缓存或新依赖。

## 后续候选与未验证项

本次账户单独候选曾为 wrapper SHA `aa894085ad940f3872ce17d53e2d81ba71820386334c2bf1ed04926c24858a3c`、四命令 sudoers SHA `fb909fbfabda9163bf2418f5f54e69b954dd378c7ffdc2b2594771e51e7a4632`。没有安装；现被 [账户与名片管理报告](account-key-admin-2026-11-02.md) 的七命令候选取代，旧安装步骤已撤下，避免把当前文件配上旧哈希。

未验证：Ubuntu 用户/目录实际元数据、当前 sudo 全局配置和输入日志关闭效果、真实 systemctl 输出、真实账户维护、真实客户端登录/撤销。没有读取实机配置/密钥、登录服务器、创建实际账户或部署本候选。撤销委派不撤销已完成的账户操作，也不是数据恢复。
