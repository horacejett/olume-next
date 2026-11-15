# 国内移动网页迁移到 m.olume.cn

0.1.36 账户服务增加国内 Web 的迁移开关。原 H5 入口 `https://h5.olume.cn/` 保持服务与原有回跳。新 H5 以 0.1.12 独立发布，使用新的浏览器会话和主机限定 Cookie，用户首次打开新域需要登录。两个入口都用 `https://c.olume.cn` 认证与中继。新入口显式关闭写入。本次部署限于网页入口和下一代账户服务的回跳配置。

## 已核验材料

| 对象 | 固定证据 |
| --- | --- |
| 云 0.1.36 / 账户 0.0.34 | `30ffd3cfed661d2079bd057e6144116d58cf1d45`，远端分支 `codex/olume-cloud`。macOS 全量类型、账户 HTTP 和预检 29 项、云宿主 20 项、同一固定产物回环发布及完整冷恢复通过。Ubuntu `/opt/olume-cloud/releases/0.1.36-30ffd3cf` 文件/权限/散列复验 150 项，manifest SHA-256 `e63f4d9b04068dcbed211fcb77aad1a87befe6ec4295156ab82c7c5efb11c160`。 |
| 移动 H5 0.1.12 | `9b2cf69fdc56005603728c9fc0441abed781869c`，独立仓库 `horacejett/olume-mobile`。Ubuntu 暂存运行包 5 项、Expo Web 125 项，通过安装器 `verify-artifacts`。 |
| 独立站点安装器 | `deploy/alicloud/prepare-olume-h5-mobile.py` 从已运行的 H5 安装器生成单文件。SHA-256 `4ba75599389c45727ad42bd375924604cf45e437921df6459328c8d117e2e8d8`，服务器 `/home/olume-admin/olume-h5-m-012-stage.qPCpv3/install-olume-h5-m.py`。Ubuntu 回环 Nginx 五项和三个独立 systemd 单元通过验证。 |
| 增量回跳维护工具 | `deploy/alicloud/apply-olume-h5-mobile-callback.py`，SHA-256 `0255e640029fb7f538ce195f6181c59e1c5eb8f6abd0633ddd0ceb133b9bf145`，同服务器暂存目录。合成配置验证了启用、关闭及公网检查失败后原配置恢复。 |

## 放行与回退

1. 查询 `olume.cn` 两个权威 DNS，均应返回 `m.olume.cn A 120.76.219.42`。保留 `h5.olume.cn`。服务器管理员先将站点脚本复制到 root 私有目录、核验上述 SHA-256，再运行 `python3 -I <脚本> install`。安装器先引入只供 ACME 使用的独立临时站点，再用已有 Let's Encrypt 账户签发 m 的独立证书。正式服务以动态普通用户监听 `127.0.0.1:4181`，独立单元 `olume-h5-m.service` 和续期 `olume-h5-m-renew.timer`。安装前后检查 `c`、旧 `h5` 和 TURN。
2. 在已授权服务器上用原受限管理入口停云、创建并验证加密冷备，再 `activate-cloud 0.1.36-30ffd3cf`。先验证原回跳，激活不会自动启用新回跳。
3. 从管理员控制台复制、验签增量工具并运行 `python3 -I <脚本> enable`。仅增 `OLUME_ACCOUNT_WEB_CALLBACK_SECONDARY_URL=https://m.olume.cn/auth/callback`，保留 `OLUME_ACCOUNT_WEB_CALLBACK_URL=https://h5.olume.cn/auth/callback`。工具再次检查 V5 冷备、离线 preflight 与原子更新，随后验证两个真实公开 Web authorize 和独立 CSP。前两步云版本激活及此处配置变更各有一次短暂云重启。正式域名用专用账号在浏览器分别做登录、读取、退出后再更新交付链接。
4. 回退新回跳用相同固定工具 `disable`，原 h5 继续可用。回退新站用独立安装器 `rollback`，移除 m 的系统单元和站点配置，证书和归档留作重试。云 36 仅改配置和登录回跳匹配，沿用 V5。需要回退二进制时先移除新回跳，再按固定云切换流程恢复云 35；按冷备和验证结果决定是否恢复数据。

## 本轮状态

Ubuntu 固定云包回环实例以独立合成账户通过两域 CSP、表单提交、PKCE 一次性兑换、重放拒绝和回跳地址拒绝。Ubuntu 固定 H5 包独立运行通过 m 域名 Host、只读页面、其他 Host 400、匿名会话 401、c 自有认证跳转及安全主机关联 Cookie。macOS 用同一固定 35、36 产物通过 `smoke:deployment --from-release` 双向同状态切换及完整冷恢复。服务器已安装的受限工具对这两个发布通过离线激活校验。

北京时间 22:53:05 至 22:53:09，独立 `c.olume.cn` 由云35激活到固定云36。停服、加密冷备、激活至回环健康共 4.050 秒。备份 `cold-20261115T145305Z-8d5bda884aa0413a90a9cbefd54d1447` 已校验，11 文件、25538 bytes。受限管理入口报告 `{ "status": "ok", "version": "0.1.36" }`，`current` 指向 `0.1.36-30ffd3cf`。回环与公网健康报告 `{ "status": "ok", "region": "cn" }`。云/旧 H5/TURN 均 active，旧 H5 续期 timer active。旧 H5 只读首页 200、匿名会话 401、精确旧回跳 200 与 m 回跳 400。公网公开模型目录 V5 和 V6 均按各自参数返回；无认证的账户资料、模型访问和 ICE 均 401。

本轮激活沿用原云配置。两权威 DNS 尚无 `m.olume.cn` A，独立站点、证书及新回跳仍待放行。后续再完成 m 的实际浏览器登录和读链。受限激活工具在启动失败时会停止服务并报告人工审阅，由值班人员依据双向 V5 隔离演练和本次冷备选择回切。

## 正式移动域与双回跳已启用

`m.olume.cn A 120.76.219.42` 已在阿里云两台权威 DNS 查到。云助手 `t-sz07375nwpb96v4` 完成独立 nginx 站点、证书、H5 0.1.12 服务及续期单元。首次回跳开启的 HTTP 探测漏带 `Accept: text/html`，独立 BFF 因此返回 404，配置变更停止。修正后工具哈希 `8580cfeccf89a2ee3acf718344b5d9f41f21804f7bb045728929e46d2ca63200`。云助手 `t-sz07376nib2s0zk` 以退出码 0 启用双回跳并安装 SkillHub 受限审核和独立上传规则。

公网 `m` 首页 HTTPS 200，两个精确回跳授权页 HTTP 200 且 CSP 仅接受本次目标。用专用账号实际完成 m 的 PKCE、会话和设备目录查询。跨站 Origin 返回 403，m 的测试 Cookie 用于 h5 返回 401，退出后测试会话返回 401。原 h5 HTTPS 与服务保留，m 仍运行 H5 0.1.12 只读。旧 API 站点配置保持原值。
