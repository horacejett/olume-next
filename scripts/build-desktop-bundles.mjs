// 仅构建源码；不运行 Forge 的安装包、签名、发布或应用启动钩子。
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { build } from 'vite';

const require = createRequire(import.meta.url);
// 复用锁定版本 Forge 的配置生成器，避免维护另一套入口/worker 清单。
const ViteConfigGenerator = require('@electron-forge/plugin-vite/dist/ViteConfig.js').default;
const root = fileURLToPath(new URL('../apps/desktop/', import.meta.url));
process.chdir(root);
const imported = await import('../apps/desktop/forge.config.ts');
const forge = imported.default.default ?? imported.default;
const plugin = forge.plugins.find(value => value.name === 'vite');
if (!plugin) throw new Error('缺少 Forge Vite 构建配置');
const generator = new ViteConfigGenerator(plugin.config, root, true);
const configs = [...await generator.getBuildConfigs(), ...await generator.getRendererConfig()];
console.log(`开始构建 ${configs.length} 个源码目标（${path.basename(root)}）`);
for (const [index, config] of configs.entries()) {
  console.log(`BUILD_TARGET ${index + 1}/${configs.length}`, config.build?.lib?.entry ?? config.build?.rollupOptions?.input ?? 'renderer');
  await build({ configFile: false, ...config });
}
console.log('OLUME_BUNDLES_BUILD=passed');
