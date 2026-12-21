import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { requiredDirDistFiles } from '../../tools/pi/update.mjs';
import { writeDirDistManifest } from '../../tools/shared/dir-dist-manifest.mjs';
import { checkFixtureEnv, validateReports, inspectRuntimes, isolatedEnv, validateResults, verifyEvidence } from '../verify-remote-agent-e2e.mjs';

const desktop = '/fixture/apps/desktop';
const platform = 'darwin-arm64';

function report(base = desktop) {
  const suites = { codexHosted: 5, claudeHosted: 9, execServerProjection: 3, groupRelayClaudeFork: 2, piHosted: 4 };
  const testResults = Object.entries(suites).map(([id, count]) => ({
    name: join(base, 'src/main/remote-agent/__tests__', id + '.e2e.test.ts'),
    status: 'passed',
    assertionResults: Array.from({ length: count }, (_, i) => ({ title: id + i, status: 'passed' })),
  }));
  testResults[0].assertionResults[0].title = 'lists and reads managed Skills with a project skill root that is a directory';
  testResults[0].assertionResults[1].title = 'lists and reads managed Skills with a project skill root that is a symlink';
  testResults[1].assertionResults[0].title = 'advertises managed skills from the controller to the real Claude session';
  testResults[2].assertionResults.push({
    status: 'skipped',
    title: 'enforces a POSIX agent workspace policy on the Windows executor without removing unsupported restrictions',
  });
  return {
    success: true, numFailedTests: 0, numFailedTestSuites: 0, numPendingTestSuites: 0, numTodoTests: 0,
    numPassedTests: 23, numPendingTests: 1, numTotalTests: 24, testResults,
  };
}

test('接受五个文件的逐项报告、Windows 专属跳过和新增实测', () => {
  const data = report();
  assert.deepEqual(validateResults(data, desktop).map(item => item.passed), [5, 9, 3, 2, 4]);
  data.testResults[1].assertionResults.push({ title: '新增', status: 'passed' });
  data.numPassedTests++;
  data.numTotalTests++;
  assert.equal(validateResults(data, desktop)[1].passed, 10);
});

test('即使执行器报告成功，也拒绝整组跳过、意外跳过、项数不足或失败', () => {
  for (const status of ['skipped', 'pending', 'todo', 'failed']) {
    const data = report();
    data.testResults[2].assertionResults[1].status = status;
    assert.throws(() => validateResults(data, desktop), /execServerProjection/);
  }
  const skipped = report();
  for (const item of skipped.testResults[3].assertionResults) item.status = 'skipped';
  skipped.numPassedTests -= 2;
  skipped.numPendingTests += 2;
  assert.throws(() => validateResults(skipped, desktop), /groupRelayClaudeFork/);
  const short = report();
  short.testResults[0].assertionResults.pop();
  short.numPassedTests--;
  short.numTotalTests--;
  assert.throws(() => validateResults(short, desktop), /codexHosted/);
});

test('即使总数相同，也不能用其他用例替代三个托管技能场景', () => {
  for (const [file, item] of [[0, 0], [0, 1], [1, 0]]) {
    const data = report();
    data.testResults[file].assertionResults[item].title = 'other scenario';
    assert.throws(() => validateResults(data, desktop), /缺少托管技能实测/);
  }
});

test('缺报告、错路径、重复文件或总计不一致均失败', () => {
  const missing = report();
  missing.testResults.pop();
  const duplicate = report();
  duplicate.testResults[3] = duplicate.testResults[4];
  const failed = report();
  failed.testResults[1].status = 'failed';
  for (const bad of [null, missing, duplicate, failed, report('/other'), { ...report(), success: false },
    { ...report(), numTotalTests: 22 }, { ...report(), numPendingTestSuites: 1 }]) {
    assert.throws(() => validateResults(bad, desktop));
  }
});

function tempDir(t) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'olume-e2e-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('子进程只继承指定环境，HOME 和临时目录隔离', t => {
  const dir = tempDir(t);
  const env = isolatedEnv(dir);
  assert.deepEqual(Object.keys(env).sort(), ['CI', 'HOME', 'LANG', 'PATH', 'TEMP', 'TMP', 'TMPDIR', 'XDT_ISOLATED']);
  assert.equal(env.HOME, join(dir, 'home'));
  assert.equal(env.TMPDIR, join(dir, 'tmp'));
  assert.equal(env.XDT_ISOLATED, '1');
  for (const path of [env.HOME, env.TMPDIR]) assert.ok(fs.statSync(path).isDirectory());
});

const assets = [
  ['codex-package', 'codex-package-bin', 'bin/codex'], ['pi', 'pi-bin', 'pi'],
  ['claude', 'claude-code-bin', 'claude'], ['ripgrep', 'ripgrep-bin', 'rg'],
];
const write = (path, value) => {
  fs.mkdirSync(dirname(path), { recursive: true });
  fs.writeFileSync(path, value, { mode: 0o700 });
};

