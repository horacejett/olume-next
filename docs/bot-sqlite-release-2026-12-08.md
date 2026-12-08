# 独立 BOT 同库发布与回退

现网独立 BOT 已完成 SQLite 转换。日常更新使用同库发布器，原 JSON 转换安装器仍留作既有迁移与恢复用途。BOT 的 SQLite 格式和写入行为需先证明与回退版本兼容。

## 精确产物演练

2026-12-08 在 Ubuntu Linux 回环 namespace 使用发布目标的 Node 22.22.3。基线 `f787524baf0f3c197568262934a50b01852266f5` 185 文件，发布清单 SHA-256 `8dac7f511dc6911d6e32299151d47e6e182a4fef2e7067d7e59a97e37e3fdd6e`。候选 `66dd629d0d5595d43170efc6369b413349464b55` 204 文件，发布清单 SHA-256 `be319e1daf723539aa8f53395c6fec2f3da9042d9df699641ee2e162859aa42d`。两个包的全部文件逐一核验。

- 用基线发行 CLI 建立两名合成账户，真实 PKCE 登录及鉴权桥通过。非法 bearer 拒绝，已登录未入群者也无法搜索房间。
- 从基线 JSON worker 生成两份 SQLite。依次启动基线 SQLite worker、候选 worker、回退后的基线 SQLite worker。新旧 CLI 都能验证同一份当前数据，活动写锁存在时离线检查拒绝。
- 候选可查旧话题，新增一条回复并封存附件。旧版恢复后通过原历史接口读取新回复，下载附件字节相同，并可再写一条新回复。两份 DB 的设备号及 inode 均保持。账户 PID 保持 1493，健康和带既有 token 的身份请求各 50 次全部通过。
- 演练的 BOT 启停使用隔离子进程。systemd 控制逻辑通过定向测试覆盖正常回退、目标就绪失败自动恢复、指针更新后中断重跑、拒绝反向抢占在途事务，以及人工停机保护。正式 Nginx 与 systemd 运行边界由生产前置核验。
- Node 22 全量类型检查通过。macOS 和 Ubuntu 各通过 21 项安装器定向测试。

重跑需要 Linux 临时 namespace 和两份完整发布目录。仅在新的 namespace 内启用回环并以普通用户执行下列脚本。 [可重跑脚本](../scripts/bot-sqlite-release-smoke.mjs)

```sh
node scripts/bot-sqlite-release-smoke.mjs "$previous_package" "$candidate_package" \
  f787524baf0f3c197568262934a50b01852266f5 66dd629d0d5595d43170efc6369b413349464b55
```

## 固定发布入口

构建器只打包 BOT 运行入口、SQLite 核验 CLI、已批准的启动守卫和许可证。前一版本可由初次 SQLite 转换材料或上一轮独立发布材料提供，锚定原转换版核验中继路由、BOT unit 和 SQLite 环境。

深圳当前只读核验通过。独立 BOT 仍为 `0.1.49-f787524ba`，已装 32 文件皆匹配原清单，BOT unit、云 Nginx 和 SQLite 配置与已批准首切材料一致，账户、BOT 和模型均 active。新发布器所用安装清单 SHA-256 `e5b7d225749bac1320ee77525b45d4fad2922576fdeeaefb454215e90f597a75`，脚本 SHA-256 `1bcf81c83f8033e80055519d10b1f5f5bf5c70fc3a029d63e7b74eda21036c04`。

```sh
python3 deploy/alicloud/prepare-bot-worker-install.py sqlite-release \
  "$candidate_package" "$previous_bot_stage" "$new_bot_stage"
```

生产串行操作前，核对当前固定 SHA、账户与模型健康、已验收冷备和仍活跃的 H5 发布窗口。管理员从审核过的根私有目录通过隔离 Python 运行安装器，部署时可用临时 systemd 单元保持 SSH 断开后的操作继续。

```sh
sudo /usr/bin/python3 -I /root/olume-bot-release-0.1.49-66dd629d0/switch-bot-sqlite-release.py apply
sudo /usr/bin/python3 -I /root/olume-bot-release-0.1.49-66dd629d0/switch-bot-sqlite-release.py rollback
```

操作持有 `/run/olume-admin.lock`，仅停 BOT。新旧 SQLite CLI 核验同一数据目录，原子更新发布指针，随后检查 BOT 健康、真实账户桥就绪及账户和模型 PID。目标启动失败时，安装器回到来源版并保留新数据。切换停机窗口包含两次 SQLite 离线检查和 BOT 重连。安装器中途退出后使用原动作续跑，直到私有进度为 `done` 或 `recovered`。持续失败时保持数据和两份程序不删除，依据启动错误处理。

## 深圳生产发布

北京时间 11:55:28 开始切换，11:55:33 完成，就绪于 `0.1.49-66dd629d0`。远端发布包 SHA-256 `cdb3152f839a064a6dc60e73d26454a38e477cd668b54e1e20cabe3e3a87978e`。发布器 4.779 秒成功退出。此前 1 秒间隔连续采样无持续连接，启动瞬间见一条已建立 TCP 连接。

- BOT PID 由 246770 换到 263964。登录 PID 246075、模型 PID 211631 保持。回环健康、账户发现、BOT 就绪、匿名 401 和邀请页 200 在切换前后通过。
- 站外 12 轮每轮五项全部通过，包含账户健康、账户发现、模型拒绝匿名访问、浏览器导航模式的 H5 主页面及启动脚本。另验公网 BOT 匿名 `/v1/me` 为 401、邀请页为 200，两个旧模型站点主页均为 200。
- 保留此前版本和当前两份 SQLite，异常时同一发布器回退。定向 25 项还覆盖 WebSocket 1012、按游标续读、旧游标重置与幂等回执。已记录的回退与授权行为来自合成数据演练，未访问维护者的线上 BOT 会话。
- 最近核验的生产整站冷备为 12 月 7 日 19:24:01，早于 SQLite worker 起用。独立冷备工具原来只读取首个 SQLite 转换目录，正在补支持同库发布清单。实际统一冷备需要独立维护窗口，账号与 BOT 短暂停写。 [冷备操作](bot-split-cold-backup.md)
