# 独立模型进程发布与同版回退

2026-12-04 15:08，深圳生产从 0.1.45 切换到 0.1.46。本文保留发布设计、前期合成证据和最终生产回执。 [当前台账](PROJECT-STATE.md)

## 实际发布

- 生产固定 `0.1.46-c15965f7`，源码 `c15965f7779850361578b75bda9d4f40fca56092`。SSH 已复核 `/opt/olume-cloud/current/release.json`，160 文件清单的 SHA-256 为 `6ca48037cdc3f74e68c8d6d8815c8807d096854e1292db4b9e6021f42bdc6c66`。旧 `e7a03931` 暂存材料仍标记禁止激活。
- 由现有 `olume-admin` 专用密钥和新授权的 sudo 执行 `publish-model-c15965f7.py`，根私有副本 SHA-256 `224d3e480fce31efc7e4abc9c0ebdd652604ba97c8dcc2938ebf83c003303ac1`。最终退出 0，`/root/olume-model-rollout-c15965f7/result.json` 为 `installed` 且 `dataRestored:false`。重新查询 SSH 有效配置，`root` 和 `olume-admin` 的密码与键盘交互认证均关闭。
- 15:07:46 的版本切换前备份 `cold-20261204T070746Z-4c986ad4e2794b2db7dbf1ec1b0c4545` 和 15:07:58 的桥接前备份 `cold-20261204T070758Z-a8fc3016a5744d37b27b62eaec58560d` 均通过加密冷备校验。15:08:12 的公网取样落在短时重启窗口，返回 502，15:09:08 后验恢复正常。最终回执和两份备份回执保留在服务器 root 私有发布目录。
- `olume-cloud.service` 与 `olume-model.service` 均 active，分别以 `olume`、`olume-model` 运行。读取内核模型 cgroup `memory.max=805306368`、`memory.swap.max=0`。公网健康和认证选项 200，桌面与 H5 的 OLUME PKCE 表单 200，H5 两入口及各三个启动脚本 GET 200。匿名/无效令牌 401，异源与空来源值 `null` 返回 403。两旧站 `/api/status` 均 200，发布前后响应摘要一致。
- 回环账户端口对模型目录返回 503 `MODEL_SERVICE_EXTERNAL`，回环模型端口对账户选项返回 404，对无效令牌经鉴权桥返回 401。生产 Nginx 语法检查、SkillHub 受控 `pending` 和 `pending-visibility` 均通过。付费请求为零。真实账户提交后的全链、付费生图以及真实内存压力仍待专门验收。

## 产物与隔离

复用现有 `build:release`，云包增加独立根入口 `model-gateway.mjs` 和编译后的 `apps/account-service/src/model-gateway-server.mjs`。账户独立构建不包含此入口。安装候选只从经 SHA-256 校验的干净云包提取这两个文件及 LICENSE、NOTICE、依赖许可证；不会复制账户服务、配置、账户卷或备份工具到模型目录。

`olume-model.service` 使用独立 `olume-model` 系统用户和组，固定监听 `127.0.0.1:8790`，不加入账户组。`ProtectSystem=strict`、`ProtectHome=true`、`InaccessiblePaths=/etc/olume-cloud /var/lib/olume-cloud`，无账户数据写路径。内存上限为 768MiB、禁止 swap，Node 使用默认 heap/cgroup 行为；没有设置 256MiB 堆上限。本机 macOS 合成验收不代表 Ubuntu cgroup 内存边界已经通过。

账户内轻量授权 bridge 固定 `127.0.0.1:8789`。安装时生成一份 32 字节随机 base64url 密钥，复制为两个相互隔离的 0600 文件：账户用户可读 `/etc/olume-cloud/model-bridge.key`，模型用户可读 `/etc/olume-model/bridge.key`。双方均通过 `OLUME_MODEL_AUTH_BRIDGE_KEY_FILE` 读取各自路径，密钥正文不放入环境变量、命令参数或日志。

账户主 unit 仅增加 `EnvironmentFile=/etc/olume-cloud/model-bridge.env`。原有 ExecStart、User、Group、工作目录不变，避免现固定 SSH helper 拒绝 systemd drop-in。配置只启用 bridge，不设置 `OLUME_MODEL_GATEWAY_ENDPOINT`，继续向旧客户端宣告 `https://c.olume.cn/gateway`。未来独立 HTTPS 入口须单独验收。

## 精确边缘兼容

生成器只接受显式提供的 `c.olume.cn` 站点快照，保留原始站点配置和其他路由。以下六个 POST 与五个 GET 精确路径转发至 8790，其他方法返回 405：

- POST `/gateway/v1/chat/completions`、`/gateway/v1/responses`、`/gateway/v1/messages`、`/gateway/v1/embeddings`、`/gateway/v1/images/generations`、`/gateway/v1/images/edits`。
- GET `/api/model-access/models`、`/api/model-access/invocation-guide`、`/api/model-access/invocation-guides`、`/api/olume/usage`、`/api/olume/balance`。

