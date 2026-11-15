# 云 0.1.37 原生账号登录上线验收与回切

2026-11-16 北京时间。固定来源 `8ae6f56116bc11a555a5ac778c7b9cf51bb6f776`，`sourceDirty: false`。云产物 `0.1.37-8ae6f561` 共有 152 个载荷，`release.json` SHA-256 为 `b02a9c77f9b077a322425e84e3656db0901addfb62b2d156a32734529a766647`。阿里云 Ubuntu 已验文件集合、逐文件摘要、权限和所有者，目标目录是 `/opt/olume-cloud/releases/0.1.37-8ae6f561`。这份暂存回执复核 `current` 仍指向 `0.1.36-30ffd3cf`，云、Nginx 和旧 H5 active。

## 验收证据

- 工作区 `pnpm typecheck` 通过。macOS 和阿里云 Ubuntu 均对同一个 `0.1.37-8ae6f561` 固定包完成云36→云37原状态切换与冷备恢复，共 36 类检查。覆盖 V5 账户、刷新与撤权、群、公共模型目录、SkillHub 独立审核与下载冷恢复。命令为 `node apps/account-service/scripts/deployment-smoke.mjs --cloud --release <云37目录> --from-release <云36目录>`。Ubuntu 使用同一入口的封装 `smoke.mjs`，SHA-256 `5146613849d16dc11646d33608a22b5903029e4674a8ac1af9893aab25da12d7`。
- 两平台均在同一发布包复验独立密码直登、合成通道身份、二次验证拒绝、PKCE、设备绑定、授权码单次使用、SkillHub 鉴权和退出。用实际表单覆盖既有 `https://h5.olume.cn/auth/callback` 和新增 `https://m.olume.cn/auth/callback`。每次 CSP 只包含本次精确目标，表单返回对应目标和匹配的 state，再用原 token 接口换码。未请求外部 H5、生产密码或旧 New API。探针 `smoke-native.mjs` SHA-256 `cbd9189fc16bedd290d0432f04eccd152c3ae19b8ebe0071ad9426ebc6ca3513`，运行材料位于 `/home/olume-admin/cloud37-native-8ae6f561/`。
- macOS 用相同云37产物生成合成 V5 状态，再反向接固定云36，36 类直切和冷备检查通过。反向仅证明相同数据合同和合成演练，真实写入仍须核对回切时点。正反两个管理员脚本在隔离目录实际执行，wrapper 与 sudoers 文件 inode 保持，已为云36批准的状态拒绝误用反向更新并保持字节。

## 固定的 SkillHub 审核批准

当前云36发布 manifest SHA-256 `e63f4d9b04068dcbed211fcb77aad1a87befe6ec4295156ab82c7c5efb11c160`。现网可读的审核 wrapper `dc358cb9bdfa6e9e51313dad210efb4dbff58d44a5902dfa7253b167f4b8e412`、CLI `7c7fe48503977d1309a00b985a07afcfbbfcb4a5d9a47c94daceceb9b4046cf2` 和权限与已安装候选一致。受限 `pending` 正常通过当前 manifest、私有 socket、版本批准和 CLI 字节校验，`sudo -n -l` 仅列 SkillHub 六项既有动作。云36批准记录候选 SHA-256 `4fd1830c013df0936e8204fd82f7db77f766ae792ce28348701d3d982455a8d0`，云37为 `2b82a9c962ef4afcf976e1a8b18f6757afda3ef85cd30cf07baffbdec3bc8db0`。正反脚本在更新批准前都校验旧的四个安装载荷字节，wrapper、CLI、sudoers 目标内容与云36一致。反向脚本使用新的 root 私有暂存目录，避免占用云36的原安装暂存。

| 审批动作 | 受保护暂存路径 | SHA-256 |
| --- | --- | --- |
| 已启用云37后更新固定批准 | `/home/olume-admin/skillhub-admin-2b82a9c962ef4afc/install-skillhub-admin.sh` | `3a848626b6624b7a6d66d07cc05d5fa58412fa889862c98abe9f04ef6af34f09` |
| 已退回云36且现装批准仍为云37时更新 | `/home/olume-admin/skillhub-admin-4fd1830c013df093/restore-cloud36-from-cloud37.sh` | `7d0170b9b15eaacd81d19e4e46fe52cf0c0ff4216e882ec37ae8fa7e33b7ea4b` |

## 串行激活

确认当前云36、固定云37摘要、两个审批脚本摘要和现存两个 H5 回跳。经现有 `olume-admin` 受限 SSH 执行以下动作。收到冷备 `verified: true` 后再激活。冷备创建命令本身会校验备份，过程中保留旧 H5 与新增 m 回跳配置。

