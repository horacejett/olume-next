# 云 0.1.26 到 0.1.31 的升级与市场安装

2026-11-10 北京时间。线上 `c.olume.cn` 仍运行 `0.1.26-aadb8983c`。云宿主和 TURN 均 active。两个市场的管理员入口仍待安装。已将核验过的 `0.1.31-19788acab` 放入发布目录。

## 两个固定产物的升级演练

新版 `deployment-smoke.mjs --cloud --from-release <旧绝对目录> --release <新绝对目录>` 启动旧产物，在隔离的回环环境写入合成账户、会话、群、媒体和已上架插件。先停机，用旧版工具创建、校验加密冷备。随后在同一合成数据目录启动新产物，验证旧会话仍可用、已撤销会话仍拒绝、`groupCancelPlanning` 从缺席变为 `1`、市场回执和已上架字节保留、旧上传下载票据失效。继续跑新产物的技能审核、下载和全冷恢复演练。

| 产物 | 源码提交 | 文件数 | Manifest SHA-256 |
| --- | --- | ---: | --- |
| 0.1.26 | `aadb8983c217b9f3194b6151efa3e4d8cd6f6d35` | 127 | `d5683ff43696b02f330c4aaf030b6d2772b5c76c60db0878e21187a6e1bff846` |
| 0.1.31 | `19788acabc4226fff2ea3ad66f8e09999e1d5b07` | 141 | `fe1a81ba4bd0ce4f51e93b25541da1feb51ac1ad04aeed40e294f8cc85cafae9` |

macOS arm64 与新机 Ubuntu x86_64 均通过。两边以 Node `22.22.3` 执行同一烟测 bundle `adbdc432d2c59bc3367aaddaba07cafa1400f63b72feba5dc286936321e5e097`，先核对全部文件和散列。首次 Ubuntu 执行因烟测 bundle 带入构建期 `esbuild` 导入失败，改为外置只在自行构建分支才使用的构建模块后通过。产物未变。完整日志在 `.codex-audit/night-20261110/`。

```sh
pnpm exec esbuild apps/account-service/scripts/deployment-smoke.mjs \
  --bundle --platform=node --format=esm --target=node22 --external:./build-release.mjs \
  '--banner:js=import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' \
  --outfile=/tmp/olume-upgrade-smoke.mjs
node /tmp/olume-upgrade-smoke.mjs --cloud \
  --from-release /absolute/verified/0.1.26-aadb8983c \
  --release /absolute/verified/0.1.31-19788acab
```

该演练使用模拟网关和隔离账户。群取消能力声明已验证，`services/companion-cloud/groups.test.ts` 和 `plans.test.ts` 共 26 项合同回归通过，线上停止与替换仍需验收。未带 `--from-release` 的单产物烟测和云全工作区 `pnpm typecheck` 也通过。

## 新机执行顺序

1. 核对 `current` 仍是 26，按 [市场 26 安装记录](plugin-market-integration-2026-11-03.md#实际26部署与待安装项) 校验并执行两个管理员安装器。安装后确认九条委派、市场只读 `pending` 和 Nginx 精确上传规则。现有受限 SSH 可检查或 reload Nginx，管理员控制台负责安装 root 所有的文件。本轮控制台连接两次超时，已把核验过的安装命令交维护者。线上仍保留 26。
2. 在有可执行恢复路径和管理员在场时，核验 `/opt/olume-cloud/releases/0.1.31-19788acab` 文件集合、所有散列与权限。通过现有固定入口按 `stop olume-cloud` → 以 olume 运行 `/usr/local/libexec/olume-cloud-backup create` → `activate-cloud 0.1.31-19788acab` 顺序操作。备份失败时恢复 26 服务。激活失败时核对 `current`、服务状态、候选是否触及持久数据，再决定恢复。保留升级前完整冷备和故障现场。
3. 新版本确认 active 并通过 HTTPS 公开检查后，在同一管理员窗口执行下表的三个已校验安装器。市场审核 CLI 在两版本字节一致，批准更新仅替换固定版本记录。技能审核独立安装，200MiB 代理安装要求当前配置已经是市场 128MiB 的字节。
4. 用合成或独立测试身份核对群停止/替换、两市场审核与实际下载、上传限制、撤销以及现有账户/中继。正式客户端技能端点在这些检查后再开放。模型、OAuth、语音和 APNs 仍按各自配置准入。

| 云31启用后的管理员材料 | 新机路径 | SHA-256 |
| --- | --- | --- |
| 市场批准记录更新 | `/home/olume-admin/night-20261110/approve-market-cloud31.sh` | `4f735e155bafc7e1bcbc7263b25c7b579e084c1b0accf4b10aca4d5004e7d584` |
| 技能审核委派 | `/home/olume-admin/skillhub-admin-4cc233b00880fb44/install-skillhub-admin.sh` | `32215bfc38581d2d906c8d25d27a2798a81f5adb6b91a350478164cb36b8cb8a` |
| 技能上传代理 | `/home/olume-admin/install-skillhub-upload-nginx-20261103.sh` | `6f49926423127635f216a9e94c0e4313ac8ed3c6e777950f4c05492a8fd4f199` |

市场批准脚本先检查固定运维锁、current、旧批准记录及两版本同字节 CLI，再原子替换批准记录。Ubuntu 私有目录演练覆盖旧 current、篡改 CLI、运维锁被占用、正常更新四项，均通过。权限检查使用合成属性，文件散列、锁与原子替换实际执行。三个安装器和发布包均已上传核验，等待管理员权限执行。

云31写过状态或开始接受流量后，回退先核对新增的技能状态、账户撤销和市场变更，再选择合适的恢复方案。已有冷备须在独立目录验证后才能用于恢复。不能直接让云26接管新增状态或覆盖升级后写入。市场批准记录随恢复目标发布重新核验。
