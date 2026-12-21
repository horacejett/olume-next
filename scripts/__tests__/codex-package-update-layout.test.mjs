import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  CODEX_PACKAGE_PLATFORMS,
  assertPinnedRuntimeAsset,
  assetDigestMatchesUpstream,
  extractArchive,
  fetchReleaseMeta,
  isTargetLockError,
  readCachedAssetDigest,
  validateCodexPackageDirectory,
} from '../../tools/codex-package/update.mjs';
import { ensurePlatform as ensureCodexCliPlatform } from '../../tools/codex/update.mjs';

const VERSION = '1.2.3';
const WINDOWS_PLATFORM = CODEX_PACKAGE_PLATFORMS.find((platform) => platform.key === 'win32-x64');

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'cindy-codex-package-test-'));
}

function writePackageFixture(root, overrides = {}) {
  fs.mkdirSync(path.join(root, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(root, 'codex-path'), { recursive: true });
  fs.mkdirSync(path.join(root, 'codex-resources'), { recursive: true });
  fs.writeFileSync(path.join(root, 'bin', 'codex.exe'), 'codex');
  fs.writeFileSync(path.join(root, 'bin', 'codex-code-mode-host.exe'), 'code-mode');
  fs.writeFileSync(path.join(root, 'codex-path', 'rg.exe'), 'rg');
  fs.writeFileSync(path.join(root, 'codex-resources', 'codex-command-runner.exe'), 'runner');
  fs.writeFileSync(path.join(root, 'codex-resources', 'codex-windows-sandbox-setup.exe'), 'sandbox');
  const manifest = {
    layoutVersion: 1,
    version: VERSION,
    target: WINDOWS_PLATFORM.target,
    variant: 'codex',
    entrypoint: WINDOWS_PLATFORM.entrypoint,
    resourcesDir: 'codex-resources',
    pathDir: 'codex-path',
    ...overrides,
  };
  fs.writeFileSync(path.join(root, 'codex-package.json'), JSON.stringify(manifest, null, 2));
}

test('Codex package updater validates the complete official package layout', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  writePackageFixture(root);

  const validated = validateCodexPackageDirectory(root, {
    version: VERSION,
    target: WINDOWS_PLATFORM.target,
    entrypoint: WINDOWS_PLATFORM.entrypoint,
  });

  assert.equal(validated.manifest.variant, 'codex');
  assert.equal(validated.entrypointPath, path.join(root, 'bin', 'codex.exe'));
  assert.equal(validated.codeModeHostPath, path.join(root, 'bin', 'codex-code-mode-host.exe'));
  assert.equal(validated.ripgrepPath, path.join(root, 'codex-path', 'rg.exe'));
});

test('Codex package updater rejects the app-server-only variant and incomplete packages', (t) => {
  const wrongVariant = tempDir();
  const missingSidecar = tempDir();
  t.after(() => fs.rmSync(wrongVariant, { recursive: true, force: true }));
  t.after(() => fs.rmSync(missingSidecar, { recursive: true, force: true }));

  writePackageFixture(wrongVariant, { variant: 'codex-app-server' });
  assert.throws(
    () => validateCodexPackageDirectory(wrongVariant, {
      version: VERSION,
      target: WINDOWS_PLATFORM.target,
      entrypoint: WINDOWS_PLATFORM.entrypoint,
    }),
    /variant mismatch/,
  );

  writePackageFixture(missingSidecar);
  fs.rmSync(path.join(missingSidecar, 'bin', 'codex-code-mode-host.exe'));
  assert.throws(
    () => validateCodexPackageDirectory(missingSidecar, {
      version: VERSION,
      target: WINDOWS_PLATFORM.target,
      entrypoint: WINDOWS_PLATFORM.entrypoint,
    }),
    /required file missing/,
  );
});