```sh
sudo -n /usr/local/sbin/olume-admin stop olume-cloud
sudo -n -u olume /usr/local/libexec/olume-cloud-backup create
sudo -n /usr/local/sbin/olume-admin activate-cloud 0.1.37-8ae6f561
```

复核 `current`、公网健康与两个 H5 入口后，在已授权的阿里云管理员通道执行批准更新。

```sh
printf '%s\n' '3a848626b6624b7a6d66d07cc05d5fa58412fa889862c98abe9f04ef6af34f09  /home/olume-admin/skillhub-admin-2b82a9c962ef4afc/install-skillhub-admin.sh' | sha256sum -c - &&
  /bin/sh /home/olume-admin/skillhub-admin-2b82a9c962ef4afc/install-skillhub-admin.sh
```

验受限审核 `pending`、`pending-visibility`、正式市场目录和已有下载，并用获准专用独立 OLUME 账号登录、访问资料、退出。尚未换码的授权及现有 WSS 连接会在云重启时中断，持久会话通过同状态隔离测试。新旧批准不同的短窗口中受限审核入口会拒绝操作。Nginx 专属 200 MiB、H5、TURN 与两个旧 API 服务无需改动。

## 回切云36

收集健康和当轮行为结果，停服做一份此刻的加密冷备并明确校验，再用固定 `activate-cloud 0.1.36-30ffd3cf` 回切。云37与云36沿用同一 V5 格式，先按实况核对新写入。恢复快照前需另外审查回切点之后的登录安全事件、审批和已发布包，避免把鲜活状态回退到旧批准。若正向批准已安装，用以下脚本恢复批准。若正向批准未安装或已自动撤销，云36审核 `pending` 应直接通过。

```sh
printf '%s\n' '7d0170b9b15eaacd81d19e4e46fe52cf0c0ff4216e882ec37ae8fa7e33b7ea4b  /home/olume-admin/skillhub-admin-4fd1830c013df093/restore-cloud36-from-cloud37.sh' | sha256sum -c - &&
  /bin/sh /home/olume-admin/skillhub-admin-4fd1830c013df093/restore-cloud36-from-cloud37.sh
```

回切后应重新核对老、新 H5 回跳和 SkillHub 审核。原生密码能力将随旧包暂不可用。

## 深圳新云执行结果

2026-11-16 00:23（北京时间）完成已校验加密冷备 `cold-20261115T162343Z-c64364a482cb49a89ce796845f93dc6d` 并激活云 0.1.37。第一次命令的管理入口路径误写为 `libexec`，sudo 拒绝运行，服务仍 active。核对现场既有规则后使用 `/usr/local/sbin/olume-admin`，未改 sudo 配置。

公网 `/api/auth/providers` 声明独立密码和通道密码两个原生入口。两个 H5 首页和云健康返回 200，四个服务 active。云助手 `t-sz0737bslkheigw` 更新匹配版本的 SkillHub 批准，SSH 复验 `pending`、`pending-visibility` 都返回有效 JSON。

使用专用自有测试账号经过公网原生入口完成独立密码、单次 code、设备及 PKCE 绑定换码、身份读取、SkillHub 公共目录 10 项和退出撤权。授权响应为 no-store、无 Cookie/跳转；错设备、code 重放及退出后身份访问各返回 401。两个 H5 独立 BFF 的公网 `/auth/start` 各生成本域回跳，云登录页 CSP 只放行对应目标。未再次提交 H5 登录表。官方通道现场已声明，云37旧版兼容及 MFA 仍以隔离结果为准。

同日先通过云助手 `t-sz0737bb6sl41kw` 将 `m.olume.cn` 升为独立 H5 0.1.14（`b2ef49017105d17d2be9f78c262dfc8054d1164d`）。三个公网启动脚本逐一匹配构建摘要，匿名会话 401，实际 PKCE 显示 OLUME 登录表，无第三方脚本或图片。真实配置的文字发送与任务停止为 0；精确发布包在合成账号登录后不声明两项能力，各请求 403。旧 H5 的首页 SHA-256 仍为 `e14169f71a0e97b185c9875a61ceafa1f7bc824d20dcdab02c6cf43cd2a8d666`。升级器只作用 m 的独立 systemd drop-in，保留回退。公网 m 实际手机控制另验。

再用同一专用账号和隔离 Cookie jar 完整走公网 m 0.1.14 密码表单、精确 PKCE 回跳、会话和设备目录。回跳重放 401，会话 Cookie 为 `__Host-`、Secure、HttpOnly、SameSite=Lax、Path=/。会话不开放文字发送与停止，用目录中不存在的合成设备标识请求均为 403 `PILOT_READ_ONLY`。正常退出时清除 Cookie，旧 Cookie 查会话和设备均为 401。未发送实际控制命令。
