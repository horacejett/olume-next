// brand-identity-sync.test.mjs — 品牌标识符「TS 单点 ↔ .mjs 脚本镜像字面量」一致性断言。
//
// 背景:packages/maker-shared/src/brandIdentity.ts 是标识符层身份的单一事实源,
// 但 smoke / restart 等 .mjs 脚本无法 import TS,只能在各自文件顶部
// 镜像字面量(均带注释指回单点)。本测试用正则读 TS 源码抽出字面量,与各脚本的
// 镜像常量逐一比对——单点翻转后漏改任何一处镜像,这里立刻红灯。
//
// 刻意用「读源码 + 正则」而不 import 被测脚本:避免脚本模块顶层副作用
// (ali-oss / env 加载等),node --test 环境零依赖即可跑。

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { RELEASE_ARTIFACT_BASENAME_BY_REGION } from '../../apps/desktop/scripts/ci/package-lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '../..');

function readSource(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

/** 从源码里抽取形如 `<key>: '<value>'` 或 `const <key> = '<value>'` 的单引号字面量。 */
function extractLiteral(source, regex, label) {
  const match = regex.exec(source);
  assert.ok(match, `pattern not found: ${label} (${regex})`);
  return match[1];
}

const brandIdentitySource = readSource('packages/maker-shared/src/brandIdentity.ts');
const EXECUTABLE_NAME = extractLiteral(
  brandIdentitySource,
  /executableName:\s*'([^']+)'/,
  'brandIdentity.ts executableName',
);
const USER_DATA_DIR_NAME = extractLiteral(
  brandIdentitySource,
  /userDataDirName:\s*'([^']+)'/,
  'brandIdentity.ts userDataDirName',
);

test('macOS 原生输入校验只认可当前产品的两个正式区域身份', () => {
  const identities = extractRegionMap(brandIdentitySource, 'appIdByRegion', '应用身份');
  const caller = readSource(
    'packages/remote-credentials-native/Sources/DesktopNativeCaller/DesktopNativeCaller.swift',
  );
  const allowlist = /let supportedBundleIdentifiers = \[([^\]]+)\]/.exec(caller);
  assert.ok(allowlist, '原生辅助程序必须声明正式应用身份');
  const identifiers = [...allowlist[1].matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(identifiers.sort(), [identities.cn, identities.global].sort());
  assert.ok(caller.includes('supportedBundleIdentifiers.contains(identifier)'));
});
/**
 * 从源码里抽取形如 `<mapName>: Object.freeze({ cn: '...', ... })` 的区域映射。
 * 锚定到 `Object.freeze({` 赋值处:字段名可能还出现在 interface 声明里。
 */
function extractRegionMap(source, mapName, label) {
  const blockRe = new RegExp(`${mapName}\\s*[:=]\\s*Object\\.freeze\\(\\{([\\s\\S]*?)\\}\\)`);
  const block = blockRe.exec(source);
  assert.ok(block, `pattern not found: ${label} (${blockRe})`);
  const map = {};
  for (const [, key, , value] of block[1].matchAll(
    /(cn|global|dev):\s*(['"])([^'"]+)\2/g,
  )) {
    map[key] = value;
  }
  assert.deepEqual(Object.keys(map).sort(), ['cn', 'dev', 'global'], `${label} 缺区域键`);
  return map;
}

test('ci/lib.mjs PACKAGED_APP_NAME_BY_REGION mirrors brandIdentity.executableNameByRegion', () => {
  const expected = extractRegionMap(
    brandIdentitySource,
    'executableNameByRegion',
    'brandIdentity.ts executableNameByRegion',
  );
  const libSource = readSource('apps/desktop/scripts/ci/lib.mjs');
  const actual = extractRegionMap(
    libSource,
    'PACKAGED_APP_NAME_BY_REGION',
    'ci/lib.mjs PACKAGED_APP_NAME_BY_REGION',
  );
  assert.deepEqual(actual, expected);
});

test('smoke-packaged.mjs PACKAGED_APP_NAME mirrors brandIdentity.executableName', () => {
  const smokeSource = readSource('apps/desktop/scripts/smoke-packaged.mjs');
  const value = extractLiteral(
    smokeSource,
    /const PACKAGED_APP_NAME = '([^']+)';/,
    'smoke-packaged.mjs PACKAGED_APP_NAME',
  );
  assert.equal(value, EXECUTABLE_NAME);
});

