# 公共 ModelRegistry V6（2026-11-03）

本专项的固定基线与最终交付记录。公共 HTTP 宿主是按公开客户端合同新增的 OLUME 实现，不是取得了上游私有 Server 源码。账户 `/api/model-access/models?schemaVersion=5`、凭据、模型执行和现有消费者取消/预算/LKG语义不变。runtime、根版本及部署由总控串行整合。

## 固定来源

- `makecindy/cindy` / `v0.1.121` / `727afb1ad6902176e2ec55254154b900c489a998`，Apache-2.0；GitHub API于2026-11-03北京时间核验tag与最新正式release仍匹配。仓库身份confirmed，9004 stars，pushed_at `2026-11-02T16:20:03Z`，verified_at `2026-11-02T16:24:47+00:00`，星标不作为实现质量判断。根LICENSE/NOTICE与作者信息保留。
- D消费者合同 `a21d75dea` 的 `docs/upstream-parity/2026-11-02-client.md:922` 已读取；该目录V6与账户V5是独立合同。
- 完整上游纯模型包先提取到 `.codex-audit/model-catalog/upstream`，未装新依赖，使用已锁Node22/pnpm10/TS5.9.3/Vitest3.2.7。原59文件、1616项测试全部通过（8.06秒），日志 `upstream-tests.log`。首次命令因相对config重复拼接未进入测试，改绝对config后运行成功。

## 行为与源码映射（实施前建立，验收后逐项更新）

| 行为 | 固定上游入口/实现/测试 | OLUME目标 | 当前状态 |
| --- | --- | --- | --- |
| 匿名公共目录V6 | `source.ts:CATALOG_API_PATH`、`catalog.ts:parseCatalog`、`catalog/{providers,model-registry}.json`、`source-registry.test.ts` | `services/model-catalog/{catalog,index}.ts`，真实HTTP GET、构造期完整校验与序列化 | adapted-port（公开合同适配宿主；不声称移植私有Server） |
| 接口身份与凭据同源边界 | `modelAccessBean.ts`、`modelInterfaceContract.ts:modelInterfacesError`、`modelAccessValidator.ts`、`providerInterfaceRoutes.test.ts` | 原模型协议包直接升级固定快照，模块使用原校验器；跨域/悬空profile拒绝整个候选 | direct-port |
| V5精确投影 | `modelInterfaceContract.ts:projectRegistryV5`、`modelRegistry.ts`同revision比较、`source-registry.test.ts` | 调用原projectRegistryV5；所有旧默认/排序/引用/媒体保持，HTTP比对原投影相等 | direct-port + adapted-port HTTP |
| 媒体能力与本地运行时 | `docs/model-registry-v4-media.md:180`、`docs/dev-rules/model-catalog-maintenance.md:359`、`localModelCatalog.ts` | V5/V6单一media=1才返回完整目录，单一local=1控制llamacpp；其余Ollama/推荐/metadata不变；ETag按响应字节 | adapted-port |
| 旧端冻结数据 | 公开客户端没有私有Server冻结产物；媒体前公开父提交 `f7215b10d0896be3ce1786d9097c6d560503c2f1` 有固定V4、2026-09-08 revision | `legacy-v4.json`保留两个历史公开JSON合并后的原数据；校验副本，不序列化新解析器的扩展结果 | intentional-divergence：私有冻结产物不可核验 |
| 取消/超时/重试/LKG | `source.ts:loadCatalogWithSource`，主/旧源共享15秒，低版本成功响应才一次V5协商，缓存按实际URL | `source.ts`逐字节保留，原测试与新增consumer.test.ts实际HTTP→文件LKG→重建IO、超时、恢复、撤回与降级 | direct-port |
| 账户隔离 | `parseListModelsResponse`仅到V5；OLUME `apps/account-service/src/service.ts` | 只静态公共数据，不读取账户模型文件/凭据；原账户185项及原生入口401边界通过 | direct-port：账户源码未改 |
| 宿主与打包 | `services/runtime.ts`的beforeHandle模块链；`scripts/build-release.mjs` esbuild | `integration/runtime.patch`针对总控0e9c713b7；只读主仓，临时归档副本应用后，原入口编译/HTTP/重启通过 | adapted-port；总控正式整合部署待执行 |

