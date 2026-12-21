# OLUME 插件清单

编写 `ghost.json` 时，使用 [TypeScript 声明](v3.12.0/ghost.d.ts) 和 [JSON Schema](v3.12.0/ghost.schema.json)。可以将声明复制到项目中，通过 `import type` 导入 `GhostManifest`，在编辑器中关联本地 Schema 文件。Schema 的标识符无需联网解析。

`schemaVersion` 为 3，作者规范版本为 v3.12.0。结构校验通过后，打包和安装时还会检查资源文件、字段引用、文件大小、宿主版本和授权要求。

执行 `pnpm --filter @cindy/plugin-protocol build` 可检查类型和规范是否一致。发布新规范时先更新生成器中的版本，再执行 `pnpm --filter @cindy/plugin-protocol build:author-manifest`。旧规范中的字段名保留兼容。生成器在本地读取 v3.1.0 的参考声明。