function install(cwd) {
  const buffer = Buffer.alloc(2048, 65);
  const version = '1.2.3';
  const sha256 = createHash('sha256').update(buffer).digest('hex');
  const layout = { entrypoint: 'bin/codex', target: 'aarch64-apple-darwin' };
  for (const [kind, folder, binary] of assets) {
    const dir = join(cwd, 'apps', folder, platform);
    const lock = { version, variant: 'codex', layoutVersion: 1, runtimeAssets: { [platform]: { sha256, ...layout } } };
    write(join(cwd, 'tools', kind, 'latest.json'), JSON.stringify(lock));
    write(join(dir, '.version'), version);
    write(join(dir, binary), buffer);
    if (kind === 'codex-package') {
      write(join(dir, 'codex-package.json'), JSON.stringify({
        ...layout, layoutVersion: 1, variant: 'codex', version, execServer: 'bin/codex-exec-server',
        pathDir: 'codex-path', resourcesDir: 'codex-resources',
      }));
      for (const file of ['bin/codex-exec-server', 'bin/codex-code-mode-host', 'codex-path/rg', 'codex-resources/stub']) {
        write(join(dir, file), buffer);
      }
    } else if (kind === 'pi') {
      for (const file of requiredDirDistFiles) write(join(dir, file), buffer);
    } else continue;
    write(join(dir, '.asset-digest.bin'), sha256);
    writeDirDistManifest(dir);
  }
}

function splitReports(base) {
  const all = report(base);
  const codex = { ...all, numPassedTests: 5, numTotalTests: 5, numPendingTests: 0, testResults: all.testResults.slice(0, 1) };
  const others = { ...all, numPassedTests: 18, numTotalTests: 19, testResults: all.testResults.slice(1) };
  return [codex, others];
}

test('原生 Codex 运行前排除工作树中的本地 Vite 配置', t => {
  const dir = tempDir(t);
  checkFixtureEnv(dir);
  for (const name of ['.env', '.env.local', '.env.test', '.env.test.local']) {
    const filename = join(dir, name);
    write(filename, 'dummy');
    assert.throws(() => checkFixtureEnv(dir), /隔离工作树/);
    fs.unlinkSync(filename);
  }
});

test('独立执行的两组逐一验收，不能用合计数掩盖单组未跑或失败', () => {
  const [codex, others] = splitReports(desktop);
  assert.deepEqual(validateReports([codex, others], desktop), validateResults(report(), desktop));
  for (const parts of [[codex], [others, codex], [{ ...codex, success: false }, others],
    [codex, { ...others, numFailedTests: 1 }], [codex, { ...others, testResults: report().testResults.slice(0, 4) }]]) {
    assert.throws(() => validateReports(parts, desktop));
  }
});

test('四个运行时任一缺失、不可执行或版本错误均失败', t => {
  const cwd = tempDir(t);
  install(cwd);
  const inspect = () => inspectRuntimes(cwd, platform);
  assert.equal(Object.keys(inspect()).length, 4);
  for (const [, folder, binary] of assets) {
    const dir = join(cwd, 'apps', folder, platform);
    write(join(dir, '.version'), '0.0.1');
    assert.throws(inspect, /版本不符/);
    write(join(dir, '.version'), '1.2.3');
    if (process.platform !== 'win32') {
      fs.chmodSync(join(dir, binary), 0o600);
      assert.throws(inspect, /EACCES/);
    }
    fs.unlinkSync(join(dir, binary));
    assert.throws(inspect, /程序文件/);
    install(cwd);
  }
});

test('检查目录内文件、安装来源和单文件摘要', t => {
  const cwd = tempDir(t);
  for (const [folder, file] of [['codex-package-bin', 'bin/codex-exec-server'], ['pi-bin', 'photon_rs_bg.wasm'],
    ['pi-bin', '.asset-digest.bin'], ['claude-code-bin', 'claude']]) {
    install(cwd);
    write(join(cwd, 'apps', folder, platform, file), Buffer.alloc(2048, 66));
    assert.throws(() => inspectRuntimes(cwd, platform), /目录清单|安装来源|程序摘要/);
  }
});

test('验收记录绑定当前提交、干净源码、平台及工具内容', t => {
  const cwd = tempDir(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  write(join(cwd, '.gitignore'), 'apps/*-bin/\n');
  install(cwd);
  git('add', '.');
  git('commit', '-m', 'fixture');
  const evidence = {
    schemaVersion: 2, platform, head: git('rev-parse', 'HEAD'), runtimes: inspectRuntimes(cwd, platform),
    reports: splitReports(join(cwd, 'apps/desktop')),
  };
  const verify = () => verifyEvidence(cwd, platform, evidence);
  assert.equal(verify().length, 5);
  assert.throws(() => verifyEvidence(cwd, 'darwin-x64', evidence), /不匹配/);
  const source = join(cwd, 'apps/desktop/changed.ts');
  write(source, 'changed');
  assert.throws(verify, /未提交修改/);
  fs.unlinkSync(source);
  write(join(cwd, 'apps/ripgrep-bin', platform, 'rg'), Buffer.alloc(2048, 66));
  assert.throws(verify, /工具文件/);
  install(cwd);
  git('commit', '--allow-empty', '-m', 'next');
  assert.throws(verify, /HEAD/);
});
