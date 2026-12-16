import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const manifest = JSON.parse(readFileSync('ghost.json', 'utf8'));
const sha = (data) => createHash('sha256').update(data).digest('hex');
const digest = (file) => sha(readFileSync(file));
const cache = resolve(process.env.PILOT_BRAIN_CACHE || '../../.codex-audit/voice-pilot/vision-0.1.2/runtime');

function filesUnder(root) {
  if (!lstatSync(root).isDirectory()) throw new Error('无效的目录 ' + root);
  return readdirSync(root)
    .sort()
    .flatMap((name) => {
      const file = join(root, name);
      const status = lstatSync(file);
      if (status.isDirectory()) return filesUnder(file);
      if (status.isFile()) return [file];
      throw new Error('构建目录中不允许符号链接或特殊文件 ' + file);
    });
}

function verifySources() {
  const source = JSON.parse(readFileSync('vendor/freefall/SOURCE.json', 'utf8'));
  const swift = JSON.parse(readFileSync('vendor/freefall/swift/SOURCE.json', 'utf8'));
  const python = JSON.parse(readFileSync('vendor/python/runtime.lock.json', 'utf8'));
  if (
    source.commit !== swift.commit ||
    source.licenseSha256 !== swift.licenseSha256 ||
    digest('vendor/freefall/LICENSE') !== source.licenseSha256 ||
    digest('vendor/freefall/swift/SHA256SUMS') !== swift.digestSha256 ||
    digest('vendor/python/LICENSE.txt') !== python.licenseSha256 ||
    digest('vendor/python/THIRD-PARTY.txt') !== python.thirdPartySha256
  )
    throw new Error('上游版本、清单或许可与核验记录不一致');
  // --verify 和公证恢复同样比对真实文件，避免只验证清单本身。
  const base = 'vendor/freefall/swift/';
  const files = [base + 'Package.swift', ...filesUnder(base + 'Sources'), ...filesUnder(base + 'Tests')];
  const list = files
    .filter((name) => name.endsWith('.swift'))
    .sort()
    .map((name) => digest(name) + '  ' + name.slice(base.length) + '\n')
    .join('');
  if (sha(list) !== swift.digestSha256) throw new Error('上游 Swift 源码或文件列表已变化');
  for (const [file, pin] of Object.entries(source.files)) {
    if (
      !/^(vendor\/freefall\/py\/freefall|tests\/upstream)\/[\w/]+\.py$/.test(file) ||
      !lstatSync(file).isFile() ||
      digest(file) !== pin.sha256
    ) {
      throw new Error('上游 Python 源码核验失败 ' + file);
    }
  }
  for (const file of [...filesUnder('vendor/freefall/py'), ...filesUnder('tests/upstream')]) {
    if (file.endsWith('.py') && !Object.hasOwn(source.files, file)) throw new Error('未登记上游文件 ' + file);
  }
}
if (process.argv.includes('--verify')) {
  verifySources();
  process.exit(0);
}

const release = process.argv.includes('--release');
const resume = process.argv.includes('--resume');
if (resume && !release) throw new Error('仅能恢复正式构建');
const profile = process.env.OLUME_NOTARY_PROFILE;
const output = process.env.PILOT_RELEASE_DIR;
if (release && (!profile || !output)) throw new Error('请指定公证配置和本次独立构建目录');
const dir = release ? resolve(output) : mkdtempSync(join(tmpdir(), 'olume-pilot-'));
if (release && !resume) mkdirSync(dir, { mode: 0o700 });

const stage = join(dir, 'stage');
const programs = [
  { name: 'VoicePilot', folder: 'native' },
  { name: 'CityGuide', folder: 'example' },
];
const applications = [...programs.map(({ name }) => name), 'PilotBrain'];
const assets = [
  'ghost.json',
  'main.js',
  'main-view.html',
  'view.css',
  'view.js',
  'client.js',
  'model.js',
  'node/service.cjs',
  'node/worker.cjs',
  'node/model.cjs',
  'LICENSE',
  'NOTICE',
  'vendor/freefall/LICENSE',
  'vendor/freefall/SOURCE.json',
  'vendor/freefall/swift/SOURCE.json',
  'vendor/freefall/swift/SHA256SUMS',
];
const run = (file, args) => execFileSync(file, args, { stdio: 'inherit' });
const capture = (file, args) => execFileSync(file, args, { encoding: 'utf8' });
const bundle = (name) => join(stage, 'node', name + '.app');

