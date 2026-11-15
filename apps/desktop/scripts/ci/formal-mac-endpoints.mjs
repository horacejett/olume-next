// 正式 macOS 包的本地端点门禁；不启动 Electron、不访问云端。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractFile, listPackage } from '@electron/asar';
import ts from 'typescript';
import { tsImport } from 'tsx/esm/api';
import {
  clientEndpointManifestPath,
  desktopClientBuildEnv,
} from '../../../../scripts/shared/client-endpoint-build-env.mjs';
import { readMacBundleIdentifier } from './lib.mjs';

const [
  { brandAppId },
  { CROSS_REGION_ENDPOINT_KEYS, findUntrustedCachedEndpoint, REGION_ENDPOINT_DOMAIN },
  { parseClientEndpointManifest },
] = await Promise.all([
  tsImport('../../../../packages/maker-shared/src/brandIdentity.ts', import.meta.url),
  tsImport('../../../../packages/maker-shared/src/clientEndpointOrigins.ts', import.meta.url),
  tsImport('../../../../packages/maker-shared/src/clientEndpointSchema.ts', import.meta.url),
]);

const REGIONS = ['cn', 'global'];
const REQUIRED = [
  'authApiBaseUrl',
  'chatApiBaseUrl',
  'deviceLinkApiBaseUrl',
  'ossApiBaseUrl',
  'modelCatalogApiBaseUrl',
  'modelAccessApiBaseUrl',
];
const TEST_HOST_LABEL = /(?:^|[-.])(?:pilot|dev|qa|test|uat|staging|sandbox|preview|local)(?:$|[-.])/;