完整链已覆盖客户端source→parse→registry/interfaces→缓存与回退，以及现有服务beforeHandle/错误/关停。公共目录仅内存不可变快照，没有新IPC、Jotai、持久化迁移或后台轮询；客户端这些边界沿原实现。服务不能从公共描述推断账户成员资格。真实供应商推理、私有后端冻结内容、生产部署和跨平台运行均不作为本地测试已验证项。


## 交付范围与保留差异

`packages/model-providers/{src,catalog,scripts}`完整同步v121原包，不仅挑类型或表面名称；包括接口路由、原consumer及全部59测试。`provider-interface-models.json`按上游删除，新增`modelInterfaceContract.ts`与`sync-registry.mjs`等原文件一起保留。两个此前缺失的测试支持文件 `tools/pi/sync-model-catalog.mjs`、`docs/examples/model-catalog.md` 同样直接复用。共114个源码、数据、测试及支持文件已逐字节与固定上游比对；逐文件SHA和旧快照来源Git blob见 `services/model-catalog/provenance.json`。没有新增/安装依赖，没有运行供应商目录抓取或推理命令。

完整响应由原拆分providers/presets与Registry组装，经原parseCatalog校验；包含139个Registry条目、156个baseModels、67个interfaceProfiles。providers保持公开正本的xai成员列表，其他内置身份卡仍由客户端原mergeWithBundled处理。没有把bundled中的XD向量候选当作自有网关当前可用能力；原source返回三类XD媒体的unverified标记，真实会员资格仍只归账户V5接口。未改客户端端点；总控负责可选modelCatalogApiBaseUrl与modelAccessApiBaseUrl的独立启用边界。

HTTP模块不认证公共目录，也不读取账户/环境/模型文件/真实key，不产生外连。启动时校验全部候选变体，非法候选抛错阻止启动；无请求中刷新、写盘、数据库或后台计时器。GET/HEAD提供实际字节数、强ETag与必须重验证的公开缓存；支持弱匹配/标签列表/星号304。其他方法405；错误no-store。响应只依赖请求版本和能力声明，与Cookie、Authorization、Host及region无关。

明确保留以下兼容边界，不能据本批声称所有上游Server版本已复现：

- 无media、未知/重复media、显式V4均返回固定公开历史V4快照，revision永远为`2026-09-08T07:58:08.918Z`。它是媒体扩展前父提交`f7215b10d0896be3ce1786d9097c6d560503c2f1`的真实公开数据（88模型/81公共型号/27预设），不是私有Server的冻结产物；回退方案是保留这份文件及前一服务发布，获得经许可的原冻结产物后单列替换证据，不能悄悄改同revision内容。
- V4的完整媒体/参考价展开、V1–V3的冻结响应仍为`blocked`（缺原Server冻结数据/投影实现，当前专项只承诺V5/V6完整请求）。显式V1–V3、未知schema或重复schema返回400；缺省schema按5选路。V4仅支持上述冻结响应，不冒充完整V4。这与原私有Server对未知版本回冻结V2的细节不同，标`intentional-divergence`；原消费者HTTP400不会协商V5而走LKG/bundled，行为与原测试一致。
- 未声明或重复/未知registryLocalRuntimes只剥离llamacpp，不撤销Ollama包装、本地型号或featuredIds，也不改变revision。media未声明时local=1不能越过冻结分支。
- 新数据回撤必须用更高revision及retired；本批没有管理写接口或热更新配置。HTTP消费测试证明较新撤回不会被旧目录/bundled复活，同revision异内容保留LKG，V5精确投影也不能降级已接受V6。

## 测试结果