function identity() {
  if (!release) return '-';
  const ids = [
    ...capture('/usr/bin/security', ['find-identity', '-v', '-p', 'codesigning']).matchAll(
      /([0-9A-F]{40}) "Developer ID Application:/g,
    ),
  ].map((match) => match[1]);
  const chosen = process.env.PILOT_SIGN_ID || (ids.length === 1 && ids[0]);
  if (!chosen || !ids.includes(chosen)) throw new Error('未找到唯一的 Developer ID Application 签名身份');
  return chosen;
}

function compile({ name, folder }, signer) {
  const app = bundle(name);
  const binary = 'Contents/MacOS/' + name;
  mkdirSync(join(app, 'Contents/MacOS'), { recursive: true });
  writeFileSync(
    join(app, 'Contents/Info.plist'),
    readFileSync(join(folder, 'Info.plist'), 'utf8').replaceAll('PLUGIN_VERSION', manifest.version),
  );
  run('plutil', ['-lint', join(app, 'Contents/Info.plist'), 'native/VoicePilot.entitlements']);
  const sources = readdirSync(folder)
    .filter((file) => file.endsWith('.swift'))
    .sort()
    .map((file) => join(folder, file));
  const architectures = ['arm64', 'x86_64'];
  for (const arch of architectures) {
    const libraries = join(dir, 'freefall', arch);
    const link = [];
    if (folder === 'native') {
      run('/bin/sh', ['scripts/freefall-swift.sh', arch, libraries]);
      link.push('-I', libraries, '-L', libraries, '-lFreefallClient', '-lFreefallCore');
    }
    run('xcrun', [
      'swiftc',
      '-parse-as-library',
      '-swift-version',
      '5',
      '-target',
      arch + '-apple-macosx14.0',
      '-warnings-as-errors',
      '-strict-concurrency=complete',
      '-O',
      '-whole-module-optimization',
      ...link,
      ...sources,
      '-o',
      join(dir, arch),
    ]);
  }
  run('lipo', ['-create', ...architectures.map((arch) => join(dir, arch)), '-output', join(app, binary)]);
  const built = execFileSync('lipo', ['-archs', join(app, binary)], {
    encoding: 'utf8',
  })
    .trim()
    .split(/\s+/);
  if (built.sort().join() !== architectures.sort().join()) throw new Error('原生助手架构错误');
  // 只有主助手需要音频权限，示例应用没有额外权限。
  run('codesign', [
    '--force',
    '--sign',
    signer,
    release ? '--timestamp' : '--timestamp=none',
    '--options',
    'runtime',
    ...(folder === 'native' ? ['--entitlements', 'native/VoicePilot.entitlements'] : []),
    app,
  ]);
  run('codesign', ['--verify', '--strict', '--deep', '--all-architectures', app]);
}

function appFiles() {
  return applications.flatMap((name) => filesUnder(bundle(name)).map((file) => file.slice(stage.length + 1)));
}

// 公证后唯有装订票据可新增。脚本、原生输入、运行库、签名文件和分发资源均参与恢复核对。
function sourceDigest() {
  verifySources();
  const inputs = [
    ...assets,
    'scripts/package.mjs',
    'scripts/freefall-swift.sh',
    ...filesUnder('scripts/embedded'),
    'scripts/brain-runtime.py',
    ...filesUnder('scripts/brain-runtime'),
    ...filesUnder('vendor/python'),
    ...filesUnder('brain').filter((file) => file.endsWith('.py')),
    ...programs.flatMap(({ folder }) =>
      filesUnder(folder).filter((file) => /\.(swift|plist|entitlements)$/.test(file)),
    ),
  ];
  return sha(JSON.stringify(inputs.map((file) => [file, digest(file)])));
}

