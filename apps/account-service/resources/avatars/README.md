# 固定头像发布资源

30 张 PNG 逐字节复用固定客户端基线 `53ff7082bd52481f3724e633eee6d7cfb0dac713` 的 `apps/desktop/resources/olume-avatars/`，256×256；`manifest.json` 记录原顺序及 SHA-256。这里只是账户服务的静态发布资源，没有用户上传目录、写入接口或运行时 Electron 依赖。部署账户服务时须携带本目录；资源缺失时读取失败，不尝试回退访问桌面或外网。

来源：旧 OLume `26227bf615c7ec290e6e65731e0e91adb3d358db` 的 `apps/electron/src/renderer/lib/preset-avatars.ts`；源文件 SHA-256 `08a807ecbeb7151002ddc3dcd1d6020961c74105cf41a13cb075c93918a2898f`。SVG 及其原始元数据保留于 desktop 资源目录，PNG 是既有 Sharp 渲染产物，本次未重新编码。

- 作者：**Zoish**；风格：**Notionists**。
- 许可：**CC0 1.0 Universal**。
- 来源与许可说明：<https://www.dicebear.com/styles/notionists/>
- 许可全文：<https://creativecommons.org/publicdomain/zero/1.0/>

本次依据仓内既有来源记录复用，无外网核验。发布前须运行 `avatar-presets.test.ts` 核对目录、摘要及固定桌面摘要基线一致；升级资源不能静默替换既有 URL 的头像身份。HTTP 缓存有效期为一天，无永久 immutable 承诺。来源、合同、验证和限制详见 客户端基线的 `docs/olume/iterations/avatar-presets.md`；本服务分支见 `docs/SOURCES.md`。
