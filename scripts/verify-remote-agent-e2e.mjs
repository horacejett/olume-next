#!/usr/bin/env node
// macOS / Node 22.22+。运行 node scripts/verify-remote-agent-e2e.mjs，追加 --verify 只复核现有报告。
// 不下载工具，不接入真实账号。五组测试自行启动临时目录中的 CLI 和本机模拟服务。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { CODEX_PACKAGE_PLATFORMS, validateCodexPackageDirectory } from '../tools/codex-package/update.mjs';
import { readCachedAssetDigest, requiredDirDistFiles } from '../tools/pi/update.mjs';
import { sha256File } from '../tools/shared/verify-sha256.mjs';
import { verifyFrozenTree } from './check-upstream-integration.mjs';
import {
  binaryRelativePathFor, currentPlatformKey, isValidBinary, isValidDirDist, readInstalledVersion, updateScriptForKind,
} from './ensure-agent-binaries.mjs';
import { createRepoGitRunner } from './test-workspaces.mjs';

const viteEnvFiles = ['.env', '.env.local', '.env.test', '.env.test.local'];
const root = resolve(import.meta.dirname, '..');
const binDirs = { codex: 'codex-package-bin', claude: 'claude-code-bin', pi: 'pi-bin', ripgrep: 'ripgrep-bin' };
const windowsOnly = 'enforces a POSIX agent workspace policy on the Windows executor without removing unsupported restrictions';
// 只设已核验的最低执行数。上游新增用例随原文件一起执行。
const minimum = { codexHosted: 5, claudeHosted: 9, execServerProjection: 3, groupRelayClaudeFork: 2, piHosted: 4 };
// 托管技能曾缺少原生链路验证。仅统计总数无法区分符号链接和普通目录。
const requiredSkills = {
  codexHosted: ['directory', 'symlink'].map(kind => 'lists and reads managed Skills with a project skill root that is a ' + kind),
  claudeHosted: ['advertises managed skills from the controller to the real Claude session'],
};
const suites = Object.entries(minimum).map(([name, min]) => ({
  file: `src/main/remote-agent/__tests__/${name}.e2e.test.ts`, name, min,
}));
const groups = [
  { native: true, selected: suites.filter(s => s.name === 'codexHosted') },
  { native: false, selected: suites.filter(s => s.name !== 'codexHosted') },
];
const assert = (ok, reason) => { if (!ok) throw new Error(reason); };
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));

export function inspectRuntimes(cwd, platform) {
  const runtimes = {};
  for (const [kind, dir] of Object.entries(binDirs)) {
    const pin = readJson(join(cwd, 'tools', updateScriptForKind(kind), 'latest.json'));
    const asset = pin.runtimeAssets?.[platform];
    const folder = join(cwd, 'apps', dir, platform);
    const binary = join(folder, binaryRelativePathFor(kind, platform));
    assert(pin.version && /^[a-f0-9]{64}$/.test(asset?.sha256), `${kind} 缺少 ${platform} 锁定清单`);
    assert(readInstalledVersion(join(folder, '.version')) === pin.version, `${kind} 未安装或版本不符，应为 ${pin.version}`);
    assert(isValidBinary(binary) && fs.statSync(binary).isFile(), `${kind} 缺少有效程序文件`);
    fs.accessSync(binary, fs.constants.X_OK);
    const sha256 = sha256File(binary);
    const record = { version: pin.version, sha256 };
    if (kind === 'claude') assert(sha256 === asset.sha256, 'Claude 程序摘要与锁定清单不符');
    // 目录包的上游摘要属于压缩包。另核对已安装的全部文件和入口，不把压缩包摘要用作入口摘要。
    if (kind === 'codex' || kind === 'pi') {
      assert(readCachedAssetDigest(folder) === asset.sha256, `${kind} 安装来源与锁定清单不符`);
      assert(isValidDirDist(folder, binary, kind === 'pi' ? requiredDirDistFiles : []), `${kind} 目录清单不完整或文件已变化`);
      if (kind === 'codex') {
        const layout = CODEX_PACKAGE_PLATFORMS.find(item => item.key === platform);
        assert(layout && asset.target === layout.target && asset.entrypoint === layout.entrypoint, 'Codex 架构或入口不符');
        const { manifest } = validateCodexPackageDirectory(folder, { ...layout, version: pin.version });
        assert(pin.variant === manifest.variant && pin.layoutVersion === manifest.layoutVersion, 'Codex 布局与锁定清单不符');
        assert(manifest.execServer === 'bin/codex-exec-server', 'Codex 缺少任务执行入口');
        fs.accessSync(join(folder, manifest.execServer), fs.constants.X_OK);
      }
      record.manifest = sha256File(join(folder, '.manifest'));
    }
    runtimes[kind] = record;
  }
  return runtimes;
}