test('restart-desktop-remote.mjs BRAND_USER_DATA_DIR_NAME mirrors brandIdentity.userDataDirName', () => {
  const restartSource = readSource('scripts/restart-desktop-remote.mjs');
  const value = extractLiteral(
    restartSource,
    /export const BRAND_USER_DATA_DIR_NAME = '([^']+)';/,
    'restart-desktop-remote.mjs BRAND_USER_DATA_DIR_NAME',
  );
  assert.equal(value, USER_DATA_DIR_NAME);
});

test('desktop dev userData region map mirrors brandIdentity.userDataDirNameByRegion', () => {
  const expected = extractRegionMap(
    brandIdentitySource,
    'userDataDirNameByRegion',
    'brandIdentity.ts userDataDirNameByRegion',
  );
  const regionSource = readSource('scripts/shared/desktop-dev-region.mjs');
  const actual = extractRegionMap(
    regionSource,
    'DESKTOP_USER_DATA_DIR_NAME_BY_REGION',
    'desktop-dev-region.mjs DESKTOP_USER_DATA_DIR_NAME_BY_REGION',
  );
  assert.deepEqual(actual, expected);
});

test('desktop package.json productName mirrors brandIdentity.userDataDirName', () => {
  // Electron userData 目录名默认派生自 productName;brandIdentity.userDataDirName
  // 的注释也声明二者同源——两边漂移会让主进程 <userData>-dev 沙箱与 restart 脚本
  // 的 XDT_USER_DATA_DIR 落在不同目录。
  const pkg = JSON.parse(readSource('apps/desktop/package.json'));
  assert.equal(pkg.productName, USER_DATA_DIR_NAME);
});


test('发行文件名前缀与品牌 CDN 命名一致，地区隔离保留', () => {
  const prefix = extractLiteral(brandIdentitySource, /cdnPrefix:\s*'([^']+)'/, 'brandIdentity.cdnPrefix');
  assert.deepEqual(RELEASE_ARTIFACT_BASENAME_BY_REGION, {
    cn: prefix, global: prefix, dev: `${prefix}-dev`,
  });
});

test('新产品系统身份不与旧 OLume / Cindy 的安装与数据目录重合', () => {
  const appIds = extractRegionMap(brandIdentitySource, 'appIdByRegion', 'appIdByRegion');
  const executables = extractRegionMap(brandIdentitySource, 'executableNameByRegion', 'executableNameByRegion');
  const profiles = extractRegionMap(brandIdentitySource, 'userDataDirNameByRegion', 'userDataDirNameByRegion');
  const forbiddenNames = new Set(['olume', '@olume/electron', '.olume', '.olume-dev', 'cindy', 'cindyglobal', 'cindydev', 'xdt-maker']);
  for (const values of [executables, profiles]) {
    assert.equal(new Set(Object.values(values).map(value => value.toLowerCase())).size, 3);
    for (const value of Object.values(values)) assert.equal(forbiddenNames.has(value.toLowerCase()), false, value);
  }
  assert.equal(new Set(Object.values(appIds)).size, 3);
  for (const value of Object.values(appIds)) assert.match(value, /^com\.olume\.next(?:\.(?:cn|dev))?$/);
  assert.match(brandIdentitySource, /primaryScheme:\s*'olume-next'/);
  assert.match(brandIdentitySource, /const NO_LEGACY_NAMES[^=]*= Object\.freeze\(\[\]\)/);
  assert.match(brandIdentitySource, /legacySchemes:\s*NO_LEGACY_NAMES/);
});

test('手机原生凭据不把账户令牌发往上游，未部署区域明确不可用', () => {
  const source = readSource('apps/mobile/modules/cindy-remote-credentials/android/src/main/java/app/cindy/credentials/CredentialDirectory.kt');
  const cn = JSON.parse(readSource('config/endpoint.json'));
  const urls = [...source.matchAll(/"(https:\/\/[^"\s]+)"/g)].map(match => match[1]);
  assert.deepEqual(urls, [cn.deviceLinkApiBaseUrl]);
  assert.match(source, /"global"\s*->\s*throw CredentialFailure\("CREDENTIAL_UNAVAILABLE"\)/);
  assert.ok(source.includes('connection.instanceFollowRedirects = false'));
});