function nativeDigest() {
  const pins = appFiles()
    .filter((file) => !file.endsWith('/Contents/CodeResources'))
    .map((file) => {
      const installed = join(stage, file);
      return [file, lstatSync(installed).mode & 0o777, digest(installed)];
    });
  return sha(JSON.stringify([sourceDigest(), pins]));
}

// 仅上传本次构建的三个应用，保留回执供 --resume 使用。
function notarize() {
  const zip = join(dir, 'native.zip');
  const receipt = join(dir, 'submission.json');
  const auth = ['--keychain-profile', profile, '--output-format', 'json'];
  if (!resume) {
    const native = nativeDigest();
    run('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(stage, 'node'), zip]);
    const result = JSON.parse(capture('xcrun', ['notarytool', 'submit', zip, ...auth]));
    if (!result.id) throw new Error('公证请求未取得回执');
    writeFileSync(
      receipt,
      JSON.stringify({
        id: result.id,
        digest: sha(readFileSync(zip)),
        native,
      }),
    );
  }
  const { id, digest, native } = JSON.parse(readFileSync(receipt, 'utf8'));
  if (native !== nativeDigest()) throw new Error('原生文件已变更，请新建构建目录并重新签名公证');
  if (digest !== sha(readFileSync(zip))) throw new Error('公证输入与回执不符');
  console.log('正在等待 Apple 公证');
  const info = JSON.parse(capture('xcrun', ['notarytool', 'wait', id, ...auth]));
  if (info.status !== 'Accepted') throw new Error('Apple 公证未通过 ' + info.status);
  if (nativeDigest() !== native) throw new Error('公证期间代码或产物已变更，请重新构建');
  for (const name of applications) {
    const app = bundle(name);
    if (!existsSync(join(app, 'Contents/CodeResources'))) run('xcrun', ['stapler', 'staple', app]);
    run('xcrun', ['stapler', 'validate', app]);
    run('codesign', ['--verify', '--strict', '--deep', '--all-architectures', app]);
    run('spctl', ['--assess', '--type', 'execute', app]);
  }
}
try {
  const input = sourceDigest();
  if (!resume) {
    const signer = identity();
    run('/usr/bin/python3', [
      '-I',
      '-B',
      'scripts/brain-runtime.py',
      '--stage',
      join(stage, 'node'),
      '--identity',
      signer,
      '--cache',
      cache,
    ]);
    for (const program of programs) compile(program, signer);
    if (sourceDigest() !== input) throw new Error('构建期间输入文件已变更，请重新构建');
  }
  if (release) notarize();
  // 归档只包含明确声明的插件资源、签名应用与其公证票据。
  for (const file of assets) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    copyFileSync(file, join(stage, file));
  }
  if (sourceDigest() !== input) throw new Error('打包期间输入已变更，请重新构建');
  const entries = [...assets, ...appFiles()];
  const unpacked = entries.reduce((size, file) => size + lstatSync(join(stage, file)).size, 0);
  if (entries.length > 2048 || unpacked > 256 * 1024 * 1024) throw new Error('超过插件解包限制');
  const archive = join(dir, 'package.zip');
  rmSync(archive, { force: true });
  execFileSync('/usr/bin/zip', ['-X', '-q', archive, ...entries], {
    cwd: stage,
    env: { PATH: '/usr/bin:/bin' },
  });
  const data = readFileSync(archive);
  if (data.length > 128 * 1024 * 1024) throw new Error('包过大');
  mkdirSync('dist', { recursive: true });
  const dest = 'dist/' + manifest.id + '-' + manifest.version + '.olume';
  writeFileSync(dest, data);
  writeFileSync(dest + '.sha256', sha(data) + '  ' + dest.slice(5) + '\n');
  console.log(dest, data.length, sha(data));
} finally {
  if (!release) rmSync(dir, { recursive: true, force: true });
}
