# OLume 预设头像

这 30 款头像直接沿用旧版 OLume 的 Notionists 头像库。SVG 保留原始元数据；PNG 由对应 SVG 使用仓库已有的 Sharp 渲染为 256 × 256，没有新增头像服务或运行时依赖。

- 作者：**Zoish**；风格：**Notionists**。
- 许可：**CC0 1.0 Universal**。
- 官方来源与许可说明：https://www.dicebear.com/styles/notionists/
- 许可全文：https://creativecommons.org/publicdomain/zero/1.0/
- 旧项目来源：`apps/electron/src/renderer/lib/preset-avatars.ts`。
- 提取时旧项目 HEAD：`26227bf615c7ec290e6e65731e0e91adb3d358db`。
- 所读取源文件 SHA-256：`08a807ecbeb7151002ddc3dcd1d6020961c74105cf41a13cb075c93918a2898f`。

顺序由 `apps/desktop/src/shared/presetAvatarIds.ts` 维护，渲染进程选择器和主进程默认头像读取同一份列表。个人资料使用原有裁剪与保存流程。内置伙伴市场使用这些 PNG 转换的 256 × 256 SDR WebP（quality 90、白色背景、无元数据），分配表见仓库 `docs/olume/VISUAL-ASSETS.md`。
