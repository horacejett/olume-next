// 用法 node tests/released.mjs [候选包的绝对路径]
// 仅临时导出发行版主进程相关模块，不替换当前工作树中的代码和 @cindy 链接。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const reports = join(repo, '.codex-audit/voice-pilot/released');
mkdirSync(reports, { recursive: true });
const plugin = 'plugins/olume-voice-pilot';
const src = join(repo, plugin);
const readJSON = (f) => JSON.parse(readFileSync(f, 'utf8'));
const inputs = ['tests/install.test.ts', 'vitest.config.ts'];
const manifest = readJSON(join(src, 'ghost.json'));
const file = resolve(process.argv[2] ?? join(src, 'dist', manifest.id + '-' + manifest.version + '.olume'));
const data = readFileSync(file);
const digest = createHash('sha256').update(data).digest('hex');
if (existsSync(file + '.sha256') && readFileSync(file + '.sha256', 'utf8').split(/\s+/)[0] !== digest) {
  throw new Error('包的摘要不一致');
}
const modules = join(repo, 'node_modules');
const dependencies = ['device-link', 'device-link-protocol', 'maker-shared', 'plugin-protocol', 'maker-core'];
const sources = [
  'apps/desktop/package.json',
  'apps/desktop/src/main/cindy-brain',
  'apps/desktop/src/main/plugin-oauth',
  'apps/desktop/src/main/utils/readBoundedFile.ts',
  'apps/desktop/src/main/installedGhostManifest.ts',
  'apps/desktop/src/main/skillhub/frontmatterValidation.ts',
  'apps/desktop/src/main/maker-host/shared-global-skills.ts',
  'apps/desktop/src/shared',
  'apps/desktop/src/test/vitest/electron-stub.ts',
  ...dependencies.flatMap((name) => [
    'packages/' + name + '/package.json',
    'packages/' + name + (name === 'maker-core' ? '/src/agents/shared/skill-scan-limits.ts' : '/src'),
  ]),
];
const git = (...args) => execFileSync('git', args, { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
const commits = [
  ['0.0.63', 'd38953e5835ce4f8b96d9786122093bed210be28'],
  ['0.0.64', '9d35f070a25ea7f3f408b469e82a5ef79d48bd59'],
];

function verify(version, commit) {
  const root = mkdtempSync(join(tmpdir(), 'olume-released-'));
  const guard = join(root, 'guard.log');
  const summary = {
    version,
    commit,
    artifact: file,
    sha256: digest,
    bytes: data.length,
    node: process.version,
    vitest: readJSON(join(modules, 'vitest/package.json')).version,
    checkTime: new Date().toISOString(),
  };
  try {
    const files = git('ls-tree', '-r', '--name-only', commit, '--', ...sources)
      .toString()
      .trim()
      .split('\n')
      .filter((f) => !/(?:__tests__|\.test\.|\.spec\.)/.test(f));
    const archive = git('archive', '--format=tar', commit, '--', ...files);
    execFileSync('tar', ['-xf', '-', '-C', root], { input: archive });
    if (readJSON(join(root, 'apps/desktop/package.json')).version !== version) throw new Error('版本不匹配');
    summary.archiveFiles = files.length;
    writeFileSync(join(reports, version + '.sources.txt'), files.join('\n') + '\n');

    const dest = join(root, plugin);
    for (const dir of ['tmp', 'home', 'node_modules/@cindy', plugin + '/dist', plugin + '/tests'])
      mkdirSync(join(root, dir), { recursive: true });
    for (const name of readdirSync(modules)) {
      if (name.startsWith('.') || name === '@cindy') continue;
      const dep = join(modules, name);
      if (!existsSync(dep)) continue;
      const actual = realpathSync(dep);
      if (!actual.includes('/node_modules/')) continue;
      symlinkSync(actual, join(root, 'node_modules', name));
    }
    summary.cindy = {};
    for (const name of dependencies) {
      const target = join(root, 'packages', name);
      const symbol = join(root, 'node_modules', '@cindy', name);
      symlinkSync(target, symbol);
      if (realpathSync(symbol) !== realpathSync(target)) throw new Error('工作区依赖未隔离');
      summary.cindy[name] = git('rev-parse', commit + ':packages/' + name)
        .toString()
        .trim();
    }
    for (const input of inputs) copyFileSync(join(src, input), join(dest, input));
    const zip = join(dest, 'dist', 'input.olume');
    writeFileSync(zip, data);
    const ghost = execFileSync('/usr/bin/unzip', ['-p', zip, 'ghost.json']);
    const meta = JSON.parse(ghost.toString('utf8'));
    if (meta.id !== 'olume-voice-pilot' || !/^\d+\.\d+\.\d+$/.test(meta.version))
      throw new Error('候选插件标识异常');
    writeFileSync(join(dest, 'ghost.json'), ghost);
    copyFileSync(zip, join(dest, 'dist', meta.id + '-' + meta.version + '.olume'));
    copyFileSync(join(here, 'prevent-launch.cjs'), join(root, 'prevent-launch.cjs'));
    const args = [
      'node_modules/vitest/vitest.mjs',
      'run',
      '--config',
      plugin + '/vitest.config.ts',
      '--reporter=verbose',
    ];
    summary.command = ['node', ...args].join(' ');
    const result = spawnSync(process.execPath, args, {
      cwd: root,
      timeout: 90000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        HOME: join(root, 'home'),
        TMPDIR: join(root, 'tmp'),
        NO_COLOR: '1',
        CI: '1',
        NODE_OPTIONS: '--require=' + join(root, 'prevent-launch.cjs'),
        VOICE_PILOT_TEST_GUARD: guard,
      },
    });
    if (result.error) throw result.error;
    const output = result.stdout + result.stderr;
    writeFileSync(join(reports, version + '.log'), output);
    summary.exit = result.status;
    summary.guard = existsSync(guard) ? readFileSync(guard, 'utf8').trim().split('\n') : [];
    summary.passed =
      result.status === 0 && summary.guard.includes('guarded') && !summary.guard.includes('blocked');
    if (!summary.passed) console.error(output.slice(0, 2500));
  } catch (error) {
    summary.passed = false;
    summary.error = error.message;
    console.error(error.message.slice(0, 800));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  console.log(version, commit, summary.passed ? '通过' : '未通过', summary.guard);
  return summary;
}
const results = commits.map(([version, commit]) => verify(version, commit));
writeFileSync(join(reports, 'results.json'), JSON.stringify(results, null, 2) + '\n');
if (results.some((test) => !test.passed)) process.exitCode = 1;
