import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createPackage } from '@electron/asar';
import {
  verifyFormalMacSourceEndpoints,
  verifyFormalMacPackagedEndpoints,
} from '../ci/formal-mac-endpoints.mjs';

const origin = 'https://c.olume.cn';
const cn = {
  region: 'cn', schemaVersion: 1, endpointDiscovery: 'bundled', cdnBaseUrl: '',
  authApiBaseUrl: origin, chatApiBaseUrl: origin, deviceLinkApiBaseUrl: origin,
  ossApiBaseUrl: origin, modelCatalogApiBaseUrl: origin, modelAccessApiBaseUrl: origin,
};
const global = { region: 'global', schemaVersion: 1, endpointDiscovery: 'bundled', cdnBaseUrl: '' };
const mirrors = { cn: [], global: [] };

async function sandbox(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'olume-formal-mac-endpoints-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function writeSourceConfig(root, cnManifest, globalManifest = global, manifestMirrors = mirrors) {
  const config = path.join(root, 'config');
  await fs.mkdir(config, { recursive: true });
  for (const [name, value] of [
    ['endpoint.json', cnManifest],
    ['endpoint.global.json', globalManifest],
    ['endpoint-manifest-mirrors.json', manifestMirrors],
  ]) {
    await fs.writeFile(path.join(config, name), JSON.stringify(value));
  }
}

test('正式 CN 接受已配齐的自产服务，允许选填功能和 Global 业务端点暂空', async (t) => {
  const root = await sandbox(t);
  await writeSourceConfig(root, cn);
  assert.doesNotThrow(() => verifyFormalMacSourceEndpoints('cn', root));
  assert.throws(() => verifyFormalMacSourceEndpoints('global', root), /global\.authApiBaseUrl/);
  await writeSourceConfig(root, { ...cn, endpointDiscovery: 'cdn', cdnBaseUrl: 'https://cdn.olume.cn/releases' },
    global, { ...mirrors, cn: ['https://backup.olume.cn/endpoint.json'] });
  assert.doesNotThrow(() => verifyFormalMacSourceEndpoints('cn', root));
});

test('产品门禁拒绝缺少模型、Cindy、试用、明文或带敏感 URL 参数的配置', async (t) => {
  const root = await sandbox(t);
  for (const [overrides, expected] of [
    [{ modelAccessApiBaseUrl: '' }, /modelAccessApiBaseUrl 缺少/],
    [{ chatApiBaseUrl: 'https://chat.cindy.app' }, /chatApiBaseUrl 不是获准/],
    [{ authApiBaseUrl: 'https://pilot-auth.olume.cn' }, /authApiBaseUrl 不是获准/],
    [{ deviceLinkApiBaseUrl: 'http://c.olume.cn' }, /invalid-protocol:deviceLinkApiBaseUrl/],
    [{ deviceLinkApiBaseUrl: 'wss://c.olume.cn' }, /invalid-protocol:deviceLinkApiBaseUrl/],
    [{ ossApiBaseUrl: `${origin}?secret=invalid` }, /ossApiBaseUrl 不是获准/],
  ]) {
    await writeSourceConfig(root, { ...cn, ...overrides });
    assert.throws(() => verifyFormalMacSourceEndpoints('cn', root), expected);
  }
  await writeSourceConfig(root, cn, global, { ...mirrors, cn: ['https://pilot-auth.olume.cn/endpoint.json'] });
  assert.throws(() => verifyFormalMacSourceEndpoints('cn', root), /cn 包含非法或非正式的备用发现地址/);
});

async function writePackagedApp(root, { buildCdn = '', buildRegion = 'cn', bundleId = 'com.olume.next.cn' } = {}) {
  const input = path.join(root, 'bundle-input');
  const bootstrap = path.join(input, '.vite', 'build');
  const app = path.join(root, 'OLUME.app');
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources');
  await fs.mkdir(bootstrap, { recursive: true });
  await fs.mkdir(resources, { recursive: true });
  await fs.writeFile(path.join(contents, 'Info.plist'),
    '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>'
    + `<key>CFBundleIdentifier</key><string>${bundleId}</string></dict></plist>`);
  // Vite 的合并声明与引用布局。故意让脚本执行即失败，确保门禁只读静态值。
  const code = `throw new Error("This bundle must not run");
const cnManifest=${JSON.stringify(cn)},globalManifest=${JSON.stringify(global)},mirrors=${JSON.stringify(mirrors)};
const bundledManifests={cn:cnManifest,global:globalManifest};
const ENDPOINT_MANIFEST_BASE_URL=injectedEndpoint(${JSON.stringify(buildCdn)}),ENDPOINT_MANIFEST_PEER_BASE_URL=injectedEndpoint(""),BUILD_VARIANT=${JSON.stringify(buildRegion)};`;
  await fs.writeFile(path.join(bootstrap, 'bootstrap-electron-fixture.js'), code);
  await createPackage(input, path.join(resources, 'app.asar'));
  return app;
}

test('签名前核验实际 ASAR、编译注入的自举地址和原生应用 ID', { skip: process.platform !== 'darwin' }, async (t) => {
  const root = await sandbox(t);
  const fixture = (name, options) => writePackagedApp(path.join(root, name), options);
  const complete = await fixture('complete');
  assert.doesNotThrow(() => verifyFormalMacPackagedEndpoints('cn', complete));
  const misconfigured = await fixture('wrong-cdn', { buildCdn: 'https://c.cindy.app' });
  assert.throws(() => verifyFormalMacPackagedEndpoints('cn', misconfigured), /cn 自举地址和端点清单不一致/);
  const wrongRegion = await fixture('wrong-region', { buildRegion: 'global' });
  assert.throws(() => verifyFormalMacPackagedEndpoints('cn', wrongRegion), /包体区域 global/);
  const pilotIdentity = await fixture('pilot-identity', { bundleId: 'com.olume.next.pilot.cn' });
  assert.throws(() => verifyFormalMacPackagedEndpoints('cn', pilotIdentity), /包体应用 ID 不符合/);
});


test('经符号链接直接运行时仍执行端点门禁', { skip: process.platform === 'win32' }, async (t) => {
  const root = await sandbox(t);
  const link = path.join(root, 'verify.mjs');
  await fs.symlink(fileURLToPath(new URL('../ci/formal-mac-endpoints.mjs', import.meta.url)), link);
  const result = spawnSync(process.execPath, [link, 'invalid'], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /区域必须是 cn 或 global/);
});
