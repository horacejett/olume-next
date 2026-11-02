# 统一云服务冷备份与恢复（2026-11-02）

总控0.1.7集成补验：`full-backup.mjs` 已加入发布包根与散列清单，旧包不含该入口。修复macOS命令入口规范路径，补发布包软链接回归；31项备份/宿主检查与完整发布smoke通过，包括恢复副本实际启动/登录/字节保留和旧会话拒绝。真实新实例冷备实演另记，下述专项原始交付状态保留历史。

本批实现 `scripts/full-backup.mjs` 的 create / verify / restore；覆盖统一宿主的账户、设备、伙伴、对象字节、签名/存储密钥及显式配置文件。旧 `operations.mjs backup/restore` 仍然只处理账户，不能当成全服务备份。本批只做 macOS 合成演练，没有读取真实配置、连接服务器、备份生产数据或自动清理已有目录。

代码基于云主线 `e9f1b6d8eef77f081bc60c90abef2b2b07a42ecf` 加可信反代提交 `cbd899898c7527385418955fc56823a5e4a0a124`（原提交 `ca83a7dbcf66956348da6472633dc48cc777279f`）。最新正式公开上游已核验为 Cindy v0.1.121 / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0。本工具是 OLUME 自有运维扩展，实施状态 `intentional-divergence`；公开客户端没有可直接移植的私有云全量备份实现，不能声称复现其后端。沿用原协议来源与许可证，未引入依赖。

## 源码、存储与锁映射

| 行为 | 已阅读源码 | 本工具处理与验证 |
| --- | --- | --- |
| 统一数据根与停机 | `services/runtime.ts`、`services/server.ts` | `OLUME_ACCOUNT_DATA_DIR` 必须显式指定；先获取 `service.lock`，再获取两个 `.writer.lock`；现有锁一律拒绝且不自动清除 |
| 账户状态及密钥 | `apps/account-service/src/store.ts`、`operations.ts`、`config.ts`、`state-migration.ts` | 包含 `state.enc` 和完整显式 env；用指定发布物的真实 `operations.mjs check` 验证 V4，在恢复副本执行原 `restore` 撤销全部旧会话，再 `check` |
| 设备目录 | `services/device-link/directory.ts` | 包含 `device-link/devices.json`；依赖根锁，无独立锁；重启恢复设备身份，在线状态重新建立 |
| 伙伴状态 | `services/companion-cloud/store.ts`、`state.ts`、`index.ts` | 包含 `companions/state.json`，保留 owner、伙伴、偏好、会话、消息、回执与租约等全部持久状态；持有 `companions/.writer.lock` |
| 对象 | `services/companion-cloud/objects.ts` | 包含 `companions/objects/state.json` 与 `bytes/`；持有其 `.writer.lock`，核对每个 uploaded/sealed 记录的文件、长度与 SHA-256；pending 保持原状 |
| 模型目录 | `config.ts` 的 `OLUME_MODEL_CATALOG_FILE` | 仅在显式配置时复制，恢复到 `config/model-catalog.json` 并重定位 env；继续由原 CLI 校验模型目录合同 |
| TURN 密钥 | 总控新增 `services/server.ts` / `runtime.ts` → `device-link/turn.ts:readTurnConfiguration` | 按 2026-11-02 总控接口，显式 `OLUME_TURN_CONFIG_FILE` 文件复制到 `config/turn-issuer.json`；完整保留 shared secret，恢复重定位。缺失、不读、空路径或权限过宽均拒绝，不扫描默认路径 |
| 独立发布物 | `apps/account-service/scripts/build-release.mjs` | 读取指定 `release.json` 并验证运维入口、运维 bundle 与统一服务 bundle 的 SHA-256；恢复要求相同源码 commit 与版本，版本升级另走迁移流程 |

逐文件加密覆盖整个数据目录，除上述三个锁外，包括现存账户备份、未知普通文件和临时文件。工具不删除源文件，也不伪造在线连接、对象下载票据或进行中的网络任务。目录必须已由统一宿主初始化；账户单独目录缺少设备/伙伴/对象布局时拒绝，避免误报全备份。

业务完整 schema 仍由原服务加载器负责。现有发布物运维 CLI 仅暴露账户验证；本工具没有重新实现设备/伙伴/TURN 全部 schema，也不会为了验证而启动网络服务。恢复前的 verify 保证档案认证、文件集合、内容散列、对象字节和显式配置引用一致；实际业务启动和产品路径验收仍需总控执行。可另行在根运维入口提供只读全模块校验接口，本批未修改该共享接口。

## 格式与安全边界