function readJSON(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function approvedEndpoint(raw, key, region) {
  const url = new URL(raw);
  const requiredProtocol = key.endsWith('WsUrl') ? 'wss:' : 'https:';
  if (url.protocol !== requiredProtocol || url.username || url.password || url.port || url.search || url.hash
    || TEST_HOST_LABEL.test(url.hostname)) return false;
  if (!REQUIRED.includes(key)) return true;
  const hosts = [`c.${REGION_ENDPOINT_DOMAIN[region]}`];
  if (region === 'cn' && CROSS_REGION_ENDPOINT_KEYS.has(key)) {
    hosts.push(`c.${REGION_ENDPOINT_DOMAIN.global}`);
  }
  return hosts.includes(url.hostname);
}

function validateEndpointConfig({ region, manifests, mirrors, primary, peer }) {
  if (!REGIONS.includes(region)) throw new Error('正式 macOS 区域必须是 cn 或 global');
  const errors = [];
  for (const realm of REGIONS) {
    const manifest = manifests[realm];
    const parsed = parseClientEndpointManifest(JSON.stringify(manifest), { expectedRegion: realm });
    if (!parsed.ok) {
      errors.push(`${realm}: ${parsed.reason}`);
      continue;
    }
    const { endpoints } = parsed;
    const originPolicy = {
      regionDomain: REGION_ENDPOINT_DOMAIN[realm],
      crossRegionDomain: REGION_ENDPOINT_DOMAIN.global,
    };
    const untrusted = findUntrustedCachedEndpoint(endpoints, originPolicy);
    if (untrusted) errors.push(`${realm}.${untrusted} 不在该功能的受信任区域`);
    for (const [key, value] of Object.entries(endpoints)) {
      if (value && !approvedEndpoint(value, key, realm)) {
        errors.push(`${realm}.${key} 不是获准的 OLUME 正式端点`);
      }
    }
    if (realm === region) {
      for (const key of REQUIRED) {
        if (!endpoints[key]) errors.push(`${realm}.${key} 缺少必需的端点`);
      }
    }
    const injected = realm === region ? primary : peer;
    if (injected !== endpoints.cdnBaseUrl || (!injected && manifest.endpointDiscovery !== 'bundled')) {
      errors.push(`${realm} 自举地址和端点清单不一致`);
    }
    const realmMirrors = mirrors?.[realm];
    if (!Array.isArray(realmMirrors) || realmMirrors.some((mirror) => {
      try {
        return typeof mirror !== 'string'
          || findUntrustedCachedEndpoint({ cdnBaseUrl: mirror }, originPolicy)
          || !approvedEndpoint(mirror, 'cdnBaseUrl', realm);
      } catch {
        return true;
      }
    })) {
      errors.push(`${realm} 包含非法或非正式的备用发现地址`);
    }
  }
  if (errors.length) throw new Error(`正式 macOS 端点门禁失败：\n- ${errors.join('\n- ')}`);
}

export function verifyFormalMacSourceEndpoints(region, repoRoot) {
  if (!REGIONS.includes(region)) throw new Error('正式 macOS 区域必须是 cn 或 global');
  const manifests = Object.fromEntries(
    REGIONS.map((realm) => [realm, readJSON(clientEndpointManifestPath(realm, repoRoot))]),
  );
  const mirrorPath = path.join(path.dirname(clientEndpointManifestPath(region, repoRoot)), 'endpoint-manifest-mirrors.json');
  const env = desktopClientBuildEnv({ allowEnvOverride: false, authRegion: region, repoRoot });
  validateEndpointConfig({
    region, manifests, mirrors: readJSON(mirrorPath),
    primary: env.VITE_ENDPOINT_MANIFEST_BASE_URL, peer: env.VITE_ENDPOINT_MANIFEST_PEER_BASE_URL,
  });
}

// Vite 默认把运行时 JSON 展开成顶层 const。只解析相应声明，不执行包内 JS，也
// 不把二十多 MB 的入口整体载入语法树。构建改变布局时，门禁须先适配才能放行。
function readCompiledValues(source) {
  const declarations = new Map();
  function declaration(name) {
    if (!declarations.has(name)) {
      const escaped = name.replaceAll('$', '\\$');
      const match = new RegExp(`(?:\\bconst |,)\\s*${escaped}\\s*=`).exec(source);
      const start = match ? source.lastIndexOf('const ', match.index) : -1;
      if (start < 0) throw new Error(`无法定位已打包的端点声明：${name}`);
      const scanner = ts.createScanner(ts.ScriptTarget.ESNext, true, ts.LanguageVariant.Standard, source);
      scanner.setTextPos(start);
      let token;
      do token = scanner.scan();
      while (token !== ts.SyntaxKind.SemicolonToken && token !== ts.SyntaxKind.EndOfFileToken);
      const unit = ts.createSourceFile('endpoint-declarations.js', source.slice(start, scanner.getTextPos()), ts.ScriptTarget.ESNext);
      const first = unit.statements[0];
      if (first && ts.isVariableStatement(first)) {
        for (const item of first.declarationList.declarations) {
          if (ts.isIdentifier(item.name)) declarations.set(item.name.text, item.initializer);
        }
      }
    }
    const node = declarations.get(name);
    if (!node) throw new Error(`无法读取已打包的端点声明：${name}`);
    return node;
  }
  function literal(node, level = 0) {
    if (level > 10) throw new Error('已打包的端点声明引用层级异常');
    if (ts.isIdentifier(node)) return literal(declaration(node.text), level + 1);
    if (ts.isStringLiteral(node)) return node.text;
    if (ts.isNumericLiteral(node)) return Number(node.text);
    if (ts.isArrayLiteralExpression(node)) return node.elements.map((item) => literal(item, level + 1));
    if (ts.isObjectLiteralExpression(node)) {
      return Object.fromEntries(node.properties.map((property) => {
        if (ts.isShorthandPropertyAssignment(property)) {
          return [property.name.text, literal(property.name, level + 1)];
        }
        if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
          return [property.name.text, literal(property.initializer, level + 1)];
        }
        throw new Error('已打包的端点对象包含无法静态读取的属性');
      }));
    }
    throw new Error('已打包的端点声明必须是静态值');
  }
  function bootstrap(name) {
    const node = declaration(name);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)
      || node.expression.text !== 'injectedEndpoint' || node.arguments.length !== 1) {
      throw new Error(`无法验证已打包的自举地址：${name}`);
    }
    return literal(node.arguments[0]).trim().replace(/\/+$/, '');
  }
  return {
    region: literal(declaration('BUILD_VARIANT')),
    manifests: literal(declaration('bundledManifests')),
    mirrors: literal(declaration('mirrors')),
    primary: bootstrap('ENDPOINT_MANIFEST_BASE_URL'),
    peer: bootstrap('ENDPOINT_MANIFEST_PEER_BASE_URL'),
  };
}

export function verifyFormalMacPackagedEndpoints(region, appPath) {
  const archive = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  const entries = listPackage(archive)
    .filter((file) => /^\/\.vite\/build\/bootstrap-electron-[\w-]+\.js$/.test(file));
  if (entries.length !== 1) throw new Error('无法唯一定位已打包的 Electron 入口');
  const config = readCompiledValues(extractFile(archive, entries[0].slice(1)).toString('utf8'));
  if (config.region !== region) throw new Error(`包体区域 ${config.region} 不符合正式 macOS 目标区域 ${region}`);
  validateEndpointConfig(config);
  if (readMacBundleIdentifier(appPath) !== brandAppId(region)) {
    throw new Error(`包体应用 ID 不符合正式 macOS ${region} 身份`);
  }
}

const scriptPath = process.argv[1];
if (scriptPath && fs.existsSync(scriptPath) && fs.realpathSync(scriptPath) === fileURLToPath(import.meta.url)) {
  const [region, appPath, ...extra] = process.argv.slice(2);
  try {
    if (!region || extra.length) throw new Error('用法：node apps/desktop/scripts/ci/formal-mac-endpoints.mjs <cn|global> [App.app]');
    if (appPath) verifyFormalMacPackagedEndpoints(region, path.resolve(appPath));
    else verifyFormalMacSourceEndpoints(region);
    console.log(`正式 macOS ${region} 端点门禁通过（${appPath ? '打包产物' : '源码'}）`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
