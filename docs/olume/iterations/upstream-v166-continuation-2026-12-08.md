# 2026-12-08 正式上游 v0.1.166 后续整合

开工及 18:03（北京时间）复查 GitHub Latest。正式版为 v0.1.166，提交 \`2a2451a9c597d63e103ba15025ddc2d1e80a471f\`，v0.1.168-beta 仍为预发行。复查时 main 为 \`d828e2ee11ecbe816726537fdb6be681d2b6829e\`。固定源树 Apache-2.0 LICENSE blob \`d645695673349e3947e8e5ae42332d0ac3164cd7\`，NOTICE blob \`8a0a725caa23a95d89f25fdd6475d847c12501f3\`。 [正式版](https://github.com/makecindy/cindy/releases/tag/v0.1.166)

## 已整合

| 能力 | 上游来源与实际验证 |
| --- | --- |
| 桌面标签页轻微移动 | 直接引入 #16254 的 SortableJS 手势阈值设置。测试使用当前 OLUME 实际文件浏览标签，验证 5 px 仍可点选、12 px 拖动。 [源码](https://github.com/makecindy/cindy/commit/ad2a9b07b5fab33171c0b1bf31077c9e3e885f41) |
| Markdown 文档大纲 | 引入 #16233 的标题解析、大纲 UI、键盘与窄栏行为及原测试。接入当前通用文件预览、标签可见性和五语种；沿固定上游的前景浮层 Escape 处理，保留旧的编辑、搜索和文件权限。 [源码](https://github.com/makecindy/cindy/commit/7ad2e204d3013bec3cb8301ec17536ab6b3f33e7) |
| Antigravity 插件源码 | 官方 0.7.2 固定源码及许可证已进入桌面仓。以实际 Forge 导出、安装包检查和语法检查验证。宿主执行、插件身份发布和模型入口分别推进。本批 Git 提交仅包含可打包源，未发布市场条目。 [引入记录](../../../plugins/olume-antigravity/README.zh-CN.md) |
| 云托管语音正常关闭 | 参照上游 #16068 的原策略补正常关闭握手与 1 秒兜底。合成环回验证供应商收到 1000、异常断线继续立即终止。云 Node 22 类型及 1,537 项测试通过，106 项按环境跳过。 [云端验收](https://github.com/horacejett/olume-next/blob/51be0acad59b06f62d76a62315efcd09e29f9e12/docs/upstream-parity/speech-close-v166.md) |

桌面 Node 22 typecheck 通过。标签手势、文件工作区及官方插件打包合计 9 组 91 项通过，包括大纲在宽窗停靠、窄窗浮层、编辑时更新、前景覆盖层和隐藏页释放 Escape。桌面仍以已单独发行的 0.0.62 为现行下载包，云候选尚未部署。

## 并行接续

- Antigravity 直接引入上游完整 ACP 执行包和桌面注册。允许采用上游覆盖临时内部入口。以实际任务、许可、Google 登录和同一原生会话接续验收。
- 云插件市场核对 #16230 公开分类投影、旧消费者回退和仅审核发布路径。运行和发布按现有云发行流程。
- v0.1.166 全版本仍按功能逐项核对，既有牌名和数据边界由最小适配维持。 [前批对照](upstream-v166-2026-12-08.md)