test('Codex package updater extracts flat tar.gz packages through the system tar', async (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const inputDir = path.join(root, 'input');
  const outputDir = path.join(root, 'output');
  fs.mkdirSync(inputDir);
  fs.mkdirSync(outputDir);
  writePackageFixture(inputDir);

  const created = spawnSync('tar', ['-czf', 'fixture.tar.gz', '-C', 'input', '.'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(created.status, 0, created.stderr || created.error?.message);

  await extractArchive(path.join(root, 'fixture.tar.gz'), outputDir);
  const validated = validateCodexPackageDirectory(outputDir, {
    version: VERSION,
    target: WINDOWS_PLATFORM.target,
    entrypoint: WINDOWS_PLATFORM.entrypoint,
  });
  assert.equal(fs.readFileSync(validated.entrypointPath, 'utf8'), 'codex');
});

test('Codex package pin covers every official desktop target and preserves entrypoint metadata', () => {
  const pin = JSON.parse(fs.readFileSync(new URL('../../tools/codex-package/latest.json', import.meta.url), 'utf8'));
  assert.equal(pin.layoutVersion, 1);
  assert.equal(pin.variant, 'codex');
  assert.deepEqual(
    Object.keys(pin.runtimeAssets).sort(),
    CODEX_PACKAGE_PLATFORMS.map((platform) => platform.key).sort(),
  );
  for (const platform of CODEX_PACKAGE_PLATFORMS) {
    const asset = pin.runtimeAssets[platform.key];
    assert.equal(asset.target, platform.target);
    assert.equal(asset.entrypoint, platform.entrypoint);
    assert.equal(asset.url.endsWith('/' + platform.asset), true);
    assert.match(asset.sha256, /^[0-9a-f]{64}$/);
    assert.equal(asset.size > 0, true);
  }
});

test('Codex package updater rejects release metadata that differs from the reviewed pin', () => {
  const platform = WINDOWS_PLATFORM;
  const digest = 'a'.repeat(64);
  const url = 'https://example.test/codex-package.tar.gz';
  const cache = {
    version: VERSION,
    layoutVersion: 1,
    variant: 'codex',
    runtimeAssets: {
      [platform.key]: {
        url,
        sha256: digest,
        target: platform.target,
        entrypoint: platform.entrypoint,
      },
    },
  };
  const metadata = {
    assets: [{ name: platform.asset, browser_download_url: url, digest: 'sha256:' + digest }],
  };

  assert.doesNotThrow(() => assertPinnedRuntimeAsset(cache, metadata, VERSION, platform));
  const changed = structuredClone(metadata);
  changed.assets[0].digest = 'sha256:' + 'b'.repeat(64);
  assert.throws(
    () => assertPinnedRuntimeAsset(cache, changed, VERSION, platform),
    /digest does not match pin/,
  );
});

test('standalone Codex CLI install keeps the committed pin when live release assets differ', async (t) => {
  const pinFile = new URL('../../tools/codex/latest.json', import.meta.url);
  const committed = fs.readFileSync(pinFile, 'utf8');
  const pin = JSON.parse(committed);
  for (const changedPlatform of ['linux-x64', 'linux-arm64']) {
    const downloads = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      if (String(url).startsWith('https://api.github.com/')) {
        return Response.json({
          tag_name: pin.tag_name,
          assets: Object.entries(pin.runtimeAssets).map(([platform, asset]) => ({
            name: asset.url.split('/').at(-1),
            browser_download_url: asset.url,
            digest: `sha256:${platform === changedPlatform ? 'b'.repeat(64) : asset.sha256}`,
            size: asset.size,
          })),
        });
      }
      downloads.push(String(url));
      return new Response(null, { status: 503 });
    });

    await assert.rejects(ensureCodexCliPlatform({ version: pin.version, platformKey: 'linux-x64' }), new RegExp(`digest does not match pin for ${changedPlatform}@`));
    assert.deepEqual(downloads, []);
    assert.equal(fs.readFileSync(pinFile, 'utf8'), committed);
    t.mock.restoreAll();
  }
});

test('Codex package updater normalizes cached release asset digests', (t) => {
  const root = tempDir();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const digest = 'c'.repeat(64);
  fs.writeFileSync(path.join(root, '.asset-digest.bin'), 'sha256:' + digest.toUpperCase() + '\n');

  assert.equal(readCachedAssetDigest(root), digest);
  assert.equal(assetDigestMatchesUpstream(digest, { digest: 'sha256:' + digest }), true);
  assert.equal(assetDigestMatchesUpstream(digest, { digest: 'sha256:' + 'd'.repeat(64) }), false);
});

test('Codex package updater treats locked promotion targets as failures', () => {
  for (const code of ['EBUSY', 'ETXTBSY', 'EPERM']) {
    assert.equal(isTargetLockError(Object.assign(new Error('locked'), { code })), true);
  }
  assert.equal(isTargetLockError(Object.assign(new Error('missing'), { code: 'ENOENT' })), false);
});

test('Codex 固定包的元数据限流时可用 gh 核对同一公开发布，保留原来的资产验证', async () => {
  const tag = 'rust-v' + VERSION;
  const limited = new Error('HTTP 403 rate limit exceeded: https://api.github.com');
  const fetchJson = async () => { throw limited; };
  const meta = { tag_name: tag, assets: [] };
  const result = await fetchReleaseMeta(tag, { fetchJson, run(file, args, options) {
    assert.equal(file, 'gh');
    assert.deepEqual(args, ['api', '--hostname', 'github.com', 'repos/openai/codex/releases/tags/' + tag]);
    assert.equal(options.env.GH_PROMPT_DISABLED, '1');
    return JSON.stringify(meta);
  } });
  assert.deepEqual(result, meta);
  assert.throws(() => assertPinnedRuntimeAsset({ version: VERSION, layoutVersion: 1, variant: 'codex' },
    result, VERSION, WINDOWS_PLATFORM), /digest does not match/);
  for (const run of [
    () => { throw new Error('gh unavailable'); },
    () => 'not json',
    () => JSON.stringify({ ...meta, tag_name: 'rust-v0.0.1' }),
  ]) await assert.rejects(fetchReleaseMeta(tag, { fetchJson, run }), limited);
});

test('普通拒绝、最新版本查询和正常下载都不启动 gh', async () => {
  let attempts = 0;
  const run = () => { attempts++; };
  for (const [tag, msg] of [['rust-v1.2.3', 'HTTP 403 Forbidden'], [null, 'HTTP 429 Too Many Requests']]) {
    const fetchJson = async () => { throw new Error(msg); };
    await assert.rejects(fetchReleaseMeta(tag, { fetchJson, run }), { message: msg });
  }
  assert.equal(await fetchReleaseMeta('rust-v1.2.3', { fetchJson: async () => 'ok', run }), 'ok');
  assert.equal(attempts, 0);
});
