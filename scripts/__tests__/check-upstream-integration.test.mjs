import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { artifactSource, checkCoverage, checkSource } from '../check-upstream-integration.mjs';

const upstream = '1'.repeat(40);
const tag = 'v0.1.192';
function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'olume-parity-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  const commit = text => {
    writeFileSync(join(cwd, 'entry.js'), text);
    git('add', 'entry.js');
    git('commit', '-m', text);
    return git('rev-parse', 'HEAD');
  };
  const base = commit('initialize();');
  const approved = commit('  register();');
  const plan = { tag, upstream, ports: {}, separate: {},
    required: [{ name: '专项', id: approved, entries: [['entry.js', 'register();']] }] };
  return { cwd, git, base, approved, plan, commit };
}

test('已经验收的提交在专项分支并不等于旧版构建包含它', t => {
  const { cwd, base, plan } = fixture(t);
  assert.deepEqual(checkSource(cwd, plan).errors, []);
  assert.match(checkSource(cwd, plan, base).errors[0], /专项 未合入/);
});

test('合入后入口被注释掉，不能按祖先关系报成功', t => {
  const { cwd, plan, commit } = fixture(t);
  const reverted = commit('// register();');
  assert.match(checkSource(cwd, plan, reverted).errors[0], /入口缺失/);
});

test('本地及远端专项只认可已核对的确切移植，新提交重新出现', t => {
  const { cwd, plan, base, git, approved, commit } = fixture(t);
  git('checkout', '-qb', 'codex/v192-demo', base);
  const from = commit('upstream();');
  const next = commit('upstreamMore();');
  git('checkout', '-q', 'main');
  git('update-ref', 'refs/remotes/origin/codex/v192-demo', from);
  plan.ports['v192-demo'] = { from, to: approved };
  assert.deepEqual(checkSource(cwd, plan).pending, ['v192-demo ' + next]);
  git('update-ref', 'refs/remotes/origin/codex/v192-demo', next);
  plan.separate['v192-demo'] = { id: next, reason: '' };
  assert.equal(checkSource(cwd, plan).pending.length, 1);
  plan.separate['v192-demo'].reason = '独立发布';
  assert.equal(checkSource(cwd, plan).pending.length, 0);
  assert.ok(checkSource(cwd, plan, base).errors.some(line => line.includes('缺少移植提交')));
});

test('清单拒绝遗漏分组、重复结论或对应其他上游提交的报告', () => {
  const plan = { tag, upstream, groups: [{ scope: ['apps/desktop'], state: 'open', note: '待验收' }] };
  const table = '模块\t路径数\napps/desktop\t5\n合计\t5\n';
  const refs = tag + '\t' + upstream;
  assert.equal(checkCoverage(plan, table, refs).length, 1);
  assert.throws(() => checkCoverage(plan, table.replace('合计', 'apps/mobile\t2\n合计'), refs), /遗漏模块 apps\/mobile/);
  assert.throws(() => checkCoverage(plan, table, refs + 'a'), /正式版/);
  plan.groups.push(plan.groups[0]);
  assert.throws(() => checkCoverage(plan, table, refs), /重复/);
});

test('按真实文件摘要和构建提交回查，不以当前 HEAD 代替产物', async t => {
  const { cwd, base, plan } = fixture(t);
  const file = join(cwd, 'build-info.json');
  const name = 'test.dmg';
  const sha256 = createHash('sha256').update('123').digest('hex');
  const info = { schemaVersion: 2, product: 'olume-next-desktop', versionless: false, version: '0.0.65',
    commitSha: base, files: [{ name, role: 'installer', size: 3, sha256 }] };
  writeFileSync(file, JSON.stringify(info));
  writeFileSync(join(cwd, name), '123');
  assert.match(checkSource(cwd, plan, await artifactSource(file)).errors[0], /未合入/);
  writeFileSync(join(cwd, name), '124');
  await assert.rejects(artifactSource(file), /SHA-256/);
  writeFileSync(join(cwd, name), '1');
  await assert.rejects(artifactSource(file), /大小/);
  info.files[0].name = '../test.dmg';
  writeFileSync(file, JSON.stringify(info));
  await assert.rejects(artifactSource(file), /产物名称/);
});