export function validateResults(report, desktop, expected = suites) {
  assert(report?.success === true && report.numFailedTests === 0 && report.numFailedTestSuites === 0
    && report.numPendingTestSuites === 0 && report.numTodoTests === 0, 'Vitest 执行失败或尚未结束');
  assert(Array.isArray(report.testResults) && report.testResults.length === expected.length, '测试文件报告数量不符');
  let passed = 0;
  let skipped = 0;
  const results = expected.map(({ file, name, min }) => {
    const matches = report.testResults.filter(result => result.name === join(desktop, file));
    assert(matches.length === 1, `${name} 缺少报告或重复执行`);
    const result = matches[0];
    assert(result.status === 'passed' && Array.isArray(result.assertionResults), `${name} 结果异常`);
    let count = 0;
    let windowsSkip = false;
    for (const item of result.assertionResults) {
      if (item.status === 'passed') count++;
      else if (item.status === 'skipped' && name === 'execServerProjection' && item.title === windowsOnly && !windowsSkip) {
        windowsSkip = true;
        skipped++;
      } else throw new Error(`${name} 存在未通过或意外跳过的用例 ${item.title}`);
    }
    assert(count >= min, `${name} 实际通过 ${count} 项，至少应执行 ${min} 项`);
    for (const title of requiredSkills[name] ?? []) {
      assert(result.assertionResults.some(item => item.status === 'passed' && item.title === title),
        name + ' 缺少托管技能实测 ' + title);
    }
    passed += count;
    return { file, passed: count, skipped: Number(windowsSkip) };
  });
  assert(report.numPassedTests === passed && report.numPendingTests === skipped
    && report.numTotalTests === passed + skipped, 'Vitest 汇总与逐项结果不符');
  return results;
}

export function isolatedEnv(dir) {
  const home = join(dir, 'home');
  const temp = join(dir, 'tmp');
  for (const path of [home, temp]) fs.mkdirSync(path, { mode: 0o700 });
  return {
    PATH: dirname(process.execPath) + ':/usr/bin:/bin:/usr/sbin:/sbin',
    HOME: home, TMPDIR: temp, TMP: temp, TEMP: temp,
    XDT_ISOLATED: '1', LANG: 'en_US.UTF-8', CI: '1',
  };
}

