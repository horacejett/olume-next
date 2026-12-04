# 国内生产基线的独立模型进程候选

2026-12-04，本分支仅准备发布候选。线上 current、systemd、Nginx、账户数据、DNS 和旧 New API 站点没有改变。

## 固定来源与差异

生产基线为 `0.1.45 / 0ac631208a983eea6f411940c40a3b53baca5d58`，实际目录 `/opt/olume-cloud/releases/0.1.45-0ac63120`，清单 SHA-256 `87f4359779be9db1182ead015a3ead120ad1fc6a42fa6401654b6f2c88318d4c`。独立工作树和分支 `codex/model-worker-production-20261204` 从该精确提交创建。生产发布支线的两个原始 commit/tree 对象已通过 GitHub Git API 恢复并逐 SHA 校验，没有把相似主线提交当作同一来源。

本候选版本为云 0.1.46 / 账户 0.0.40，仅选入：

- `6569da433e244975ea55232f5f2acc778a6a9291` 的独立 worker、轻量授权桥、账户会话裁决接线、编译入口、部署生成器及其测试。
- `6176e758e2` 的账户 HTTP 入口模型请求限流与原测试：生图正文接收前按大小/并发限制，取消时等待上游释放。
- `98438c54f1347989ace411f54ac40b30d2980554` 的 worker 同源守卫和回归，保留原服务对模型 POST 的 Origin 合同。
- 小型版本号、CHANGELOG、本报告及专项发布说明。

插件市场对象后缀、群和 BOT 功能、设备帧优化、品牌补丁、移动录音代理、通用 SSH 管理 helper、锁文件和依赖均保持生产基线。主开发分支与生产基线存在历史分叉，因此不能直接用主线的广泛 GitHub compare 清单推断此包差异。本文只对应此独立候选，不能与主开发分支同版本号的 0.1.46 互换。

## 只读生产预检

严格 SSH 主机键检查通过，以 `olume-admin` UID 1000 登录。云和 Nginx 当前正常；既有 `status olume-cloud` 与 `nginx-test` 固定委派均成功。没有读取 `cloud.env`、服务密钥、用户目录或账户数据。

- Nginx 正本 `/etc/nginx/sites-available/olume-cloud`，root:root 0644、2324 字节，可读不可写；sites-enabled 是指向该正本的链接。SHA-256 `b93f5dc67f86c77372861420c182bd0174dfead36e0adce00b8c6f2f409b23d8`。账户 fallback anchor 精确出现一次，现仅代理 8787，8790 尚未路由。
- 云主 unit `/etc/systemd/system/olume-cloud.service`，root:root 0644、570 字节。SHA-256 `72444a3f1c95c0d640badabf91db8e86d47a2000716c33949ccf6573bb0da4c8`。原 olume 身份/ExecStart/1GiB 上限，未配置 bridge。
- `/opt/olume-cloud/releases` 可由管理用户上传，current 和系统配置仍由 root 控制。已安装 helper 可验证和激活发布，但拒绝 drop-in，不提供 model 单元管理或任意系统写入。
- Node 22.22.3。预检时内存总 3627MiB、available 2725MiB、swap 4095MiB/used 0。8789 和 8790 未监听。该快照不是资源预算或压力测试结论。

国内部署 ID 采用历史已批准的 `olume-cn-next-20261115`，国际模型显式开启。只用于预生成，首次安装管理员仍须在线仅核对这些非敏感字段，不据历史记录自动覆盖当前配置。

## 安装边界

安装器及精确路由见 [专项发布说明](model-worker-release-2026-12-04.md)。worker 独立 UID/配置/0600 配对 key，固定 8790；账户 bridge 固定 8789。旧 URL 由精确六 POST/五 GET 边缘兼容，其他账户/设备流量仍走 8787，无 upstream 自动重试。

现 SSH 可以上传和验证，不能安装 root 系统文件或更新 SkillHub 固定批准记录。SkillHub wrapper 同时 pin 当前 release/sourceCommit/manifest；即使其审核 CLI 字节相同，换版后仍需管理员更新精确批准。不得仅用现 SSH 先切换账户，把旧审核委派留在失效状态。

本安装器是**同版账户宿主的首次 worker 安装及回退**，要求账户已处于同一精确候选。真正生产切换须准备一个管理员串行执行计划：冷备、账户版本与 SkillHub 批准、worker 首装/健康、精确 Nginx、原有管理与回退验证；本轮没有执行该动作。现冷备不自动包含新增系统 unit/env/配对 key；新空机器恢复必须另行复核并重建系统层配置。768MiB 是 systemd `MemoryMax` 的 cgroup 总内存上限，不等同于 V8 heap 或仅 RSS；worker 不允许 swap，也没有硬设 256MiB heap。

## 本地验收

独立工作树完整 `pnpm typecheck` 通过。五文件 101 项行为测试通过（worker、bridge、runtime、账户 HTTP、New API），部署 Python 16 项通过。新增路径沿用原适配器和验证器，无新增依赖；code-simplifier 范围复核未引入无关重构。

最终 clean SHA 及其 Ubuntu 临时目录验收、发布清单和暂存摘要随本轮整合台账记录。当前尚不能将合成 worker/假 bridge、Nginx 路由语法或 768MiB 配置值写成真实业务推理、完整会话续期/设备抗故障或 cgroup 压力验证成功。

## 首次 Ubuntu 证据与候选更替

e7a0393128de250d3a727d24efc35c868ef8b620 的清洁 160 文件包已在 Ubuntu 实际通过：部署 Python 16 项、从实际站点生成的精确路由非特权 Nginx 语法、独立编译 worker 和假 bridge（正确桥密钥+无效账户 401，错误桥密钥 503），以及实际固定 45→候选 46 的完整 36 类合成升级与全冷恢复。SIGKILL 临时 worker 后生产账户 PID 206548 不变，公开健康和身份发现均 200。没有真实推理调用；生产 current 和 manifest 不变。

该包和证据暂存 `/home/olume-admin/model-worker-e7a03931-stage-r3`（0700）。该候选缺少随后发现的 Origin 守卫，**不得激活**；本支继续引入守卫后生成新的固定产物，不能把旧证据冒作新包全部通过。首次测试 harness 缺少 esbuild 运行依赖，后改为只允许已有固定产物的显式构建拒绝 stub；第二次临时端口探针遇 TCP TIME_WAIT，按与 Node 一致的 SO_REUSEADDR 修正后通过，均未改生产配置。