1. 锁定原包先运行：59文件/1616通过（8.06秒）。
2. 移植后原包加新增服务/消费测试：61文件/1643通过（8.56秒），其中新增27项。账户包独立回归16文件/185通过（9.87秒）；根、模型包、账户包TypeScript通过。
3. 总控`0e9c713b7d4d8005391746d3cd837494c5edcf7c`（cloud18部署证据HEAD）只读归档到自己的`.codex-audit/model-catalog/runtime-source`，覆盖本批协议/新模块后应用runtime及协议版本补丁：根TypeScript通过，真实宿主与全冷备份2文件/42通过（16.81秒）。没有修改主仓。
4. 从该副本的真实`services/server.ts`编译Node22 bundle，metafile确认新HTTP模块、V6 JSON和冻结V4 JSON均被打入。macOS arm64原生Node子进程仅回环启动，禁用网关，使用临时合成数据；V6/V5、媒体/GGUF开关、冻结响应、账户models/credentials仍401、healthz、SIGTERM正常退出、同目录冷启动、完整响应与ETag稳定/304全部通过。最终`native-server-smoke-final.log`记录passed。这是候选bundle，不是正式clean发布包或线上验收。

以上实际功能测试集合1870项（1616原包只计一次）加原生服务smoke；不把上游预跑或局部失败/重跑重复累计。首次新增HTTP用例的账户V5夹具漏写必填accountTier，原校验器正确拒绝；补全合成夹具后通过，没有放宽校验。所有请求只到回环，文件缓存只用临时目录；没有访问真实模型/凭据或公网服务。

```sh
export PATH="/Users/horacejett/.cache/olume-next-tools/bin:/opt/homebrew/bin:$PATH"
pnpm exec vitest run --config services/model-catalog/upstream-tests.config.ts
pnpm exec vitest run apps/account-service/src --maxWorkers=2
pnpm exec tsc -p tsconfig.json
pnpm --filter @cindy/model-providers build
pnpm --filter @olume/account-service typecheck
# 在应用runtime.patch的总控源码副本中：
pnpm exec vitest run services/runtime.test.ts services/full-backup.test.ts --maxWorkers=2
# bundle由总控实际services/server.ts以Node22/ESM、ws require banner及原external编译：
node services/model-catalog/integration/server-smoke.mjs /absolute/path/to/cloud-server-candidate.mjs
```

## 总控接线与版本

先整合本批源码提交，再在总控执行 `git apply --check services/model-catalog/integration/runtime.patch` 及apply。补丁仅3处：导入、构造静态目录、在关闭状态检查之后且账户处理之前调用handleHttp。不把纯HTTP模块塞进WS/close模块数组；没有无意义的空升级/空关闭函数。初始化失败由既有宿主catch释放账户/keyring及已建服务。

`integration/baseline.json`记录总控完整base commit、runtime前后SHA和补丁SHA；重放已核对逐字节一致。`integration/package-version.patch`单独将model-providers 0.0.0→0.0.1，按总控拥有共享版本的约定本分支没有直接写manifest；总控需同步其根版本/CHANGELOG/README/AGENTS/lockfile所需元数据。正式部署后可用实际公共V6 URL复验，无需账户key。客户端入口独立启用与正式服务发布由总控负责，本批不把服务代码存在说成产品已可达。

code-simplifier仅复核本批自有代码：目录构建与HTTP处理分为两个小模块，复用原校验器/投影/consumer，没有复制接口选择算法；静态响应一次构建，测试按HTTP合同与原消费者两组组织。只整理原生smoke超时的监听清理，原114个文件保持原样，不顺手重构上游。

macOS真实Node入口已实测；Linux/Windows未运行。静态核对公共模块仅Node crypto/http/Buffer及打包JSON，无OS路径、shell、进程或原生资源依赖；测试smoke的信号退出不作为Windows运行已验证。生产HTTPS、正式clean发布、旧私有冻结产物和客户端38真实UI入口仍待总控验收，整体跨版本服务对齐仍部分完成。
