import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from '../vendor/console/node_modules/vite/dist/node/index.js';
import { providerIconsPlugin } from '../vendor/console/web/provider-icons-plugin.ts';

// 原始源码与测试保留在 vendor/console。接入差异只在构建时应用，升级时逐处核对。
function replace(code, before, after, count = 1) {
  if (code.split(before).length !== count + 1) throw Error('上游控制台入口已变更 ' + before);
  return code.replaceAll(before, after);
}

function zhCN(value) {
  if (value && typeof value === 'object') return Object.fromEntries(
    Object.entries(value).map(([key, text]) => [key, zhCN(text)]));
  if (typeof value !== 'string') return value;
  const terms = {
    'Connector Marketplace': '连接器市场', 'Marketplace': '连接器市场',
    'OAuth Apps': 'OAuth 应用', 'OAuth App': 'OAuth 应用',
    'API Key': 'API 密钥', 'API key': 'API 密钥', ' Key': ' 密钥',
    'Client ID': '客户端 ID', 'Client Secret': '客户端密钥', 'Callback URL': '回调地址',
    ' Block ': ' 阻止 ', 'Block 规则': '阻止规则', 'Action': '操作', 'Provider': '提供商',
    '必需 Scopes': '所需授权范围', '没有 scopes': '无需额外授权', ' scopes': '授权范围', ' scope': '授权范围',
    'Base URL': '基础地址', 'Schema': '结构定义', 'Runtime Token': '运行时令牌', 'Token': '令牌', 'Scopes': '授权范围', 'Discovery URL': '发现地址', 'Basic': '基础认证',
  };
  return value.split(/(\{\{.*?\}\})/g).map(part => {
    if (part.startsWith('{{')) return part;
    for (const [key, text] of Object.entries(terms)) part = part.replaceAll(key, text);
    return part.replace(/(\p{Script=Han}) +(?=\p{Script=Han})/gu, '$1');
  }).join('');
}

export async function buildConsole(root) {
  const vendor = resolve(root, 'vendor/console');
  const json = path => JSON.parse(readFileSync(resolve(vendor, path), 'utf8'));
  for (const [path, sha] of Object.entries(json('SOURCE.json').files)) {
    const actual = createHash('sha256').update(readFileSync(resolve(vendor, path))).digest('hex');
    if (actual !== sha) throw Error('OpenConnector 控制台来源校验失败 ' + path);
  }
  const icons = providerIconsPlugin({ iconUrls: json('icons.json') });
  const web = resolve(vendor, 'web');
  await build({
    root: web, configFile: resolve(web, 'vite.config.ts'), base: './', publicDir: false,
    envDir: false, logLevel: 'warn',
    plugins: [
      { ...icons, enforce: 'pre' },
      {
        name: 'olume-desktop-console', enforce: 'pre',
        transform(code, id) {
          if (id.endsWith('/src/locales/zh-CN.json')) return JSON.stringify(zhCN(JSON.parse(code)));
          if (id.endsWith('/src/main.tsx')) return replace(code, 'BrowserRouter', 'MemoryRouter', 3);
          if (id.endsWith('/src/ui.tsx')) {
            code = replace(code, 'window.location.origin', 'globalThis.connectorOrigin', 2);
            code = replace(code, '>Open Connector</div>', '>连接器</div>', 2);
            return replace(code, 'showLogout={authSession.adminAuthConfigured && authSession.authenticated}', 'showLogout={false}');
          }
          if (id.endsWith('/src/providers-page.tsx')) {
            code = replace(code, '? "OOMOL Key"', '? t("marketplace.oneKey.keyLabel")');
            return replace(code, 'window.open(', 'globalThis.connectorOpen(');
          }
          if (/\/src\/(?:onekey-provider-option|marketplace-page)\.tsx$/.test(id)) {
            return replace(code, '>OOMOL Key</span>', '>{t("marketplace.oneKey.keyLabel")}</span>');
          }
          if (id.endsWith('/src/custom-mcp.tsx')) {
            code = replace(code, '>Client ID</Label>', '>{t("providers.oauthClientSettings.clientId")}</Label>');
            return replace(code, '>Client Secret</Label>', '>{t("providers.oauthClientSettings.clientSecret")}</Label>');
          }
          if (id.endsWith('/src/actions-page.tsx')) code = replace(code, 'window.location.origin', 'globalThis.connectorOrigin');
          if (/\/src\/(?:api\.ts|actions-page\.tsx|default-marketplace-discovery\.ts)$/.test(id)) {
            return replace(code, 'await fetch(', 'await globalThis.connectorFetch(');
          }
        },
      },
    ],
    build: {
      outDir: resolve(root, 'node/console'), emptyOutDir: true, cssCodeSplit: false,
      license: { fileName: 'THIRD-PARTY-NOTICES.md' }, target: 'es2022', assetsInlineLimit: 0,
      rollupOptions: {
        input: resolve(web, 'src/main.tsx'),
        output: {
          entryFileNames: 'console.js', chunkFileNames: 'chunk-[hash].js',
          assetFileNames: asset => asset.names?.some(name => name.endsWith('.css')) ? 'console.css' : 'asset-[hash][extname]',
        },
      },
    },
  });
}