async function runTests(cwd, platform, runtimes, dir) {
  const { parseBinaryVersionOutput } = await import('../apps/desktop/src/main/agent-binaries/binary-version-probe.ts');
  const desktop = join(cwd, 'apps/desktop');
  const env = isolatedEnv(dir);
  // Vite 会自动加载 .env 文件。仅在本次沙盒中屏蔽开发机的本地配置。
  const dotenv = viteEnvFiles
    .map(file => `(literal ${JSON.stringify(join(desktop, file))})`).join(' ');
  const policy = `(version 1) (allow default)
    (deny file-read* ${dotenv})
    (deny network*)
    (allow network-inbound (local ip "localhost:*"))
    (allow network-outbound (remote ip "localhost:*"))
    (allow network* (local unix-socket) (remote unix-socket))`;
  const run = (args, options) => execFileSync('/usr/bin/sandbox-exec', ['-p', policy, ...args], {
    env, cwd: desktop, encoding: 'utf8', ...options,
  });
  for (const [kind, { version }] of Object.entries(runtimes)) {
    const binary = join(cwd, 'apps', binDirs[kind], platform, binaryRelativePathFor(kind, platform));
    const output = run([binary, '--version'], { cwd: env.HOME, timeout: 15_000 });
    const actual = parseBinaryVersionOutput(kind === 'ripgrep' ? output.replace(/^ripgrep /, '') : output, '');
    assert(actual === version, `${kind} 实际版本与锁定版本 ${version} 不符`);
  }
  // macOS 不支持应用两份不同的 Seatbelt 策略。Codex 的普通审批流需要
  // exec-server 自己应用工作区策略，否则已批准的操作也会因 sandbox_apply 退出 71。
  // 此组只对接临时目录中配置的本机假服务，拒绝加载开发者自己的 Vite 环境。
  const reports = [];
  for (const { native, selected } of groups) {
    const output = join(dir, native ? 'codex.json' : 'other.json');
    const args = [
      process.execPath, join(cwd, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'standard',
      '--no-cache', '--maxWorkers=2', '--minWorkers=1', '--reporter=default', '--reporter=json',
      '--outputFile.json=' + output, ...selected.map(suite => suite.file),
    ];
    const options = { stdio: ['ignore', 'inherit', 'inherit'] };
    if (native) {
      checkFixtureEnv(desktop);
      execFileSync(process.execPath, args.slice(1), { cwd: desktop, env, ...options });
    } else {
      run(args, options);
    }
    reports.push(readJson(output));
  }
  return reports;
}

export function checkFixtureEnv(desktop) {
  for (const file of viteEnvFiles) {
    assert(!fs.existsSync(join(desktop, file)), '请在无本地环境配置的隔离工作树运行原生 Codex 联验');
  }
}

export function validateReports(reports, desktop) {
  assert(Array.isArray(reports) && reports.length === groups.length, '需要原生 Codex 和其余运行时两份报告');
  return groups.flatMap(({ selected }, i) => validateResults(reports[i], desktop, selected));
}

export function verifyEvidence(cwd, platform, evidence) {
  assert(evidence?.schemaVersion === 2 && evidence.platform === platform, '本机验收记录不匹配');
  verifyFrozenTree(cwd, evidence.head);
  assert(isDeepStrictEqual(inspectRuntimes(cwd, platform), evidence.runtimes), '验收后工具文件已变化');
  return validateReports(evidence.reports, join(cwd, 'apps/desktop'));
}

async function main() {
  const { values } = parseArgs({ options: { verify: { type: 'boolean' } } });
  assert(process.platform === 'darwin', '本命令需在 macOS 上运行');
  const platform = currentPlatformKey();
  const record = join(root, '.codex-audit', 'remote-agent-e2e.json');
  let evidence;
  if (values.verify) {
    evidence = readJson(record);
  } else {
    const head = createRepoGitRunner(root)(['rev-parse', '--verify', 'HEAD']).trim();
    verifyFrozenTree(root, head);
    fs.mkdirSync(dirname(record), { recursive: true });
    fs.rmSync(record, { force: true });
    const dir = fs.realpathSync(fs.mkdtempSync('/tmp/olume-remote-e2e-'));
    try {
      const runtimes = inspectRuntimes(root, platform);
      const reports = await runTests(root, platform, runtimes, dir);
      evidence = { schemaVersion: 2, head, platform, runtimes, reports };
    } finally {
      fs.rmSync(dir, { force: true, recursive: true });
    }
  }
  const results = verifyEvidence(root, platform, evidence);
  if (!values.verify) fs.writeFileSync(record, JSON.stringify(evidence), { flag: 'wx', mode: 0o600 });
  console.log(`验收提交 ${evidence.head}（${platform}）`);
  console.table(results);
  console.log('验收记录', record);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
