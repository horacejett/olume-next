# OLUME 国内云 0.1.33 开启账号和模型前的配置预检

2026-11-15（北京时间）。固定发布物 `0.1.33-6d68b0a22` 已入库；线上实例仍为 `0.1.26-aadb8983c`。双区真实账号、独立密码、模型绑定及 DeepSeek Flash 推理已通过隔离实例验收。此次在相同发布物上补国内现网配置变更的离线预检和配套审核工具准备。记录中使用合成配置和空数据目录。 [固定产物](cloud33-domestic-pilot-2026-11-15.md) · [双区实测](global-live-account-model-2026-11-15.md)

本轮核验公开上游 `makecindy/cindy v0.1.136 @7227e8311a2d782f399323b21483c072fb1353b8`，Apache-2.0。本工具复用 OLUME 已入库发布物的 `operations.mjs preflight`，验证公开客户端仍消费的账户与模型合同。没有修改账户运行时、自有域名或客户端协议。 [上游发行](https://github.com/makecindy/cindy/releases/tag/v0.1.136)

## 操作员预检

由现有运维流程在私有目录准备在用配置的可信副本及下一阶段配置，沿用 issuer、数据目录、签名和加密密钥、监听、反代及 TURN 配置。检查器比较两份私有输入并调用已校验发布物中的离线预检，标准输出只包含状态、阶段和 schema。不要将这些私有文件放在部署包或聊天中。

1. **账号先启用。** 从 `disabled` 改为 `identity-only`，配置 `https://api.olume.cn` 和固定国内部署 ID，留空模型配置时应省略该字段。只在受控试验入口验证已指定测试账号、独立密码、续期与设备撤销。纯身份模式对入口范围内符合网关规则的账号生效，单靠此配置无法限定测试人群。
2. **模型再开启。** 保留同一网关和部署 ID，改为 `new-api`，使用只公开已验证 `deepseek-v4-flash` 的 V5 试验目录。模型目录用于展示并与账号授权相交，推理权限和额度仍由 New API 实施。验原会话、显式模型授权、流式推理、取消和消费账单。
3. **撤回模型。** 使用保存的同部署 `identity-only` 配置停用模型入口，保留已建立的独立账户和会话。本次预检支持这三对配置；线上状态写入后，回旧二进制或恢复备份另按同一维护窗口的恢复方案执行。

```sh
/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node \
  /home/olume-admin/cloud33-transition-check.UK4nH0/check-cloud33-gateway-transition.mjs \
  /opt/olume-cloud/releases/0.1.33-6d68b0a22 \
  /private/baseline.env /private/next.env
```

以上两个配置为占位路径；生产时使用对应窗口中经确认的私有文件。现有原始预检拒绝带实例锁的状态，故带在用目录的正式预检应安排在已确认停止该实例后的维护窗口。窗口前可使用双方相同独立目录的离机备份演练。返回 `checked` 只说明配置增量与当前可读的 V5 状态满足检查。它不执行备份、启动、账号授权或公网健康检查。若返回 `blocked`，保留运行与恢复记录，先排查固定发布摘要、配置文件和原始预检结果。

## Ubuntu 已备材料

| 文件（在 `/home/olume-admin/cloud33-transition-check.UK4nH0/`） | SHA-256 |
| --- | --- |
| `check-cloud33-gateway-transition.mjs` | `2ce4c798e1edf8351533390cc3931a686175adb272d741c69cc9e45b145b3b2b` |
| `market/install-market-admin-20261103.sh` | `e6e3309e530c0cd9a768306b6231e84365c7f45137f74a6ccd1c7b8b7f9b2498` |
| `skillhub/install-skillhub-admin.sh` | `20d4ad107c27f002943d2f48aa4911bb3eb7f9873d48614f3787a718b04299a4` |

两个首次安装候选由既有生成器从固定云33发布物提取，暂存后重新核对摘要与 Shell 语法。激活窗口阶段由管理员按脚本声明的地址放置同包配套文件。Market 固定读取 `/home/olume-admin/market-admin-20261103/`；需先另存该路径现有的云26材料，再放入本轮 Market 文件。SkillHub 读取 `/home/olume-admin/skillhub-admin-530c2b55848332c8/`。两个安装器的 `current` 检查均固定云33；云31的 Market 更新器要求已安装的批准记录，现场缺该记录。按既有顺序保留 128MiB Market 和 200MiB SkillHub 的精确代理路径。现网 Nginx 语法检查通过，站点摘要为 Market 安装器认定的原始配置。现有固定 sudo 允许服务启停、激活、备份和 Nginx 检查/重载，对私有 `cloud.env`、审核工具或系统规则安装仍需要管理员窗口。

## 验收结果

- 云全工作区 `pnpm typecheck` 通过。`node --test deploy/alicloud/check-cloud33-gateway-transition.test.mjs` 在 macOS 和 Ubuntu 各四项通过。
- 在 macOS 和 Ubuntu 以固定云33发布物验证三阶段成功、错误国际网关拒绝及合成状态目录无变化。Ubuntu 前后核对现网 PID 和 current，云26及 TURN 维持 active。
- 审阅沿用现成 Node env 解析、已验证发布物和拒绝式预检，新增脚本不复制密钥解析、账户状态迁移或运维授权逻辑。实际公网配置、系统安装、正式客户端端点及 HTTPS H5 在现场另验。 [既有升级与回退步骤](cloud31-upgrade-2026-11-10.md)
