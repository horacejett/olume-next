import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { activateDesktopRelease, stageDesktopRelease } from '../../apps/desktop/scripts/ci/local-desktop-release.mjs';

function sandbox(testContext) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-release-test-'));
  testContext.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const distribution = path.join(root, 'distribution');
  fs.mkdirSync(distribution);
  return { root, distribution };
}

function build(root, version, overrides = {}) {
  const dir = path.join(root, version);
  fs.mkdirSync(dir);
  const files = [['installer', 'arm64.dmg'], ['hotfix', 'arm64-hotfix.zip']].map(([role, suffix]) => {
    const bytes = Buffer.from(`${version} ${role}`);
    const name = `olume-next-${version}-${suffix}`;
    fs.writeFileSync(path.join(dir, name), bytes);
    return { role, name, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  });
  const info = path.join(dir, 'build-info.json');
  fs.writeFileSync(info, JSON.stringify({ schemaVersion: 2, product: 'olume-next-desktop', region: 'cn',
    platform: 'darwin', arch: 'arm64', platformKey: 'darwin-arm64', version, versionless: false,
    signing: { mode: 'developer-id+notarized' }, commitSha: '1'.repeat(40), files, ...overrides }));
  return info;
}

const approvedTestArtifacts = async () => {};

// 使用真实文件树与渠道函数，保护生产 manifest 的版本化资源、CAS 与撤回合同。
// Mac 签名与公证由实际制品验收，单测在签名边界替换外部命令。
test('stages immutable bytes, switches the existing manifest contract and withdraws with an expected version', async (t) => {
  const { root, distribution } = sandbox(t);
  const manifestFile = path.join(distribution, 'manifest-darwin-arm64.json');
  const initial = build(root, '0.0.39');
  await stageDesktopRelease({ root: distribution, buildInfo: initial }, approvedTestArtifacts);
  await stageDesktopRelease({ root: distribution, buildInfo: build(root, '0.0.40') }, approvedTestArtifacts);
  assert.equal(fs.existsSync(manifestFile), false);
  assert.equal(activateDesktopRelease({ root: distribution, version: '0.0.39', expectCurrent: 'none' }), manifestFile);
  const initialManifest = fs.readFileSync(manifestFile, 'utf8');
  assert.equal(JSON.parse(initialManifest).app.hotfix.file, 'desktop/0.0.39-darwin-arm64/olume-next-0.0.39-arm64-hotfix.zip');
  assert.throws(() => activateDesktopRelease({ root: distribution, version: '0.0.40', expectCurrent: 'none' }), /通道已改变/);
  activateDesktopRelease({ root: distribution, version: '0.0.40', expectCurrent: '0.0.39' });
  assert.equal(JSON.parse(fs.readFileSync(manifestFile, 'utf8')).app.version, '0.0.40');
  assert.throws(() => activateDesktopRelease({ root: distribution, version: '0.0.39', expectCurrent: '0.0.40' }), /方向不符/);
  activateDesktopRelease({ root: distribution, version: '0.0.39', expectCurrent: '0.0.40', withdraw: true });
  assert.equal(fs.readFileSync(manifestFile, 'utf8'), initialManifest);
  assert.equal(fs.readFileSync(path.join(distribution, 'desktop', '0.0.40-darwin-arm64', 'olume-next-0.0.40-arm64-hotfix.zip'), 'utf8'), '0.0.40 hotfix');
});

test('rejects foreign packaging metadata and modified files before they can be advertised', async (t) => {
  const { root, distribution } = sandbox(t);
  const foreign = build(root, '0.0.39', { product: 'cindy' });
  await assert.rejects(stageDesktopRelease({ root: distribution, buildInfo: foreign }, approvedTestArtifacts), /只接受已公证/);
  const current = build(root, '0.0.40');
  await stageDesktopRelease({ root: distribution, buildInfo: current }, approvedTestArtifacts);
  const hotfix = path.join(distribution, 'desktop', '0.0.40-darwin-arm64', 'olume-next-0.0.40-arm64-hotfix.zip');
  fs.writeFileSync(hotfix, '0.0.41 hotfix');
  assert.throws(() => activateDesktopRelease({ root: distribution, version: '0.0.40', expectCurrent: 'none' }), /SHA-256/);
  assert.equal(fs.existsSync(path.join(distribution, 'manifest-darwin-arm64.json')), false);
});
