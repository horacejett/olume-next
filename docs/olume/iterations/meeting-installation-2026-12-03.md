# 会议音频归档 0.1.1

从桌面「插件」选择「导入本地插件」，打开 `olume-meetings-0.1.1.olume` 并确认媒体寄存权限。打开「会议」，导入一段音频即可播放、修改标题或删除归档。单个文件上限为 50 MiB。音频保存在本机。

本批复用 `74db8cd456` 的会议插件和已有 Forge/安装流程，用当前正式的 `.olume` 扩展名交付本地包。插件 ID、媒体引用和 Library 版本保持兼容，修改标题只更新已有记录。刷新或修改标题保留同一录音的播放位置。简体中文、英语、日语和韩语用于宿主菜单，插件面板另有繁体中文。

## 构建与验收

从仓库根运行以下命令。第一条调用正式 Forge 生成 `plugins/olume-meetings/olume-meetings-0.1.1.olume`，并用实际 `GhostManager` 在临时目录检查和安装该文件。安装固定检查阶段的包 SHA，复核批准状态、媒体寄存权限、可发现的会议页及实际安装的 HTML。第二条复用会议组件预览和临时 Library，覆盖媒体导入、播放、重命名、保持定位、重启恢复、取消与删除，以及五种语言和两种主题。

```sh
pnpm exec vitest run --config plugins/olume-meetings/.tests/vitest.config.mts
pnpm exec vitest run --config plugins/olume-meetings/.preview/vitest.config.mts
pnpm exec tsc -p plugins/olume-meetings/.tests/tsconfig.json
```

插件测试 24 项通过。Chromium 预览配置共 25 项通过，其中 24 项与前一组重叠。插件严格类型检查、桌面 typecheck 和改动范围 ESLint 通过。独立安装测试写入临时目录，浏览器用合成录音与宿主替身。待正式安装包通过真实应用同链验收后，再记录平台端结果。当前分发物供本地导入，插件市场、随桌面包分发和已有用户环境安装均未执行。

## 文件转写复核

核验上游正式 v0.1.155，提交 `9e17d5bb9f61e85b27a743747276e4b1ffdcc319`，Apache-2.0。该提交的 `cindySlot.ts` 和 `shared/ghost.ts` 保留媒体寄存、轻量文本调用，尚无候选的 `transcribe_audio` 或 `cancel_audio_transcription`。`voice-input/index.ts` 的 `transcribeVoiceInputAudioFile` 仍服务远程/手机听写。会议转写应继续沿独立候选的受控宿主合同迁移，不能给归档版提前开放转写按钮。 [上游发行](https://github.com/makecindy/cindy/releases/tag/v0.1.155) · [上游统一模型槽](https://github.com/makecindy/cindy/blob/9e17d5bb9f61e85b27a743747276e4b1ffdcc319/apps/desktop/src/main/cindy-brain/cindySlot.ts) · [上游听写](https://github.com/makecindy/cindy/blob/9e17d5bb9f61e85b27a743747276e4b1ffdcc319/apps/desktop/src/main/voice-input/index.ts#L2371)

会议录音、转写、纪要和旧版会议数据库迁移未进入本包。转写候选仍需插件基座复核、真实供应商及应用安装验收。待批准的范围和失败恢复条件见 [统一文件转写候选](meeting-asr-candidate.md)。
