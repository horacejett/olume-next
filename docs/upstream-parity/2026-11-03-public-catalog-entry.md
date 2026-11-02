# OLUME 公共模型目录实际入口（2026-11-03）

固定上游makecindy/cindy v0.1.121 / 727afb1ad6902176e2ec55254154b900c489a998，Apache-2.0；本轮模型服务专项在00:24核验正式release/tag不变。客户端此前V6已分项整合，不代表公共云入口已可达。

## 入口和来源映射

| 行为 | 固定上游/已有源码 | 本次实现和证据 | 状态 |
| --- | --- | --- | --- |
| Catalog启动、缓存、区域切换 | createDesktopProviderService.buildSource → model-providers/source.ts → parseCatalog → active-catalog | 同入口优先读取可选modelCatalogApiBaseUrl，缺省沿modelAccess；旧地域响应拒绝、共享15秒与LKG保持原实现 | adapted-port |
| 可选字段与信任 | clientEndpointSchema/Origins/Resilience → 随包config → clientEndpointsService | 新字段HTTPS/无URL凭据/区域域名规则；旧清单补空，schema仍1，无CDN发布 | adapted-port |
| 公共目录不能开放账户网关 | appCapabilities → model-access/index/credentialsStore → effectiveEndpoint | modelAccessApiBaseUrl仍空，capability不读公共目录字段；账户models仍V5，凭据/推理未开放 | intentional-divergence：服务独立部署所需边界 |
| 伙伴公开头像对象上传 | chatServer.publishActorProfile/原ossPublicUpload → /api/oss/presign-put | CN随包ossApiBaseUrl接已部署c.olume.cn，原上传/当前owner检查不变；账户任意头像编辑仍关闭 | adapted-port |
| 群内头像编辑UI | v121 ChatGroupSettings/chatServer完整avatar action | 当前主线只有nickname，D已接完整原链补齐任务；云18支持和固定消费者测试不是当前UI证据 | not-started（客户端增量） |

CN/dev只连新c.olume.cn，Global保持空且不借CN身份；本地示例使用loopback。没有修改旧生产路由、更新源、手机原生身份、自动启动客户端、真实模型/ASR/IM，也没有部署移动OTA。

## 验收

新增公共目录独立地址/跨区域乱序行为先得到1失败30通过，证明旧buildSource仍只认网关地址；实现后31项全通过。160项desktop（目录区域重载、能力隔离、端点服务、原公开上传）和126项共享（解析、随包、缓存、区域/凭据拒绝）全部通过，端点本地文件Node4项通过。shared/desktop类型通过，29bundle通过，保留既有大chunk提示。日志 .codex-audit/{catalog-entry-red,catalog-entry,endpoints-shared,endpoint-files,typecheck-shared,typecheck-desktop,build-bundles}-0.0.39.log。

同步修正既有manifest测试的陈旧“所有服务地址为空”断言为精确已部署CN服务白名单（auth/chat/device/OSS/catalog），其余和Global逐字段仍空，不删除断言。公共目录加载不增加UI布局，未重复整仓或实机；code-simplifier复核仅两个地址选择表达式，无新增框架/存储层/依赖。

云0.1.19 @0e9b8024a69efde7ca08cd6a15dc79f03ae9db2d已同SHA macOS/Ubuntu完整发布/冷恢复后00:47部署。真实https://c.olume.cn的完整目录由当前客户端parseCatalog/projectRegistryV5/loadCatalogWithSource验证：V6 revision2026-10-27T15:16:20.193Z、67接口，V5精确投影相等，ETag304和HEAD长度正确；原消费者单次远端加载后合成断网能从LKG恢复，未认证账户models/credentials仍401。服务日志.codex-audit/public-catalog-0.1.19.log。未启动Electron，没有真实模型调用；正式原生产品与任意NAT/手机仍未验。
