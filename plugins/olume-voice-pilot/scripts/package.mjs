import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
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
const source = JSON.parse(readFileSync('vendor/freefall/SOURCE.json', 'utf8'));
const vendor = Object.keys(source.files)
  .sort()
  .map((name) => join('vendor/freefall', name));
const sha = (data) => createHash('sha256').update(data).digest('hex');
if (
  Object.entries(source.files).some(
    ([name, pin]) => sha(readFileSync(join('vendor/freefall', name))) !== pin.includedSha256,
  ) ||
  sha(readFileSync('vendor/freefall/LICENSE')) !== source.licenseSha256
)
  throw new Error('上游源码或许可与核验记录不一致');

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
  if (folder === 'native') sources.push(...vendor);
  const architectures = ['arm64', 'x86_64'];
  for (const arch of architectures) {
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
  run('codesign', ['--verify', '--strict', '--all-architectures', app]);
}

// 续传只能复用同一份原生源码和二进制文件，防止旧签名混入新版本。
function nativeDigest() {
  const hash = createHash('sha256').update(manifest.version);
  for (const { name, folder } of programs) {
    for (const file of readdirSync(folder)
      .filter((f) => /\.(swift|plist|entitlements)$/.test(f))
      .sort()) {
      hash.update(file).update(readFileSync(join(folder, file)));
    }
    hash.update(readFileSync(join(bundle(name), 'Contents/MacOS', name)));
  }
  return hash.update(JSON.stringify(source.files)).digest('hex');
}

// 公证只上传本次签名的两个应用。保留回执，中断后直接在原目录用 --resume 恢复。
function notarize() {
  const zip = join(dir, 'native.zip');
  const receipt = join(dir, 'submission.json');
  const auth = ['--keychain-profile', profile, '--output-format', 'json'];
  if (!resume) {
    run('/usr/bin/ditto', ['-c', '-k', '--keepParent', join(stage, 'node'), zip]);
    const result = JSON.parse(capture('xcrun', ['notarytool', 'submit', zip, ...auth]));
    if (!result.id) throw new Error('公证请求未取得回执');
    writeFileSync(
      receipt,
      JSON.stringify({ id: result.id, digest: sha(readFileSync(zip)), native: nativeDigest() }),
    );
  }
  const { id, digest, native } = JSON.parse(readFileSync(receipt, 'utf8'));
  if (native !== nativeDigest()) throw new Error('原生文件已变更，请新建构建目录并重新签名公证');
  if (digest !== sha(readFileSync(zip))) throw new Error('公证输入与回执不符');
  console.log('正在等待 Apple 公证');
  const info = JSON.parse(capture('xcrun', ['notarytool', 'wait', id, ...auth]));
  if (info.status !== 'Accepted') throw new Error('Apple 公证未通过 ' + info.status);
  for (const { name } of programs) {
    const app = bundle(name);
    if (!existsSync(join(app, 'Contents/CodeResources'))) run('xcrun', ['stapler', 'staple', app]);
    run('xcrun', ['stapler', 'validate', app]);
    run('codesign', ['--verify', '--strict', '--all-architectures', app]);
    run('spctl', ['--assess', '--type', 'execute', app]);
  }
}
try {
  if (!resume) {
    const signer = identity();
    for (const program of programs) compile(program, signer);
  }
  if (release) notarize();
  // 显式列出运行时文件，插件目录之外的客户端、依赖目录和开发工具都不会进包。
  const entries = [
    'ghost.json',
    'main.js',
    'main-view.html',
    'view.css',
    'view.js',
    'client.js',
    'node/service.cjs',
    'node/worker.cjs',
    'LICENSE',
    'NOTICE',
    'vendor/freefall/LICENSE',
    'vendor/freefall/SOURCE.json',
  ];
  for (const file of entries) {
    mkdirSync(dirname(join(stage, file)), { recursive: true });
    copyFileSync(file, join(stage, file));
  }
  for (const { name } of programs) {
    const prefix = 'node/' + name + '.app/Contents/';
    entries.push(prefix + 'Info.plist', prefix + '_CodeSignature/CodeResources', prefix + 'MacOS/' + name);
    if (release) entries.push(prefix + 'CodeResources');
  }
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
