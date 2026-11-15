# 下一代 OLUME 国内云35执行记录

2026-11-15 北京时间。维护者确认首发部署在国内，`c.olume.cn` 是尚未正式上线的下一代站点，可随时维护。旧版仍使用 `api.olume.cn` 与 `api.olume.ai`，保留两站既有配置、用户和密钥。

## 实际激活

受限运维先确认原 current 是 `0.1.26-aadb8983c`，核对旧版和云35 manifest 摘要，再在 19:06（北京时间）停独立云进程。固定工具创建并直接校验加密全冷备 `cold-20261115T110620Z-3da3919b2cbb4e7389f08b19dab2d6c5`，10 项文件、11618 bytes。然后激活 `0.1.35-2c09bc44d`，源码 `2c09bc44dd5d260ddf5dd582ac71deec62df0809`，固定 manifest SHA-256 `2f502124ca4057353d3f8d6f2bbd309483b98c8068193d039bc19542cb564367`。运维入口校验发布物文件集、散列与权限，以 olume 运行。

公开 HTTPS 验收通过健康 CN、可信 issuer、匿名模型目录、JWKS，设备和官方模型接口匿名返回 401。云、TURN 与 Nginx 均 active。两个旧 API 的根路径仍分别在 `47.106.65.94`、`47.84.12.184` 返回 200。本次升级保留当前服务 env；健康检查未登入真实账号、调用收费模型、写入旧 API 或申请新的公网权限。

## 后续管理员切换

新机 root 管理员控制台使用 [固定配置切换脚本](../deploy/alicloud/apply-cloud35-domestic-config.py)。受限 SSH 可备份、启停和激活固定版本，但不能写 `/etc/olume-cloud/cloud.env`。脚本在 `/home/olume-admin/cloud35-domestic-apply-20261115/config.py` 暂存并再次校验 SHA-256 `9578a7e44c82d2cd9d03c8a784b5690c9bf0c003bf956e6853fd0974309a13fe`。直接以受限 SSH 执行按预期拒绝。

```sh
printf '%s  %s\n' 9578a7e44c82d2cd9d03c8a784b5690c9bf0c003bf956e6853fd0974309a13fe /home/olume-admin/cloud35-domestic-apply-20261115/config.py | sha256sum -c - &&
  /usr/bin/python3 -I /home/olume-admin/cloud35-domestic-apply-20261115/config.py identity-on
```

- `identity-on` 开启国内旧站身份核验，固定网关 `https://api.olume.cn` 和新版部署标识 `olume-cn-next-20261115`。仅用指定测试账号验旧站核验、独立登录和回环授权。此配置是实例级开关。
- 上一步验证通过后，以同样摘要命令执行 `models-on`。同账户和标识保留，公开给此启用阶段的 schema 5 目录限 `deepseek-v4-flash` 和 Pi，使用 `openai-completions`。需后续确认获准测试账户的新版专用模型绑定、推理和账单。故障时以同样摘要命令运行 `models-off`，恢复仅身份。
- 当 `https://h5.olume.cn/` HTTPS 就绪后，独立运行 `h5-on`。只增加精确 HTTPS 回跳 `https://h5.olume.cn/auth/callback`。如果需要撤回，新登录可用 `h5-off` 关闭；如需结束已有 H5 会话，先撤下 H5 入口或停止 BFF。

每阶段先在私有目录准备原始 env 和仅改变允许键的候选，以 olume 用户执行已核验的离线 V5 预检。检查通过后生成并校验冷备，再原子替换配置。健康检查失败会尝试恢复原 env 和重启；原配置仍无法恢复时记录内部路径供管理员继续处理。脚本既不输出密钥也不新增 sudo 授权。

已在合成目录验证五个允许动作、预检失败恢复、健康失败恢复和目标键重复拒绝。现有预检的七个合同测试通过。线上阶段启用结果以实际执行回执和真实入口验收为准。

真实账号、群、媒体和新客户端端到端检查随对应功能启用后复验。需要回退主版本时先审阅云35已写入的状态，使用既有全冷备恢复到隔离目录验收，不能直接让旧二进制读取新增状态。 [云35隔离恢复证据及 H5 材料](cloud35-domestic-canary-2026-11-15.md)