关闭 upstream retry、请求/响应缓冲、代理缓存、错误重写与 gzip，保留客户端取消传播。worker `/healthz` 不代理公网；公开 `/healthz`、账户/设备/文件和公共静态目录仍由原宿主承接。当前生成器遇到已存在的模型精确路由、重复 anchor 或未知站点布局会拒绝，必须先审阅，不能靠宽泛替换猜测。

## 安装准备与限制

由整合者在最终清洁提交构建，先按既有受限流程发布并验证**同一版**账户宿主，bridge 默认关闭。不能直接在旧 0.1.45 上安装新 worker，也不能用脏工作树产物生成批准载荷。示例仅使用显式快照：

```sh
python3 -I deploy/alicloud/prepare-model-worker-install.py \
  /absolute/clean-cloud-release /absolute/reviewed-nginx.conf \
  /absolute/reviewed-olume-cloud.service /absolute/new-output-directory \
  --cn-deployment-id EXISTING_DOMESTIC_DEPLOYMENT_ID \
  --account-release-id VERSION-COMMIT_PREFIX
```

`--account-release-id` 必须与清单 version 和同一 sourceCommit 的 8–40 位前缀匹配，默认使用 9 位。国际站仅在 `--enable-international` 明确开启时写入 worker 配置；默认关闭。必须与账户现有已批准部署配置一致，不创建/更改 New API 账户、额度或令牌。

输出包含审核清单 `artifact.json`、独立 worker 子集、两份 unit、Nginx 前后快照、非秘密环境配置及固定版本 `install-model-worker.py`。终端只输出清单/安装器摘要和文件数。上传后管理员先把整个候选复制到 root 拥有、不可被管理用户写入的独立 intake 目录（例如 `/root/olume-model-intake-VERSION-COMMIT_PREFIX`），再在该目录核对**安装器 SHA-256**并执行 `python3 -I /root/olume-model-intake-VERSION-COMMIT_PREFIX/install-model-worker.py install`。安装器拒绝直接从管理用户可写的上传目录运行，避免校验后载荷或回退入口被改写。现 `olume-admin` SSH 委派不允许安装这些系统文件；本候选不修改或扩展通用 sudo 权限。

安装器要求 Linux 管理员、已批准精确 current/manifest/所有账户产物 SHA、当前站点/unit 摘要、无 drop-in、首次独立模型用户/目录。与现管理操作共用非阻塞 `/run/olume-admin.lock`。载荷先复制到 root 私有目录 `/root/olume-model-VERSION-COMMIT_PREFIX`，再逐文件重算摘要，之后才创建用户和安装配置。账户服务暂停后，以 `olume` 身份调用既有全冷备 wrapper 并要求 create/verify 成功；账户主 unit 启用 bridge，账户与 worker 回环健康均通过后才切 Nginx、语法检查和 reload。

原账户进程由原用户运行，模型进程由独立用户运行；管理员只执行系统规则安装。安装故障会尝试恢复原 Nginx/账户 unit 并重启同版账户、停用 worker。回退失败须保留 root 私有现场，由管理员处理，不能宣称自动恢复成功。

显式回退入口为 `python3 -I /root/olume-model-VERSION-COMMIT_PREFIX/install-model-worker.py rollback`。它要求账户仍是同版，且站点/unit 仍匹配已安装或原始快照；遇到后续管理员修改会拒绝覆盖。恢复兼容路由及原 unit，重启同版账户并停用模型进程，**不恢复数据快照**，因此不会回滚安装后的改密、注销或停用决定。现全冷备 wrapper 只传入 `cloud.env`，不会自动收录本次新增的系统 unit、`model-bridge.env` 和两份 bridge key。新空服务器恢复时应在 root 配置复核后重新生成配对密钥；当前账户备份不能被表述为已覆盖独立模型系统层。下一次云升级前必须把已启用 bridge 的 unit 和 worker 升级流程单独验收；本候选是首次安装及同版回退，不是无限制升级器。

## 首装前的合成验收

`python3 -m unittest deploy/alicloud/test_model_worker_install.py`：16 项通过，覆盖精确路由和方法、流式/取消配置、独立子集和身份/目录、账户 helper 兼容、国际显式开关、脏包/篡改/符号链接/环境注入拒绝、明确发布目录、完整合成安装顺序和两份私钥、管理命令超时回收子进程、worker 失败自动回退、同版回退不还原数据及拒绝覆盖管理员变更。Python 语法检查通过。测试调用的管理员命令、身份和文件写入均被隔离替身替换，没有实际系统安装。

实际云 bundle 已用 Node 22.22.3 构建成功，161 个文件；编译后的 worker 根入口实启，回环健康 200、无凭据模型请求 401、账户路径 404、SIGTERM 退出 0，没有发起付费请求。调试产物为 `/tmp/olume-cloud-model-worker-candidate-20261204-r4`，来自并行未提交源码，`sourceDirty=true`，只能证明可构建和独立启动，不能用于安装。首次构建暴露 worker 包名在服务根无法解析，worker 负责人改为既有相对包源码路径后已通过。统一 typecheck、账户/worker 联合行为由总控本轮整合验收补记。

最终固定产物的 Ubuntu 合成升级、真实系统配置与生产验证已记入上方发布回执。内核内存限额已核实，模型接近上限时的负载表现和真实模型计费仍独立验收。
