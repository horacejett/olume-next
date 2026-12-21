// 对照当前交付清单检查指定 Git 树，不能从待查旧包中读取它自己的旧清单。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, lstatSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isExplicitVersion } from '../apps/desktop/scripts/ci/package-lib.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const sha = /^[a-f0-9]{40}$/;
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const ensure = (ok, reason) => { if (!ok) throw new Error(reason); };
const git = (cwd, ...args) => execFileSync('git', ['--no-replace-objects', ...args],
  { cwd, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 16 * 1024 * 1024 }).trim();

export function checkSource(cwd, plan, ref = 'HEAD') {
  const commit = git(cwd, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}');
  const errors = [];
  const pending = new Set();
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
  const marker = 'v' + plan.tag.split('.').at(-1);
  const refs = git(cwd, 'for-each-ref', '--format=%(refname) %(objectname)', 'refs/heads/codex/', 'refs/remotes/origin/codex/');
  for (const row of refs.split('\n')) {
    const [full, tip] = row.split(' ');
    const branch = full.replace(/^refs\/(heads|remotes\/origin)\/codex\//, '');
    if (!branch.split(/[-/]/).includes(marker) || included(tip)) continue;
    const port = plan.ports[branch];
    if (port?.from === tip && included(port.to)) continue;
    const other = plan.separate[branch];
    if (other?.id === tip && other.reason?.trim()) continue;
    pending.add(branch + ' ' + tip);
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

export async function checkLatest(plan) {
  const repo = 'https://github.com/makecindy/cindy';
  const latest = await fetch(repo + '/releases/latest', { method: 'HEAD', signal: AbortSignal.timeout(20000) });
  ensure(latest.ok && latest.url === repo + '/releases/tag/' + plan.tag, '最新正式发布与清单不符或无法访问 ' + latest.url);
  const ref = 'refs/tags/' + plan.tag;
  const rows = git(root, 'ls-remote', repo + '.git', ref, ref + '^{}').split('\n');
  ensure(rows.at(-1).split('\t')[0] === plan.upstream, '上游标签提交已变化或不可读');
}

async function main() {
  const { values } = parseArgs({ options: {
    ref: { type: 'string' }, artifact: { type: 'string' }, online: { type: 'boolean' },
    release: { type: 'boolean' }, 'require-parity': { type: 'boolean' },
  } });
  ensure(!(values.artifact && values.ref), '产物提交只能从 build-info.json 读取');
  const plan = read(join(root, 'docs/upstream-parity/integration.json'));
  const report = name => readFileSync(join(root, 'docs/upstream-parity', plan.report, name), 'utf8');
  const open = checkCoverage(plan, report('modules.tsv'), report('stable-refs.tsv'));
  const ref = values.artifact ? await artifactSource(values.artifact) : values.ref;
  const { commit, errors, pending } = checkSource(root, plan, ref);
  console.log(plan.tag, values.artifact ? '产物摘要一致，构建提交' : '候选提交', commit);
  for (const item of pending) console.warn('待核对专项', item);
  for (const error of errors) console.error(error);
  console.log('尚未完成的模块组', open.length);
  if (values['require-parity']) for (const item of open) console.log(item);
  if (values.online || values['require-parity']) await checkLatest(plan);
  if (errors.length || (pending.length && (values.release || values['require-parity'])) || (open.length && values['require-parity'])) {
    process.exitCode = 1;
    return;
  }
  console.log('已核对交付清单中的', plan.required.length, '个批次。运行验收、签名和部署另行核验。');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
}
