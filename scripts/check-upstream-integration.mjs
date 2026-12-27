// 对照当前交付清单检查指定 Git 树，不能从待查旧包中读取它自己的旧清单。
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { gunzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { createReadStream, existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { isExplicitVersion } from '../apps/desktop/scripts/ci/package-lib.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = /^[a-f0-9]{40}$/;
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const ensure = (ok, reason) => { if (!ok) throw new Error(reason); };
const git = (cwd, ...args) => execFileSync('git', ['--no-replace-objects', ...args],
  { cwd, timeout: 30000, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).trim();

function buildChanges(cwd) {
  return git(cwd, '--no-optional-locks', 'status', '--porcelain=v1', '-z', '--untracked-files=normal', '--',
    'apps', 'packages', 'scripts', 'config', 'dependency-patches', 'tools', 'docs/upstream-parity/integration.json',
    ':(top,glob)*.*', ':(exclude,top,glob)*.md')
    .split('\0').filter(Boolean);
}

// 打包时允许编排脚本临时写入版本号。其余构建输入必须和冻结提交一致。
export function verifyFrozenTree(cwd, expected, builtVersion) {
  ensure(sha.test(expected) && git(cwd, 'rev-parse', 'HEAD') === expected, '构建期间 HEAD 已变化');
  const manifest = 'apps/desktop/package.json';
  const paths = buildChanges(cwd);
  if (!paths.length) return;
  if (builtVersion && paths.length === 1 && paths[0].trim() === 'M ' + manifest) {
    const original = JSON.parse(git(cwd, 'show', expected + ':' + manifest));
    if (isDeepStrictEqual({ ...original, version: builtVersion }, read(join(cwd, manifest)))) return;
  }
  throw new Error('构建输入存在未提交修改 ' + paths.slice(0, 5).join('，'));
}

// 专项可能跨多个正式版本。更新上游标签时继续追踪尚在工作的旧分支。
function specialistMarkers(plan) {
  const markers = new Set(['v' + plan.tag.split('.').at(-1), ...(plan.carryMarkers ?? [])]);
  for (const name of markers) ensure(/^v[0-9]+$/.test(name), '专项版本标记无效');
  return markers;
}

// H5 独立发版。只在跨项目追平时要求复核远端，桌面单项修复不依赖移动仓权限。
export function pendingMobile(plan, remote) {
  const { mobile } = plan;
  if (!sha.test(mobile?.main ?? '')) return ['H5 上游基线或主线待核对'];
  const markers = specialistMarkers(plan);
  const pending = [];
  if (mobile.upstream !== plan.upstream) pending.push('H5 上游基线或主线待核对');
  let main;
  for (const row of remote.trim().split('\n')) {
    const [tip, ref] = row.split('\t');
    if (ref === 'refs/heads/main') main = tip;
    if (!ref?.startsWith('refs/heads/codex/')) continue;
    const branch = ref.slice('refs/heads/'.length);
    if (!branch.split(/[-/]/).some(name => markers.has(name))) continue;
    if (tip !== mobile.main && tip !== mobile.merged?.[branch]) pending.push('H5 ' + branch + ' ' + tip);
  }
  if (main !== mobile.main) pending.push('H5 主线 ' + (main || '不可读') + '，清单 ' + mobile.main);
  return pending;
}

// 老安装遇到同批号、不同内容时会保留旧技能。比较上次公证包和实际候选，忽略技能目录外的开发说明。
function checkShippedSkills(cwd, shipped, commit) {
  ensure(sha.test(shipped), '上次交付必须登记完整源码提交');
  const version = id => {
    const code = git(cwd, 'show', id + ':apps/desktop/src/main/maker-host/built-in-skills.ts');
    const n = Number(/^export const BUILT_IN_SKILLS_BUNDLE_VERSION = (\d+);$/m.exec(code)?.[1]);
    ensure(Number.isSafeInteger(n) && n > 0, '无法核实内置技能批号 ' + id);
    return n;
  };
  const previous = version(shipped);
  const candidate = version(commit);
  if (candidate < previous) return '内置技能批号低于上次交付的 ' + previous;
  if (candidate === previous && git(cwd, 'diff', '--no-renames', '--name-only', shipped, commit,
    '--', ':(glob)apps/desktop/resources/system-skills/*/**')) {
    return '内置技能内容已更新，批号仍为 ' + previous + '，旧安装将保留旧内容';
  }
}

export function checkSource(cwd, plan, ref = 'HEAD', remote = '') {
  const commit = git(cwd, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
  const errors = [];
  const pending = new Set();
  if (plan.shippedSkillsCommit) {
    const problem = checkShippedSkills(cwd, plan.shippedSkillsCommit, commit);
    if (problem) errors.push(problem);
  }
  const verified = new Set();
  const included = id => {
    if (verified.has(id)) return true;
    ensure(sha.test(id), '必须用完整提交号记录整合结果');
    try { git(cwd, 'merge-base', '--is-ancestor', id, commit); verified.add(id); return true; }
    catch (e) {
      if (e.status === 1) return false;
      throw new Error('无法核对提交 ' + id + '，请获取完整历史');
    }
  };
  ensure(plan.required.length && sha.test(plan.upstream) && /^v\d+\.\d+\.\d+$/.test(plan.tag), '缺少正式上游或交付基线');
  for (const { name, id, entries } of plan.required) {
    ensure(name && entries.length, '缺少批次名称或入口');
    if (!included(id)) {
      errors.push(name + ' 未合入 ' + id);
      continue;
    }
    for (const [file, text] of entries) {
      const source = git(cwd, 'show', commit + ':' + file);
      const wired = content => text && content.split('\n').some(line => line.trimStart().startsWith(text));
      if (!wired(source)) errors.push(name + ' 入口缺失 ' + file + ' → ' + text);
      if (ref === 'HEAD' && !wired(readFileSync(join(cwd, file), 'utf8')))
        errors.push('工作树入口缺失 ' + file);
    }
  }
  // 只认登记时的精确源提交。相同分支再前进一个提交，就必须重新核对。
  for (const [branch, { from, to }] of Object.entries(plan.ports)) {
    ensure(sha.test(from), '无效的移植来源 ' + branch);
    if (!included(to)) errors.push(branch + ' 缺少移植提交 ' + to);
  }
  const markers = specialistMarkers(plan);
  const isSpecialist = branch => branch.split(/[-/]/).some(name => markers.has(name));
  // 专项可能仍在改代码，分支指针却还停在已合入的旧提交。只检查构建输入，当前树另由冻结检查负责。
  const current = git(cwd, 'rev-parse', '--show-toplevel');
  for (const block of git(cwd, 'worktree', 'list', '--porcelain', '-z').split('\0\0')) {
    const [location, ...fields] = block.split('\0');
    const branch = fields.find(field => field.startsWith('branch refs/heads/codex/'))?.slice('branch refs/heads/codex/'.length);
    if (!branch || !isSpecialist(branch) || fields.some(field => field.startsWith('prunable '))) continue;
    const path = location.slice('worktree '.length);
    if (path === current) continue;
    try {
      const changes = buildChanges(path);
      if (changes.length) pending.add(branch + ' 专项构建输入尚未提交');
    } catch {
      pending.add(branch + ' 专项工作树状态无法核对');
    }
  }
  const refs = git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/codex/', 'refs/remotes/origin/codex/');
  // 单分支克隆可能没有专项引用。联网核对时把 origin 实时返回的分支也纳入。
  for (const row of new Set([...refs.split('\n'), ...remote.split('\n')])) {
    const [full, tip] = row.includes('\t') ? row.split('\t').reverse() : row.split(' ');
    const branch = full.replace(/^refs\/(heads|remotes\/origin)\/codex\//, '');
    if (!isSpecialist(branch)) continue;
    if (plan.ports[branch]?.from === tip) continue;
    const other = plan.separate[branch];
    if (other?.id === tip && other.reason?.trim()) continue;
    if (row.includes('\t')) {
      try { git(cwd, 'cat-file', '-e', tip + '^{commit}'); }
      catch { pending.add(branch + ' ' + tip + ' (需获取远端提交)'); continue; }
    }
    if (!included(tip)) pending.add(branch + ' ' + tip);
  }
  return { commit, errors, pending: [...pending] };
}

// 读取已封包元数据，流式核对成品，不把几百 MB 的安装包一次载入内存。
export async function artifactSource(file) {
  const info = read(file);
  ensure(info.schemaVersion === 2 && info.product === 'olume-next-desktop' && info.versionless === false
    && isExplicitVersion(info.version) && sha.test(info.commitSha)
    && info.files.filter(f => f.role === 'installer').length === 1, '无效的桌面构建记录');
  for (const asset of info.files) {
    ensure(typeof asset.name === 'string' && !/[\\/:]/.test(asset.name), '无效的产物名称');
    const path = join(dirname(file), asset.name);
    const stat = lstatSync(path);
    ensure(stat.isFile() && stat.size > 0 && stat.size === asset.size, '文件大小不符 ' + asset.name);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(path)) hash.update(chunk);
    ensure(hash.digest('hex') === asset.sha256, 'SHA-256 不符 ' + asset.name);
  }
  return info.commitSha;
}

export function checkCoverage(plan, table, refs) {
  const [tag, id] = refs.trim().split('\n').at(-1).split('\t');
  ensure(tag === plan.tag && id === plan.upstream, '正式版与差异清单不一致');
  const modules = table.trim().split('\n').slice(1).map(line => line.split('\t')[0]);
  ensure(modules.pop() === '合计' && modules.length, '模块清单缺失');
  const remaining = [];
  const seen = new Set();
  for (const { scope, state, note } of plan.groups) {
    ensure(['open', 'verified', 'intentional'].includes(state) && note?.trim() && scope.length, '模块缺少结论或证据');
    for (const name of scope) {
      ensure(modules.includes(name) && !seen.has(name), '未识别或重复的模块 ' + name);
      seen.add(name);
    }
    if (state === 'open') remaining.push(scope.join('、') + ' — ' + note);
  }
  ensure(modules.length === seen.size, '遗漏模块 ' + modules.filter(name => !seen.has(name)).join('、'));
  return remaining;
}

// 集成清单只覆盖已经移入的入口。按上游源码反查工具，才能发现从未登记过的新工具。
// 此处检查源码注册，具体宿主是否可用仍由 SDK 直调与按需发现的行为测试验证。
export function compareMcpRegistrations(upstream, candidate) {
  const ts = createRequire(join(root, 'packages/cindy-tools/package.json'))('typescript');
  function names(source) {
    const file = ts.createSourceFile('mcpServer.ts', source, ts.ScriptTarget.Latest);
    ensure(!file.parseDiagnostics.length, '插件 MCP 注册源码无法解析');
    const tools = new Set();
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'registerGhostTool') {
        const [name] = node.arguments;
        ensure(name && ts.isStringLiteralLike(name) && name.text, '插件 MCP 存在无法静态核对的注册名');
        ensure(!tools.has(name.text), '插件 MCP 注册名重复 ' + name.text);
        tools.add(name.text);
      }
      ts.forEachChild(node, visit);
    }
    visit(file);
    ensure(tools.size, '未发现插件 MCP 工具注册，请复核注册入口');
    return tools;
  }
  const expected = names(upstream);
  const actual = names(candidate);
  return {
    total: expected.size,
    missing: [...expected].filter(name => !actual.has(name)).sort(),
    extra: [...actual].filter(name => !expected.has(name)).sort(),
  };
}

// 工作区可有私有安装，单查仓库根目录会漏掉实际运行的旧 SDK。
export function verifyMcpSdk(cwd, commit, expected, installed = false) {
  const name = '@modelcontextprotocol/sdk';
  ensure(/^\d+\.\d+\.\d+$/.test(expected), '缺少 MCP SDK 版本');
  const matches = git(cwd, 'grep', '-l', '-F', '"' + name + '"', commit, '--',
    'apps/*/package.json', 'packages/*/package.json');
  let count = 0;
  for (const ref of matches.split('\n')) {
    const spec = JSON.parse(git(cwd, 'show', ref)).dependencies?.[name];
    if (!spec) continue;
    const file = ref.slice(commit.length + 1);
    ensure(spec === '^' + expected, 'MCP SDK 声明与基线不一致 ' + file);
    if (installed) {
      const search = createRequire(resolve(cwd, file)).resolve.paths(name);
      const path = search?.map(dir => join(dir, name, 'package.json')).find(candidate => existsSync(candidate));
      const pkg = path && read(path);
      ensure(pkg?.name === name && pkg.version === expected, 'MCP SDK 实际安装版本不一致 ' + file);
    }
    count++;
  }
  ensure(count > 0, '没有找到 MCP SDK 使用方');
  return count;
}

// 全量补丁按锁文件的摘要登记。安装阶段的检查只反向匹配上下文，不改动 node_modules。
export function verifyDependencyPatches(cwd, commit, patches, installed = false) {
  const entries = Object.entries(patches);
  ensure(entries.length, '缺少依赖补丁记录');
  const files = JSON.parse(git(cwd, 'show', commit + ':package.json')).pnpm?.patchedDependencies;
  const lock = git(cwd, 'show', commit + ':pnpm-lock.yaml');
  for (const [key, hash] of entries) {
    const path = files?.[key];
    ensure(/^dependency-patches\/[\w.@-]+\.patch$/.test(path) && /^[a-f0-9]{64}$/.test(hash), '缺少依赖补丁 ' + key);
    const data = execFileSync('git', ['--no-replace-objects', 'show', commit + ':' + path],
      { cwd, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, maxBuffer: 8 * 1024 * 1024 });
    ensure(createHash('sha256').update(data).digest('hex') === hash, '补丁内容变化 ' + key);
    ensure(lock.includes('hash: ' + hash + '\n    path: ' + path + '\n') && lock.includes('patch_hash=' + hash + ')'),
      '锁文件没有绑定补丁 ' + key);
    if (!installed) continue;
    const name = key.replace(/@\d[^/]*$/, '');
    try {
      git(cwd, 'apply', '--check', '--reverse', '--ignore-space-change', '--directory=node_modules/' + name, path);
    } catch {
      throw new Error('已安装依赖与补丁不匹配，请按冻结锁文件安装后复核 ' + key);
    }
  }
  return entries.length;
}

function readTree(cwd, commit) {
  return new Map(git(cwd, 'ls-tree', '-r', '-z', commit).split('\0').filter(Boolean).map(row => {
    const i = row.indexOf('\t');
    return [row.slice(i + 1), row.slice(0, i)];
  }));
}

// 由两棵真实 Git 树生成清单。桌面与专项分组的结论保留在 integration.json，生成器不替人设为通过。
export function upstreamDelta(cwd, base, target, from, to) {
  ensure(sha.test(base) && sha.test(target) && base !== target, '上游对照要求两个不同的确切提交');
  const previous = readTree(cwd, base);
  const latest = readTree(cwd, target);
  const counts = new Map();
  const lines = [['模块', '分类', '路径', '上游' + from, '上游' + to]];
  for (const path of [...new Set([...previous.keys(), ...latest.keys()])].sort()) {
    const before = previous.get(path) ?? '-';
    const after = latest.get(path) ?? '-';
    if (before === after) continue;
    ensure(!/[\r\n\t]/.test(path), '路径无法写入 TSV');
    const parts = path.split('/');
    const scope = parts.length === 1 ? '(root)' :
      parts[0] === 'apps' || parts[0] === 'packages' ? parts.slice(0, 2).join('/') : parts[0];
    counts.set(scope, (counts.get(scope) ?? 0) + 1);
    lines.push([scope, before === '-' ? '新增' : after === '-' ? '删除' : '更新', path, before, after]);
  }
  const tsv = rows => rows.map(row => row.join('\t')).join('\n') + '\n';
  const modules = tsv([['模块', '路径数'], ...counts, ['合计', lines.length - 1]]);
  return { modules, delta: tsv(lines) };
}

// 一个目录的 Git tree 已含所有文件名、子树、内容及模式。两侧各读一次，不取文件内容。
export function changedReviewedPackages(cwd, upstream, commit, reviewed = {}) {
  ensure(sha.test(upstream) && sha.test(commit), '复核包目录需要精确提交');
  ensure(reviewed && typeof reviewed === 'object' && !Array.isArray(reviewed), '需要已核对包清单');
  if (!Object.keys(reviewed).length) return [];
  function packagesAt(ref) {
    const entries = git(cwd, 'ls-tree', '-z', ref, 'packages/').split('\0');
    const trees = new Map();
    for (const entry of entries) {
      const match = /^040000 tree ([0-9a-f]{40})\tpackages\/(.+)$/.exec(entry);
      if (match) trees.set(match[2], match[1]);
    }
    return trees;
  }
  const source = packagesAt(upstream);
  const local = packagesAt(commit);
  const changed = [];
  for (const [name, pair] of Object.entries(reviewed)) {
    ensure(/^[a-z0-9][a-z0-9._-]*$/.test(name) && pair && sha.test(pair.upstream) &&
      sha.test(pair.local) && typeof pair.reason === 'string' && pair.reason.trim(), '缺少复核依据 ' + name);
    if (source.get(name) !== pair.upstream) changed.push('上游 packages/' + name);
    if (local.get(name) !== pair.local) changed.push('本地 packages/' + name);
  }
  return changed;
}

// 近期上游没有变化的文件也可能是新补丁的依赖。标记路径差异，不推断功能缺失。
export function compareFullTree(cwd, upstream, commit, delta) {
  ensure(sha.test(upstream) && sha.test(commit), '全树核验要求精确提交');
  const source = readTree(cwd, upstream);
  const candidate = readTree(cwd, commit);
  const recent = new Set(delta.trimEnd().split('\n').slice(1).map(row => row.split('\t')[2]));
  const missing = [];
  const changed = [];
  let identical = 0;
  for (const [path, entry] of source) {
    if (candidate.get(path) === entry) identical++;
    else if (!recent.has(path)) {
      if (candidate.has(path)) changed.push(path);
      else missing.push(path);
    }
  }
  return { total: source.size, identical, missing, changed };
}

// 对照归档的 Git 文件模式和对象号。精确复用的库不能只凭旧报告保持已验证状态。
export function checkDelta(cwd, commit, plan, table, delta) {
  const counts = new Map(table.trim().split('\n').slice(1, -1).map(row => {
    const [scope, n] = row.split('\t');
    return [scope, Number(n)];
  }));
  const exact = new Set(plan.groups.filter(g => g.state === 'verified').flatMap(g => g.scope));
  // 子模块仍有差异时，逐字复用的资源清单也要按 Git 对象和文件模式核对。
  const pinned = new Set(plan.exactDeltaPaths ?? []);
  // 完整复用的包连同旧文件、文件权限和额外文件一起核对，不能只看最近增量。
  for (const [scope, tree] of Object.entries(plan.exactTrees ?? {})) {
    ensure(exact.has(scope) && sha.test(tree) && git(cwd, 'rev-parse', '--verify', commit + ':' + scope) === tree,
      '完整复用包发生变化 ' + scope);
  }
  const files = readTree(cwd, commit);
  const [header, ...rows] = delta.trimEnd().split('\n');
  ensure(header.split('\t')[4] === '上游' + plan.tag.split('.').at(-1), '增量报告版本不一致');
  const seen = new Set();
  const unchanged = [];
  const missingNew = [];
  const missingChanged = [];
  const retained = [];
  const differences = [];
  for (const row of rows) {
    const [scope, , path, before, after] = row.split('\t');
    ensure(counts.get(scope) > 0 && path && before && after && before !== after && !seen.has(path), '增量记录无效 ' + path);
    seen.add(path);
    counts.set(scope, counts.get(scope) - 1);
    const actual = files.get(path) ?? '-';
    const required = pinned.delete(path);
    if (required) ensure(after !== '-', '上游已删除复用文件 ' + path);
    if (required || exact.has(scope)) ensure(actual === after, '已验证模块与上游不一致 ' + path);
    if (actual === after) continue;
    // 新文件在原基线和候选中都不存在。要与旧实现未更新、同名改写、上游删除分开复核。
    let reason = '内容有差异';
    if (actual === '-') {
      if (before === '-') {
        missingNew.push(path);
        reason = '新增未见同路径';
      } else {
        missingChanged.push(path);
        reason = '更新未见同路径';
      }
    } else if (after === '-') {
      retained.push(path);
      reason = '上游删除仍保留';
    } else if (actual === before) {
      unchanged.push(path);
      reason = '仍为旧版';
    }
    differences.push([scope, reason, path]);
  }
  ensure(!pinned.size, '增量报告缺少复用文件 ' + [...pinned].join('、'));
  for (const [scope, n] of counts) ensure(n === 0, '增量报告遗漏 ' + scope);
  return { total: seen.size, unchanged, missingNew, missingChanged, retained, differences };
}

export async function checkLatest(plan) {
  const project = 'makecindy/cindy';
  const repo = 'https://github.com/' + project;
  const api = (endpoint, query) => execFileSync('gh', ['api', 'repos/' + project + '/' + endpoint, '--jq', query],
    { cwd: root, timeout: 30000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  let tag, id;
  try {
    tag = api('releases/latest', 'select(.draft == false and .prerelease == false) | .tag_name');
    if (tag === plan.tag) id = api('commits/' + tag, '.sha');
  } catch {
    // 无 GitHub CLI 时从最新正式发布跳转和 Git 标签取证。禁止回退到本地陈旧标签。
    const latest = await fetch(repo + '/releases/latest', { method: 'HEAD', signal: AbortSignal.timeout(20000) });
    ensure(latest.ok && latest.url.startsWith(repo + '/releases/tag/'), '无法核对最新正式发布');
    tag = latest.url.split('/').at(-1);
    if (tag === plan.tag) {
      const ref = 'refs/tags/' + tag;
      id = git(root, 'ls-remote', repo + '.git', ref, ref + '^{}').split('\n').at(-1).split('\t')[0];
    }
  }
  ensure(tag === plan.tag, '最新正式发布与清单不符 ' + tag);
  ensure(id === plan.upstream, '上游标签提交已变化或不可读');
  console.log('上游正式版核验通过', tag, id);
}

async function main() {
  const { values } = parseArgs({ options: {
    'list-delta': { type: 'boolean' }, 'list-tree': { type: 'boolean' }, freeze: { type: 'string' }, 'delivery-dmg': { type: 'string' }, 'team-id': { type: 'string' },
    ref: { type: 'string' }, artifact: { type: 'string' }, online: { type: 'boolean' },
    release: { type: 'boolean' }, installed: { type: 'boolean' }, 'require-parity': { type: 'boolean' },
  } });
  const delivery = values['delivery-dmg'];
  ensure([values.artifact, values.ref, delivery].filter(Boolean).length <= 1, '产物提交只能从 build-info.json 读取');
  const plan = read(join(root, 'docs/upstream-parity/integration.json'));
  const report = name => readFileSync(join(root, 'docs/upstream-parity', plan.report, name), 'utf8');
  const table = report('modules.tsv');
  const open = checkCoverage(plan, table, report('stable-refs.tsv'));
  let ref = values.ref;
  if (delivery) {
    const { verifyStandaloneDmg } = await import('../apps/desktop/scripts/ci/local-desktop-release.mjs');
    ref = await verifyStandaloneDmg(resolve(delivery), values['team-id']);
  } else if (values.artifact) {
    ref = await artifactSource(values.artifact);
  }
  if (values.freeze) {
    verifyFrozenTree(root, values.freeze, values.artifact && read(values.artifact).version);
    ensure(!ref || ref === values.freeze, '构建产物与冻结提交不一致');
  }
  const online = values.online || values['require-parity'] || Boolean(delivery);
  const remote = online ? git(root, 'ls-remote', '--heads', 'origin', ...Array.from(specialistMarkers(plan), marker => 'refs/heads/codex/*' + marker + '*')) : '';
  const { commit, errors, pending } = checkSource(root, plan, ref, remote);
  if (online && plan.groups.some(group => group.scope.includes('apps/mobile'))) {
    const repository = git(root, 'remote', 'get-url', 'origin').startsWith('https://')
      ? 'https://github.com/horacejett/olume-mobile.git' : 'git@github.com:horacejett/olume-mobile.git';
    let mobileRefs;
    try {
      mobileRefs = git(root, 'ls-remote', '--heads', repository, 'refs/heads/main', 'refs/heads/codex/*');
    } catch {
      console.warn('移动仓暂不可读，未验证 H5 合入状态');
    }
    const mobile = pendingMobile(plan, mobileRefs ?? '');
    if (!mobile.length) console.log('H5 远端主线和专项已核对', plan.mobile.main);
    else if (values['require-parity']) pending.push(...mobile);
    else for (const item of mobile) console.warn('待核对专项', item);
  }
  console.log(plan.tag, delivery ? 'DMG 签名、票据、包内提交验证通过' : values.artifact ? '产物摘要一致，构建提交' : '候选提交', commit);
  for (const item of pending) console.warn('待核对专项', item);
  for (const error of errors) console.error(error);
  const delta = gunzipSync(readFileSync(join(root, 'docs/upstream-parity', plan.report, plan.delta))).toString('utf8');
  const { total, unchanged, missingNew, missingChanged, retained, differences } = checkDelta(root, commit, plan, table, delta);
  console.log('复核上游增量路径', total, '其中与原基线仍逐字相同', unchanged.length);
  console.log('新增未见同路径', missingNew.length, '更新未见同路径', missingChanged.length, '上游删除仍保留', retained.length);
  if (values['list-delta']) {
    for (const row of differences) console.log(['差异', ...row].join('\t'));
  } else if (values['require-parity']) for (const path of unchanged) console.log('复核旧版路径', path);
  if (online || values['list-tree']) {
    // 单仓检出可能没有上游提交。不能把未检查当成零差异，显式要求全树时必须拿到对象。
    let available = true;
    try { git(root, 'cat-file', '-e', plan.upstream + '^{tree}'); }
    catch (error) {
      if (values['list-tree'] || values['require-parity'] || error.status !== 128) throw error;
      console.warn('未核对全树，当前检出缺少上游 Git 对象', plan.upstream);
      available = false;
    }
    if (available) {
      for (const [scope, tree] of Object.entries(plan.exactTrees ?? {})) {
        ensure(git(root, 'rev-parse', '--verify', plan.upstream + ':' + scope) === tree, '上游包目录与清单不一致 ' + scope);
      }
      if (plan.deltaBase) {
        const expected = upstreamDelta(root, plan.deltaBase.id, plan.upstream,
          plan.deltaBase.tag.split('.').at(-1), plan.tag.split('.').at(-1));
        ensure(delta === expected.delta && table === expected.modules, '差异清单与上游 Git 树不一致，请重新生成并逐组核验');
      }
      if (values.installed || values['require-parity']) {
        const source = ':packages/cindy-tools/src/ghost/mcpServer.ts';
        const tools = compareMcpRegistrations(git(root, 'show', plan.upstream + source), git(root, 'show', commit + source));
        console.log('插件 MCP 源码注册名匹配', tools.total - tools.missing.length, '/', tools.total);
        if (tools.extra.length) console.log('本地附加注册', tools.extra.join('、'));
        if (tools.missing.length) {
          const issue = '缺少上游插件 MCP 注册 ' + tools.missing.join('、');
          if (values['require-parity']) errors.push(issue);
          else console.warn(issue);
        }
      }
      const changedPackages = changedReviewedPackages(root, plan.upstream, commit, plan.reviewedPackages);
      console.log('已复核的差异包', Object.keys(plan.reviewedPackages ?? {}).length, '需要重新核对的目录', changedPackages.length);
      for (const dir of changedPackages) {
        const issue = '包目录变化，需重新核对 ' + dir;
        console.log(issue);
        if (values['require-parity']) errors.push(issue);
      }
      const tree = compareFullTree(root, plan.upstream, commit, delta);
      console.log('上游全树', tree.total, '同路径同内容和模式', tree.identical,
        '近期增量外未见同路径', tree.missing.length, '增量外内容或模式不同', tree.changed.length);
      if (values['list-tree']) {
        for (const path of tree.missing) console.log('增量外\t未见同路径\t' + path);
        for (const path of tree.changed) console.log('增量外\t内容或模式不同\t' + path);
      }
    }
  }
  console.log('尚未完成的模块组', open.length);
  if (values['require-parity']) for (const item of open) console.log(item);
  if (online) await checkLatest(plan);
  console.log('MCP SDK', plan.mcpSdk, '直接使用方', verifyMcpSdk(root, commit, plan.mcpSdk, values.installed));
  const count = verifyDependencyPatches(root, commit, plan.dependencyPatches, values.installed);
  console.log(values.installed ? '已检查锁定及安装的依赖补丁' : '已检查锁定的依赖补丁', count);
  if (errors.length || (pending.length && (delivery || values.release || values['require-parity'])) || (open.length && values['require-parity'])) {
    process.exitCode = 1;
    return;
  }
  console.log('已核对交付清单中的', plan.required.length, '个批次。运行验收、签名和部署另行核验。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