- Node 22，使用内置文件/crypto/child_process API，单个 `.mjs` 可独立运行，无 pnpm、tsx 或运行时安装需求。`.d.mts` 仅供源码测试类型检查。
- 每个文件用独立随机 nonce 的 AES-256-GCM 加密。AAD 绑定格式、备份 UUID 与相对路径；manifest 同样加密认证，包含文件 SHA-256、大小、目录与来源发布版本。对外只输出操作、状态、文件数、总字节数及会话撤销标记，不输出路径、配置、令牌或秘密。
- 档案目录为 `files/000000.enc` 等密文、`manifest.enc` 与 `COMPLETE`。文件数量/密文长度等元数据不隐藏；文件名、业务内容、env 和引用 JSON 均加密。备份不是可直接解压的 tar。
- 备份密钥为另行生成的 32 字节十六进制文本文件，0600 或 0400。它不能等于账户签名/存储密钥，不能放在数据根或档案内；不接受命令行明文密钥。该密钥不随档案保存。原 env、模型目录和 TURN 配置允许 0600/0640，拒绝其他用户可读或可写。配置副本和恢复文件统一 0600、目录 0700，不恢复原 owner/ACL/xattr。
- 配置读取 Node env 格式，不执行 shell、不展开命令。原 env 文本保留，只追加新的数据路径及显式文件路径，解析往返必须一致。业务配置、区域、public URL、签名/存储密钥不改变。配置中的非 `OLUME_` 变量不会传给验证子进程。
- 源普通文件必须单硬链接；拒绝符号链接、特殊文件与数据目录内跨设备挂载。根路径先规范化；`--release` 应指定真实不可变目录，不能直接传 `current` 符号链接。相对路径、重叠数据/发布/输出路径、重复参数均拒绝。
- create 在读取前获取三个锁，持锁直到完成；复制前后核对文件 inode、大小、mtime/ctime 和目录清单。服务或遵守这些锁的写入方不能同时写入。管理员绕过锁的直接修改不受数据库式事务保护，应在维护窗口停止所有写入方。
- 数据、备份和恢复候选可位于不同卷，数据通过流读写，不把源文件 rename 到其他卷。临时文件与最终文件在同目录用不可覆盖 hard link 发布；会话撤销后的状态在新候选同卷 rename。EXDEV、ENOSPC、权限或 I/O 错误不退回覆盖式复制。目标文件系统须支持 POSIX 私密权限、hard link 和 fsync。
- 任一已有输出/恢复目标（包括空目录）都拒绝。失败只释放本次源锁和清理本次 `.validation-*` 暂存；残缺候选保留，重试使用另一个全新路径。工具不自动删旧备份、不删遗留锁、不启动服务、不做保留周期或定时任务。
- create 失败的目录可能有 `INCOMPLETE` 或 `.partial-*`，不能启用。restore 先全量验证，再创建带 `RESTORE_INCOMPLETE` 和 `data/service.lock` 的新候选；账户撤销校验后才写 env，最后解除屏障。末尾可捕获的解除/同步失败会补回屏障。断电/不可恢复文件系统故障后的候选仍须人工核查，不能仅凭某一个完成文件上线。
- 当前上限：10 万项源文件/目录、64 GiB 明文、16 MiB manifest、64 KiB env。对象状态检查上限 64 MiB。接近容量前应扩大已验收方案，不能静默截断。

## 部署命令与最小 sudo

以下为给总控的可执行合同，**本专项没有运行这些真实路径上的命令**。先确认当前服务真实 unit、不可变发布目录、配置和备份目标；目录名是示意，不发现或读取其他旧实例。当前部署模板的 unit 为 `olume-cloud.service`，运行用户 `olume`，Node 路径如下。工具本身不需 root；最小权限是读取指定 release/env/引用 JSON/数据、在数据目录创建/删除三个自身锁、写新备份或候选目录。

首次安装由管理员完成：建立 `/opt/olume-cloud-tools` 并复制本批已审查 `.mjs`（root 所有、0644）；在数据根之外创建备份和恢复父目录，赋予操作身份访问权。`full-backup.mjs` 尚未加入根构建器，须由总控单独分发并校验其 SHA-256，不要误以为旧发布包已包含工具。不要将运行目录、密钥或备份放进 Git。

备份密钥应由密码管理/密钥托管流程单独生成并保存。若临时以 `olume` 执行备份，维护窗口内只向它开放指定密钥文件的 0600 读取权限；结束后由管理流程撤回临时访问。长期同机保存数据、档案和解密密钥不能抵御整机失陷。不要把密钥写进聊天、shell argv、history 或日志。

```sh
# 管理员执行，仅停止这个新实例；不要自动清除任何遗留锁。
sudo systemctl stop olume-cloud.service
systemctl is-active olume-cloud.service
# 应为 inactive；另外确认共享目录没有手工启动的进程或其他写入任务。

# 将 /absolute/immutable-release 替换为已核验的真实发布目录；不用 current 符号链接。
# 每次 output 必须从未存在，父目录预先由管理员准备。
sudo -u olume /opt/olume-runtime/node-v22.22.3-linux-x64/bin/node \
  /opt/olume-cloud-tools/full-backup.mjs create \
  --release /absolute/immutable-release \
  --config /etc/olume-cloud/cloud.env \
  --key-file /absolute/private/backup.key \
  --output /var/backups/olume-cloud/cold-20261102-001

sudo -u olume /opt/olume-runtime/node-v22.22.3-linux-x64/bin/node \
  /opt/olume-cloud-tools/full-backup.mjs verify \
  --backup /var/backups/olume-cloud/cold-20261102-001 \
  --key-file /absolute/private/backup.key

# 只有 create 和 verify 均退出 0，且确认源锁已正常释放，才恢复原实例运行。
sudo systemctl start olume-cloud.service
```

