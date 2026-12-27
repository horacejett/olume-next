import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { artifactSource, compareMcpRegistrations, pendingMobile, upstreamDelta, compareFullTree, changedReviewedPackages, checkCoverage, checkDelta, checkSource, verifyMcpSdk, verifyDependencyPatches, verifyFrozenTree } from '../check-upstream-integration.mjs';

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

test('交付按候选提交核验随包技能升级，未改技能时不要求递增批号', t => {
  const { cwd, plan, git } = fixture(t);
  const desktop = join(cwd, 'apps/desktop');
  const system = join(desktop, 'resources/system-skills');
  const code = join(desktop, 'src/main/maker-host');
  mkdirSync(join(system, 'learn'), { recursive: true });
  mkdirSync(code, { recursive: true });
  const save = (version, contents) => {
    writeFileSync(join(system, 'learn/SKILL.md'), contents);
    writeFileSync(join(code, 'built-in-skills.ts'), 'export const BUILT_IN_SKILLS_BUNDLE_VERSION = ' + version + ';');
    git('add', 'apps');
    git('commit', '-qm', contents + version);
    return git('rev-parse', 'HEAD');
  };
  plan.shippedSkillsCommit = save(20, 'v1');
  writeFileSync(join(system, 'README.md'), '开发说明');
  save(20, 'v1');
  assert.deepEqual(checkSource(cwd, plan).errors, []);
  const stale = save(20, 'v2');
  save(21, 'v2');
  assert.deepEqual(checkSource(cwd, plan).errors, []);
  assert.match(checkSource(cwd, plan, stale).errors.join(' '), /内置技能.*批号/);
  save(19, 'v1');
  assert.match(checkSource(cwd, plan).errors.join(' '), /内置技能.*批号/);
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

test('同一提交上的在途专项也要验收，忽略独立文档和其他版本工作树', t => {
  const { cwd, plan, git, approved } = fixture(t);
  plan.tag = 'v0.1.198';
  plan.carryMarkers = ['v192'];
  const other = mkdtempSync(join(tmpdir(), 'olume worktrees-'));
  t.after(() => rmSync(other, { recursive: true, force: true }));
  const before = join(other, '旧版专项');
  const next = join(other, '本轮专项');
  const unrelated = join(other, '其他');
  git('worktree', 'add', '-q', '-b', 'codex/v192-media', before);
  git('worktree', 'add', '-q', '-b', 'codex/v198-media', next);
  git('worktree', 'add', '-q', '-b', 'codex/v19-unrelated', unrelated);
  writeFileSync(join(unrelated, 'entry.js'), 'unrelated();');
  writeFileSync(join(next, 'README.md'), '记录');
  assert.deepEqual(checkSource(cwd, plan).pending, []);
  plan.ports['v192-media'] = { from: approved, to: approved };
  writeFileSync(join(before, 'entry.js'), 'wait();');
  mkdirSync(join(next, 'apps'));
  writeFileSync(join(next, 'apps', 'media.ts'), 'play();');
  assert.deepEqual(checkSource(cwd, plan).pending.sort(), [
    'v192-media 专项构建输入尚未提交', 'v198-media 专项构建输入尚未提交',
  ]);
  writeFileSync(join(before, 'entry.js'), '  register();');
  rmSync(join(next, 'apps', 'media.ts'));
  assert.deepEqual(checkSource(cwd, plan).pending, []);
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

test('冻结正式构建，只允许编排器约定的版本号变化', t => {
  const { cwd, git, approved } = fixture(t);
  const dir = join(cwd, 'apps', 'desktop');
  mkdirSync(dir, { recursive: true });
  const manifest = join(dir, 'package.json');
  const save = (version, name = 'desktop') => writeFileSync(manifest, JSON.stringify({ version, name }));
  save('0.0.65');
  assert.throws(() => verifyFrozenTree(cwd, approved), /未提交/);
  git('add', 'apps');
  git('commit', '-m', 'desktop');
  const frozen = git('rev-parse', 'HEAD');
  assert.throws(() => verifyFrozenTree(cwd, approved), /HEAD/);
  verifyFrozenTree(cwd, frozen);
  save('0.0.66');
  assert.throws(() => verifyFrozenTree(cwd, frozen), /未提交/);
  verifyFrozenTree(cwd, frozen, '0.0.66');
  save('0.0.66', 'different');
  assert.throws(() => verifyFrozenTree(cwd, frozen, '0.0.66'), /未提交/);
  save('0.0.66');
  writeFileSync(join(dir, 'extra.js'), 'uncommitted();');
  assert.throws(() => verifyFrozenTree(cwd, frozen, '0.0.66'), /未提交/);
});

test('单分支检出也会标出远端另有新提交的专项', t => {
  const { cwd, plan } = fixture(t);
  const unknown = 'f'.repeat(40);
  const remote = unknown + '\trefs/heads/codex/v192-new';
  assert.match(checkSource(cwd, plan, 'HEAD', remote).pending[0], /v192-new.*需获取远端提交/);
});

test('已验证的库连同测试和删除项按候选 Git 树复核，缺行或回退会失败', t => {
  const { cwd, base, approved, git } = fixture(t);
  const plan = { tag, groups: [{ scope: ['(root)'], state: 'verified' }] };
  const table = '模块\t路径数\n(root)\t2\n合计\t2';
  const old = git('ls-tree', base, 'entry.js').split('\t')[0];
  const next = git('ls-tree', approved, 'entry.js').split('\t')[0];
  const one = '模块\t分类\t路径\t上游184\t上游192\n(root)\t源码\tentry.js\t' + old + '\t' + next;
  const all = one + '\n(root)\t已删\told.test.js\t' + old + '\t-';
  assert.equal(checkDelta(cwd, approved, plan, table, all).total, 2);
  assert.throws(() => checkDelta(cwd, base, plan, table, all), /上游不一致/);
  assert.throws(() => checkDelta(cwd, approved, plan, table, one), /遗漏/);
  assert.throws(() => checkDelta(cwd, approved, plan, table, all.replace('old.test.js', 'entry.js')), /无效/);
  plan.groups[0].state = 'open';
  assert.deepEqual(checkDelta(cwd, base, plan, table, all).unchanged, ['entry.js']);
  // 未整体完成的 tools 模块也能锁定已复用的随包清单，不能只比较版本字符串。
  const pinned = { ...plan, exactDeltaPaths: ['entry.js'] };
  assert.doesNotThrow(() => checkDelta(cwd, approved, pinned, table, all));
  assert.throws(() => checkDelta(cwd, base, pinned, table, all), /上游不一致 entry.js/);
  assert.throws(() => checkDelta(cwd, approved, { ...plan, exactDeltaPaths: ['renamed.js'] }, table, all), /缺少.*renamed.js/);
  assert.throws(() => checkDelta(cwd, approved, { ...plan, exactDeltaPaths: ['old.test.js'] }, table, all), /上游已删除/);
});

test('新增未引入、历史路径未引入、上游已删除和同路径改写分别列出，复查指定提交而非当前工作树', t => {
  const { cwd, base, approved, git } = fixture(t);
  const plan = { tag, groups: [{ scope: ['(root)'], state: 'open' }] };
  const old = git('ls-tree', base, 'entry.js').split('\t')[0];
  const next = git('ls-tree', approved, 'entry.js').split('\t')[0];
  function compare(path, before, after) {
    const delta = '模块\t分类\t路径\t上游184\t上游192\n(root)\t源码\t' + [path, before, after].join('\t');
    return checkDelta(cwd, base, plan, '模块\t路径数\n(root)\t1\n合计\t1', delta);
  }
  writeFileSync(join(cwd, 'new.js'), 'not committed');
  assert.deepEqual(compare('new.js', '-', next).missingNew, ['new.js']);
  assert.deepEqual(compare('new.js', old, next).missingChanged, ['new.js']);
  assert.deepEqual(compare('entry.js', old, '-').retained, ['entry.js']);
  assert.deepEqual(compare('entry.js', '-', next).differences, [['(root)', '内容有差异', 'entry.js']]);
  assert.deepEqual(compare('entry.js', '-', old).differences, []);
  assert.deepEqual(compare('removed.js', old, '-').differences, []);
});

test('补丁必须落实到依赖配置、锁和已安装代码，检查不会改写依赖', t => {
  const { cwd, git } = fixture(t);
  const key = '@sample/lib@1.2.3';
  const path = 'dependency-patches/lib.patch';
  const text = 'diff --git a/lib.js b/lib.js\n--- a/lib.js\n+++ b/lib.js\n@@ -1,3 +1,3 @@\n a\n-old\n+new\n b\n';
  const hash = createHash('sha256').update(text).digest('hex');
  const patches = { [key]: hash };
  mkdirSync(join(cwd, 'dependency-patches'));
  writeFileSync(join(cwd, path), text);
  const file = join(cwd, 'node_modules/@sample/lib/lib.js');
  mkdirSync(join(cwd, 'node_modules/@sample/lib'), { recursive: true });
  writeFileSync(file, 'a\nnew\nb\n');
  writeFileSync(join(cwd, 'package.json'), JSON.stringify({ pnpm: { patchedDependencies: { [key]: path } } }));
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), '    hash: ' + hash + '\n    path: ' + path + '\nlib(patch_hash=' + hash + ')\n');
  git('add', 'dependency-patches', 'package.json', 'pnpm-lock.yaml');
  git('commit', '-m', 'patched');
  assert.equal(verifyDependencyPatches(cwd, 'HEAD', patches, true), 1);
  assert.equal(readFileSync(file, 'utf8'), 'a\nnew\nb\n');
  writeFileSync(file, 'a\nold\nb\n');
  assert.throws(() => verifyDependencyPatches(cwd, 'HEAD', patches, true), /已安装/);
  writeFileSync(join(cwd, 'pnpm-lock.yaml'), 'unlinked');
  git('commit', '-am', 'lock reverted');
  assert.throws(() => verifyDependencyPatches(cwd, 'HEAD', patches), /锁文件/);
  assert.throws(() => verifyDependencyPatches(cwd, 'HEAD', { [key]: '0'.repeat(64) }), /补丁内容/);
  assert.throws(() => verifyDependencyPatches(cwd, 'HEAD', { 'other': hash }), /缺少依赖/);
});

test('整树对照覆盖近期增量之外的依赖，并以候选提交为准', t => {
  const { cwd, git, commit } = fixture(t);
  writeFileSync(join(cwd, '静态依赖.js'), 'stable');
  writeFileSync(join(cwd, 'old.js'), 'before');
  writeFileSync(join(cwd, 'recent.js'), 'recent');
  git('add', '.');
  const source = commit('upstream');
  git('rm', '静态依赖.js', 'recent.js');
  git('update-index', '--chmod=+x', 'old.js');
  git('commit', '-m', 'candidate');
  const candidate = git('rev-parse', 'HEAD');
  git('checkout', source, '--', '静态依赖.js');
  const report = compareFullTree(cwd, source, candidate, '模块\t分类\t路径\nm\tnew\trecent.js\n');
  assert.deepEqual(report, { total: 4, identical: 1, missing: ['静态依赖.js'], changed: ['old.js'] });
  assert.throws(() => compareFullTree(cwd, upstream, candidate, ''), /failed/i);
});

test('整包复用时，上游增量之外的旧文件被改动也会拦截', t => {
  const { cwd, git, commit } = fixture(t);
  mkdirSync(join(cwd, 'lib'));
  writeFileSync(join(cwd, 'lib', 'old.js'), 'original');
  git('add', 'lib');
  const before = commit('useLib();');
  const plan = { tag, groups: [{ scope: ['lib'], state: 'verified' }], exactTrees: { lib: git('rev-parse', before + ':lib') } };
  const table = '模块\t路径数\n合计\t0';
  const delta = '模块\t分类\t路径\t上游184\t上游192';
  writeFileSync(join(cwd, 'lib', 'old.js'), 'changed');
  git('add', 'lib');
  const after = commit('useLibAgain();');
  assert.doesNotThrow(() => checkDelta(cwd, before, plan, table, delta));
  assert.throws(() => checkDelta(cwd, after, plan, table, delta), /完整复用包发生变化 lib/);
});

test('新正式版仍会追踪旧版本的在途专项，分支推进不能被上次核验覆盖', t => {
  const { cwd, plan, git, base, commit } = fixture(t);
  git('checkout', '-qb', 'codex/v192-in-flight', base);
  const next = commit('continuePort();');
  git('checkout', 'main');
  assert.deepEqual(checkSource(cwd, { ...plan, tag: 'v0.1.198', carryMarkers: ['v192'] }).pending, ['v192-in-flight ' + next]);
});

test('从 Git 对象重算新增、删除和模式变化，新增包不能静默归为已通过', t => {
  const { cwd, base, git } = fixture(t);
  mkdirSync(join(cwd, 'packages', 'new'), { recursive: true });
  writeFileSync(join(cwd, 'packages/new/file.js'), 'added');
  git('add', 'packages');
  git('update-index', '--chmod=+x', 'entry.js');
  git('commit', '-m', 'add package');
  const id = git('rev-parse', 'HEAD');
  const report = upstreamDelta(cwd, base, id, '184', '198');
  assert.match(report.modules, /packages\/new\t1/);
  assert.match(report.delta, /更新\tentry.js\t100644 blob .*\t100755 blob/);
  assert.match(report.delta, /新增\tpackages\/new\/file.js/);
  assert.match(upstreamDelta(cwd, id, base, '198', '184').delta, /删除\tpackages\/new\/file.js/);
  const plan = { tag: 'v0.1.198', upstream: id, groups: [{ scope: ['(root)'], state: 'open', note: '待查' }] };
  assert.throws(() => checkCoverage(plan, report.modules, plan.tag + '\t' + id), /遗漏模块 packages\/new/);
});

test('移动主线和历史专项按已核对提交复验，未合入的推进单列', () => {
  const main = '2'.repeat(40), old = '3'.repeat(40), next = '4'.repeat(40);
  const plan = { tag, upstream, carryMarkers: ['v184'], mobile: { upstream, main, merged: { 'codex/h5-v184': old } } };
  const refs = [
    main + '\trefs/heads/main', main + '\trefs/heads/codex/h5-v192-mobile',
    old + '\trefs/heads/codex/h5-v184', next + '\trefs/heads/codex/unrelated',
  ].join('\n');
  assert.deepEqual(pendingMobile(plan, refs), []);
  assert.deepEqual(pendingMobile(plan, refs.replace(old, next)), ['H5 codex/h5-v184 ' + next]);
  assert.match(pendingMobile(plan, refs.replace(main, next))[0], /H5 主线/);
  assert.match(pendingMobile(plan, '')[0], /不可读/);
  assert.match(pendingMobile({ ...plan, upstream: next }, refs)[0], /上游基线/);
  // \u5347\u7ea7\u5bf9\u7167\u57fa\u7ebf\u65f6\uff0c\u4ecd\u8981\u5217\u51fa\u4e3b\u7ebf\u548c\u5df2\u6838\u5bf9\u5206\u652f\u5404\u81ea\u7684\u65b0\u589e\u63d0\u4ea4\u3002
  const behind = pendingMobile({ ...plan, upstream: next }, refs.replace(old, next).replace(main, next));
  assert.equal(behind.length, 3);
  assert.match(behind[0], /\u4e0a\u6e38\u57fa\u7ebf/);
  assert.equal(behind[1], 'H5 codex/h5-v184 ' + next);
  assert.match(behind[2], /H5 \u4e3b\u7ebf/);
  assert.deepEqual(pendingMobile(plan, refs + '\n' + next + '\trefs/heads/codex/v192-media'), ['H5 codex/v192-media ' + next]);
});

test('MCP SDK 按使用方核验声明和实际安装，识别工作区中残留的旧版本', t => {
  const { cwd, git } = fixture(t);
  const name = '@modelcontextprotocol/sdk';
  function write(dir, pkg) {
    mkdirSync(join(cwd, dir), { recursive: true });
    writeFileSync(join(cwd, dir, 'package.json'), JSON.stringify(pkg));
  }
  for (const dir of ['apps/desktop', 'packages/mcps']) write(dir, { dependencies: { [name]: '^1.32.2' } });
  git('add', 'apps', 'packages');
  git('commit', '-m', 'sdk');
  const rev = git('rev-parse', 'HEAD');
  assert.equal(verifyMcpSdk(cwd, rev, '1.32.2'), 2);
  assert.throws(() => verifyMcpSdk(cwd, rev, '1.29.0'), /声明/);
  write('node_modules/' + name, { name, version: '1.32.2' });
  assert.equal(verifyMcpSdk(cwd, rev, '1.32.2', true), 2);
  write('packages/mcps/node_modules/' + name, { name, version: '1.29.0' });
  assert.throws(() => verifyMcpSdk(cwd, rev, '1.32.2', true), /安装版本不一致 packages\/mcps/);
});

test('插件 MCP 逐个核对注册名，同数量的替换、注释与分类表不会掩盖缺项', () => {
  const common = `if (deps.enabled) registerGhostTool('kept', {}, handle);`;
  const upstream = common + `registerGhostTool( "missing", {}, handle );`;
  const target = common + `
    const categories = { missing: 'market' };
    // registerGhostTool("missing", {}, handle)
    registerGhostTool(\`local_only\`, {}, handle);
  `;
  assert.deepEqual(compareMcpRegistrations(upstream, target), {
    total: 2, missing: ['missing'], extra: ['local_only'],
  });
  assert.deepEqual(compareMcpRegistrations(upstream, upstream).missing, []);
  assert.throws(() => compareMcpRegistrations(upstream, common + 'registerGhostTool(name, {}, handle)'), /静态/);
  assert.throws(() => compareMcpRegistrations(upstream, '// 入口已迁走'), /未发现/);
  assert.throws(() => compareMcpRegistrations(common + common, target), /重复/);
});

test('复核按上游和本地的完整目录分别固定，文件模式、增加、删除及两侧反向替换都需复查', t => {
  const { cwd, git, commit, base } = fixture(t);
  const pkg = join(cwd, 'packages', 'lib');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, 'cli'), 'upstream');
  git('add', 'packages');
  const source = commit('original');
  writeFileSync(join(pkg, 'cli'), 'local');
  git('add', 'packages');
  const local = commit('renamed product');
  const dir = sha => git('rev-parse', sha + ':packages/lib');
  const pair = { upstream: dir(source), local: dir(local), reason: '产品名称' };
  const check = (a, b) => changedReviewedPackages(cwd, a, b, { lib: pair });
  assert.deepEqual(check(source, local), []);
  assert.deepEqual(check(source, commit('unrelated')), []);
  assert.deepEqual(check(local, source), ['上游 packages/lib', '本地 packages/lib']);
  assert.deepEqual(check(base, local), ['上游 packages/lib']);
  assert.deepEqual(check(source, base), ['本地 packages/lib']);
  writeFileSync(join(pkg, 'other'), 'x');
  git('add', 'packages');
  assert.deepEqual(check(source, commit('extra')), ['本地 packages/lib']);
  git('checkout', '-q', source);
  git('update-index', '--chmod=+x', 'packages/lib/cli');
  assert.deepEqual(check(commit('mode'), local), ['上游 packages/lib']);
  assert.throws(() => changedReviewedPackages(cwd, source, local,
    { lib: { ...pair, reason: ' ' } }), /缺少复核依据/);
});
