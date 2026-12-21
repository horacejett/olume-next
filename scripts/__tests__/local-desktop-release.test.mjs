import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { activateDesktopRelease, deliverStandaloneDmg, stageDesktopRelease } from '../../apps/desktop/scripts/ci/local-desktop-release.mjs';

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

test('单独 DMG 和热更套件不能互换，拒绝未签名包及替换后的成品', async t => {
  const { verifyStandaloneDmg } = await import('../../apps/desktop/scripts/ci/local-desktop-release.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-dmg-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = build(root, '0.0.66');
  const info = JSON.parse(fs.readFileSync(file, 'utf8'));
  await assert.rejects(verifyStandaloneDmg(file), /只接受已公证/);
  info.files.pop();
  const save = () => fs.writeFileSync(file, JSON.stringify(info));
  save();
  await assert.rejects(stageDesktopRelease({ root, buildInfo: file }, approvedTestArtifacts), /只接受已公证/);
  info.signing.mode = 'adhoc';
  save();
  await assert.rejects(verifyStandaloneDmg(file), /只接受已公证/);
  info.signing.mode = 'developer-id+notarized';
  info.files[0].sha256 = '0'.repeat(64);
  save();
  await assert.rejects(verifyStandaloneDmg(file), /SHA-256/);
});

test('单 DMG 交付核对冻结源码和待发副本，失败不留包，成功也不覆盖同名文件', t => {
  const { root, distribution } = sandbox(t);
  const buildInfo = build(root, '0.0.66');
  const info = JSON.parse(fs.readFileSync(buildInfo, 'utf8'));
  info.files.pop();
  fs.writeFileSync(buildInfo, JSON.stringify(info));
  const options = { root: distribution, buildInfo, freeze: info.commitSha, teamId: '1234567890' };
  const check = (node, args) => {
    assert.equal(node, process.execPath);
    assert.ok(fs.existsSync(args[0]));
    const staged = args[args.indexOf('--delivery-dmg') + 1];
    assert.equal(path.dirname(path.dirname(staged)), distribution);
    assert.equal(args[args.indexOf('--freeze') + 1], info.commitSha);
    assert.equal(args[args.indexOf('--team-id') + 1], options.teamId);
    for (const flag of ['--online', '--release', '--require-parity']) assert.ok(args.includes(flag));
  };
  assert.throws(() => deliverStandaloneDmg({ ...options, freeze: '0'.repeat(40) }, check), /冻结提交/);
  assert.throws(() => deliverStandaloneDmg(options, () => { throw new Error('漏合'); }), /漏合/);
  assert.deepEqual(fs.readdirSync(distribution), []);
  assert.throws(() => deliverStandaloneDmg({ ...options, fixScope: '  ' }, check), /修复范围/);
  assert.throws(() => deliverStandaloneDmg({ ...options, parity: true, fixScope: '重连' }, check), /不能同时/);
  const target = deliverStandaloneDmg(options, check);
  assert.equal(fs.readFileSync(target, 'utf8'), '0.0.66 installer');
  fs.writeFileSync(target, '原有文件');
  assert.throws(() => deliverStandaloneDmg(options, check), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(target, 'utf8'), '原有文件');
  assert.deepEqual(fs.readdirSync(distribution), [info.files[0].name]);
});

test('仅显式声明修复范围可跳过全量对齐，仍须核对上游、冻结提交与包内代码', t => {
  const { root, distribution } = sandbox(t);
  const buildInfo = build(root, '0.0.66');
  const info = JSON.parse(fs.readFileSync(buildInfo, 'utf8'));
  info.files.pop();
  info.fixScope = '连接断线恢复';
  fs.writeFileSync(buildInfo, JSON.stringify(info));
  const options = { root: distribution, buildInfo, freeze: info.commitSha, teamId: '1234567890' };
  assert.throws(() => deliverStandaloneDmg(options), /范围不一致/);
  assert.throws(() => deliverStandaloneDmg({ ...options, fixScope: '消息回执' }), /范围不一致/);
  assert.deepEqual(fs.readdirSync(distribution), []);
  const target = deliverStandaloneDmg({
    ...options, fixScope: '连接断线恢复',
  }, (node, args) => {
    for (const flag of ['--online', '--release', '--freeze', '--delivery-dmg', '--team-id']) assert.ok(args.includes(flag));
    assert.ok(!args.includes('--require-parity'));
  });
  assert.ok(fs.existsSync(target));
});