`sudo` 范围仅需管理员的 stop/start、工具安装与父目录/权限准备；数据命令可限制为 `sudo -u olume` 调用上述固定工具，而非提供长期 root shell。若操作员本身已有所需文件权限，数据命令不需 sudo。备份私有父目录须与现有数据根分离；不要直接使用 `/var/lib/olume-cloud` 下的备份子目录。

恢复在维护窗口内继续保持当前服务停止，使用同一已核验发布物及备份密钥：

```sh
sudo -u olume /opt/olume-runtime/node-v22.22.3-linux-x64/bin/node \
  /opt/olume-cloud-tools/full-backup.mjs restore \
  --release /absolute/same-immutable-release \
  --backup /var/backups/olume-cloud/cold-20261102-001 \
  --key-file /absolute/private/backup.key \
  --target /var/lib/olume-cloud-restores/rehearsal-20261102-001
```

成功生成 `data/`、`config/account.env`、可选 `config/model-catalog.json` / `config/turn-issuer.json` 与 `RESTORED`。所有旧 access/refresh/inference 会话均撤销，用户须重新登录；账户 UUID/密码、设备、伙伴与对象保留。来源目录和档案不变。此命令不会切换 systemd、替换生产配置或启动新进程。

总控检查候选、以同一发行版完成隔离 HTTP/WS/对象/登录演练后，再单独实施切换。现有 unit 的 `--env-file` 和 `ReadWritePaths` 只允许原目录；切换新候选需由管理员同步调整明确路径，保留旧目录作回退证据。候选 env 中的对象/身份 public URL 不被偷偷改写，隔离联调须通过测试传输适配。切换前仍须确认原实例完全停止，不能把同一 public URL 的两套历史状态同时对外提供服务。

## 合成验证与保留缺口

Node 22.22.3 / pnpm 10.33.2 / macOS；测试用 OS 临时目录、合成密钥和本机随机端口。测试构建真实独立 Node 发布物，CLI 校验/撤销走其 bundle；dirty 测试产物只用于合成演练，不是生产发布物。

```sh
pnpm exec tsc --allowJs --checkJs --noEmit --strict --target ES2022 \
  --module NodeNext --moduleResolution NodeNext --skipLibCheck --types node scripts/full-backup.mjs
pnpm exec tsc -p tsconfig.json
pnpm exec vitest run services/full-backup.test.ts services/runtime.test.ts --maxWorkers=1
```

结果：严格 JS 检查和根 TypeScript 检查均通过；2 个测试文件 / 28 项通过，其中新增冷备份 23 项、宿主回归 5 项。

新增 BDD 覆盖：真实独立密码 PKCE/HTTP 登录和设备 WS hello、伙伴/会话/附件上传封存引用、完整冷备份、恢复后身份不变/旧令牌与 refresh 拒绝/新登录/设备离线/附件逐字节一致；普通额外文件保留；密文无可见测试秘密及私密权限；活跃根锁和遗留子锁；已有目标和重复备份；错密钥、篡改、截断、缺文件和多余载荷；symlink/hardlink；两处 EXDEV；末尾屏障解除 I/O 失败；发布物来源不匹配/摘要不符；账户原 CLI 拒绝坏存储密钥；对象缺字节；模型目录/TURN 引用重定位；空 TURN/缺文件/过宽权限拒绝；独立 Node CLI 成功与错误不回显秘密。

code-simplifier 仅复核新增文件：复用既有账户 operations 与 schema，集中两个外部配置的映射，读写、加解密和验证分层，避免引入压缩包解析器、数据库、云上传 SDK 或业务 schema 副本。没有改 root 版本、lockfile、runtime、现有部署模板或公共文档。

尚未实测：新 Ubuntu 上本工具的完整恢复、真实数据体量、真实跨卷设备/挂载、ENOSPC/断电、异地传输与独立密钥托管恢复；EXDEV 是本地故障注入。Windows 明确拒绝，Linux 需总控在临时合成目录验收。TURN 文件本批只验证字节/secret 保留和路径合同，账户基线发布物尚无新 TURN 加载器；真实 TURN 发凭据/穿透验收归总控下一版集成。

不在本备份范围：服务发行包、OS/systemd/nginx/TLS 配置、外部模型网关及其数据库、独立 8443 relay、coturn 进程配置/证书/服务状态，以及外部网关的令牌撤销。`OLUME_TURN_CONFIG_FILE` 只保存本云签发器 JSON，不等于 coturn 主机全备份。恢复快照会回到备份时的数据与密钥状态，快照后的修改/删除不保留；若密钥已因泄漏被轮换，不能直接把旧秘密重新上线。

**同机加密备份不是异地灾备。** 异地完整性验证、独立保管的备份密钥、同版发行包留存、恢复时长与恢复点目标仍须单独制定并演练。本工具没有自动上传、轮换或清理真实数据。
