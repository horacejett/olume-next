// Prepare signed OLUME desktop assets and channel manifests in a local release tree.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { sha256 } from '../../../../scripts/shared/oss.mjs';
import { artifactBaseName, isExplicitVersion, releaseScopeArgs } from './package-lib.mjs';

const product = 'olume-next-desktop';
const region = 'cn';
const platformKey = 'darwin-arm64';
const bundleName = 'OLUMENextCN.app';
const executableName = 'OLUMENextCN';
const channels = new Set(['release', 'beta', 'canary']);

export function requireVersion(version) {
  if (typeof version !== 'string' || version.length > 32 || !isExplicitVersion(version) || version === '0.0.0'
    || version.split('.').some(part => !Number.isSafeInteger(Number(part)) || String(Number(part)) !== part)) {
    throw new Error('需要有效的正式发行版本 x.y.z');
  }
  return version;
}

export function recordFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile()) throw new Error(`需要常规文件：${file}`);
  return stat;
}

function readJSON(file) {
  const stat = recordFile(file);
  if (stat.size > 1024 * 1024) throw new Error(`发行元数据过大：${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function directory(dir, create = false) {
  try {
    if (create) fs.mkdirSync(dir);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  if (!fs.lstatSync(dir).isDirectory()) throw new Error(`需要真实目录：${dir}`);
  return dir;
}

function validateBuildInfo(input, standalone = false) {
  const version = requireVersion(input?.version);
  if (input.schemaVersion !== 2 || input.product !== product || input.region !== region || input.platform !== 'darwin'
    || input.arch !== 'arm64' || input.platformKey !== platformKey || input.versionless !== false
    || input.signing?.mode !== 'developer-id+notarized' || !/^[0-9a-f]{40}$/.test(input.commitSha)
    || !Array.isArray(input.files) || input.files.length !== (standalone ? 1 : 2)) {
    throw new Error('只接受已公证、绑定源码提交的 OLUME 国内 macOS arm64 产物');
  }
  const basename = artifactBaseName({ region, version, versionless: false });
  const files = [
    ['installer', `${basename}-arm64.dmg`],
    ['hotfix', `${basename}-arm64-hotfix.zip`],
  ].slice(0, standalone ? 1 : 2).map(([role, name]) => {
    const asset = input.files.find(candidate => candidate?.role === role);
    if (asset?.name !== name || !/^[0-9a-f]{64}$/.test(asset.sha256)
      || !Number.isSafeInteger(asset.size) || asset.size <= 0) {
      throw new Error(`发行文件名、摘要或大小非法：${role}`);
    }
    return { role, name, sha256: asset.sha256, size: asset.size };
  });
  releaseScopeArgs(input);
  return { ...(input.fixScope === undefined ? {} : { fixScope: input.fixScope.trim() }),
    schemaVersion: 2, product, region, platform: 'darwin', arch: 'arm64', platformKey,
    versionless: false, version, signing: { mode: input.signing.mode }, commitSha: input.commitSha, files };
}

function verifyBytes(directoryPath, { name, sha256: expectedDigest, size }) {
  const file = path.join(directoryPath, name);
  if (recordFile(file).size !== size || sha256(file) !== expectedDigest) {
    throw new Error(`发行文件大小或 SHA-256 不一致：${name}`);
  }
  return file;
}

const run = (command, args) => execFileSync(command, args, { encoding: 'utf8' });

// 分开签名的单独 DMG 只交付镜像。热更发布仍必须提供完整双制品。
export async function verifyStandaloneDmg(buildInfo, teamId) {
  const info = validateBuildInfo(readJSON(buildInfo), true);
  const dmg = verifyBytes(path.dirname(buildInfo), info.files[0]);
  await verifyMacArtifacts({ info, dmg, teamId });
  return info.commitSha;
}

export async function verifyMacArtifacts({ info, dmg, zip, teamId }) {
  if (process.platform !== 'darwin') throw new Error('macOS 发行制品验证需要 macOS');
  if (!/^[A-Z0-9]{10}$/.test(teamId)) throw new Error('需要明确的 Apple Team ID');
  const { verifyFormalMacPackagedEndpoints } = await import('./formal-mac-endpoints.mjs');
  const requirement = `=anchor apple generic and certificate leaf[subject.OU] = "${teamId}"`
    + ' and certificate leaf[field.1.2.840.113635.100.6.1.13] exists';
  function verifySignature(file, deep) {
    run('/usr/bin/codesign', ['--verify', ...(deep ? ['--deep'] : []), '--strict', '-R', requirement, file]);
    // 单独分发时票据装订在 DMG，挂载的 App 仍校验完整签名与 Gatekeeper。
    if (!deep || zip) run('/usr/bin/xcrun', ['stapler', 'validate', file]);
  }
  function verifyBundle(app) {
    verifySignature(app, true);
    run('/usr/sbin/spctl', ['--assess', '--type', 'execute', app]);
    verifyFormalMacPackagedEndpoints(region, app);
    const contents = path.join(app, 'Contents');
    const version = run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path.join(contents, 'Info.plist')]).trim();
    const arch = run('/usr/bin/lipo', ['-archs', path.join(contents, 'MacOS', executableName)]).trim();
    const metadata = readJSON(path.join(contents, 'Resources', 'cindy-source.json'));
    const expectedArch = info.arch === 'x64' ? 'x86_64' : 'arm64';
    if (version !== info.version || arch !== expectedArch || metadata.sourceCommit !== info.commitSha) {
      throw new Error('DMG/热更 App 的版本、架构或源码提交与发行元数据不一致');
    }
    const executableDigest = sha256(path.join(contents, 'MacOS', executableName));
    return `${executableDigest}:${sha256(path.join(contents, '_CodeSignature', 'CodeResources'))}`;
  }
  verifySignature(dmg, false);
  run('/usr/sbin/spctl', ['--assess', '--type', 'open', '--context', 'context:primary-signature', dmg]);
  run('/usr/bin/hdiutil', ['verify', dmg]);
  if (zip) {
    const archivePaths = run('/usr/bin/unzip', ['-Z1', zip]).trimEnd().split('\n');
    if (!archivePaths.length || archivePaths.some(file => !file.startsWith(`${bundleName}/`)
      || file.split('/').some(part => part === '.' || part === '..') || /[\x00-\x1f\x7f\\]/.test(file))) {
      throw new Error('热更 ZIP 必须仅含预期的 App 目录');
    }
  }
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-desktop-artifacts-'));
  const mount = directory(path.join(temp, 'mounted'), true);
  let mounted = false;
  try {
    run('/usr/bin/hdiutil', ['attach', '-nobrowse', '-readonly', '-mountpoint', mount, dmg]);
    mounted = true;
    const dmgIdentity = verifyBundle(path.join(mount, bundleName));
    if (!zip) return;
    const expanded = directory(path.join(temp, 'expanded'), true);
    run('/usr/bin/ditto', ['-x', '-k', zip, expanded]);
    if (verifyBundle(path.join(expanded, bundleName)) !== dmgIdentity) {
      throw new Error('DMG 与热更 ZIP 的应用内容不一致');
    }
  } finally {
    if (mounted) run('/usr/bin/hdiutil', ['detach', mount]);
    fs.rmSync(temp, { force: true, recursive: true });
  }
}

// 单独分发的镜像在最终目录内核验临时副本。任一检查失败都不产生可交付文件。
export function deliverStandaloneDmg({ root, buildInfo, teamId, freeze, parity, fixScope }, verify = execFileSync) {
  const scope = releaseScopeArgs({ parity, fixScope });
  const info = validateBuildInfo(readJSON(buildInfo), true);
  if (info.fixScope !== undefined && info.fixScope !== fixScope?.trim()) {
    throw new Error('交付范围与打包时记录的修复范围不一致');
  }
  if (fixScope !== undefined) console.warn('仅交付指定修复，未按全模块追平验收', fixScope.trim());
  if (info.commitSha !== freeze) throw new Error('交付记录与冻结提交不一致');
  const [asset] = info.files;
  const output = directory(path.resolve(root));
  const temp = fs.mkdtempSync(path.join(output, '.dmg-'));
  try {
    const staged = path.join(temp, asset.name);
    const record = path.join(temp, 'build-info.json');
    fs.copyFileSync(path.join(path.dirname(buildInfo), asset.name), staged, fs.constants.COPYFILE_EXCL);
    fs.writeFileSync(record, JSON.stringify(info), { flag: 'wx' });
    verify(process.execPath, [
      path.resolve(import.meta.dirname, '../../../../scripts/check-upstream-integration.mjs'),
      '--delivery-dmg', record, '--team-id', teamId, '--freeze', freeze, '--online', '--release',
      ...scope,
    ], { stdio: 'inherit' });
    const target = path.join(output, asset.name);
    fs.linkSync(verifyBytes(temp, asset), target);
    return target;
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

function versionDirectory(root, version, create = false) {
  const desktop = directory(path.join(root, 'desktop'), create);
  return path.join(desktop, `${version}-${platformKey}`);
}

export async function stageDesktopRelease({ root, buildInfo, teamId }, verifyArtifacts = verifyMacArtifacts) {
  root = directory(path.resolve(root));
  const info = validateBuildInfo(readJSON(buildInfo));
  const input = path.dirname(path.resolve(buildInfo));
  const output = versionDirectory(root, info.version, true);
  const temporary = fs.mkdtempSync(path.join(path.dirname(output), '.stage-'));
  try {
    const [dmg, zip] = info.files.map(asset => {
      const file = path.join(temporary, asset.name);
      const source = path.join(input, asset.name);
      if (recordFile(source).size !== asset.size) throw new Error(`源文件大小不一致：${asset.name}`);
      fs.copyFileSync(source, file, fs.constants.COPYFILE_EXCL);
      return verifyBytes(temporary, asset);
    });
    await verifyArtifacts({ info, dmg, zip, teamId });
    fs.writeFileSync(path.join(temporary, 'build-info.json'), JSON.stringify(info, null, 2) + '\n');
    // The target directory contains assets, so rename cannot overwrite an existing staged release.
    fs.renameSync(temporary, output);
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
  return output;
}

export function activateDesktopRelease({ root, version, channel = 'release', expectCurrent, withdraw = false }) {
  root = directory(path.resolve(root));
  requireVersion(version);
  if (expectCurrent !== 'none') requireVersion(expectCurrent);
  if (!channels.has(channel)) throw new Error('未知更新通道');
  const filename = `manifest-${platformKey}${channel === 'release' ? '' : `-${channel}`}.json`;
  const manifestPath = path.join(root, filename);
  const lock = path.join(root, `.${filename}.lock`);
  fs.mkdirSync(lock);
  try {
    let active;
    let current;
    try {
      active = readJSON(manifestPath);
      current = requireVersion(active.app.version);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (expectCurrent !== (current ?? 'none')) throw new Error('更新通道已改变，未写入新清单');
    const currentParts = current?.split('.').map(Number) ?? [0, 0, 0];
    const differences = version.split('.').map((part, index) => Number(part) - currentParts[index]);
    const compare = differences.find(difference => difference !== 0) ?? 0;
    if (withdraw ? compare >= 0 : compare < 0) throw new Error('目标版本与推广或撤回方向不符');
    const staged = directory(versionDirectory(root, version));
    const info = validateBuildInfo(readJSON(path.join(staged, 'build-info.json')));
    if (info.version !== version) throw new Error('暂存目录与发行版本不一致');
    const manifest = { ...active, app: { version } };
    for (const asset of info.files) {
      verifyBytes(staged, asset);
      manifest.app[asset.role] = {
        file: `desktop/${path.basename(staged)}/${asset.name}`,
        sha256: asset.sha256,
        size: asset.size,
      };
    }
    const next = path.join(lock, 'next.json');
    fs.writeFileSync(next, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(next, manifestPath);
    return manifestPath;
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const { values } = parseArgs({ args, options: {
    root: { type: 'string' },
    'build-info': { type: 'string' },
    'team-id': { type: 'string' },
    version: { type: 'string' },
    channel: { type: 'string' },
    'expect-current': { type: 'string' },
    freeze: { type: 'string' },
    'require-parity': { type: 'boolean' },
    'fix-scope': { type: 'string' },
  } });
  if (!values.root) throw new Error('需要 --root 指定独立本地发行目录');
  if (command === 'deliver-dmg' && values['build-info'] && values['team-id'] && values.freeze) {
    console.log(deliverStandaloneDmg({ root: values.root, buildInfo: values['build-info'], teamId: values['team-id'],
      freeze: values.freeze, parity: values['require-parity'], fixScope: values['fix-scope'] }));
  } else if (command === 'stage' && values['build-info'] && values['team-id']) {
    console.log(await stageDesktopRelease({ root: values.root, buildInfo: values['build-info'], teamId: values['team-id'] }));
  } else if ((command === 'promote' || command === 'withdraw') && values.version && values['expect-current']) {
    console.log(activateDesktopRelease({ root: values.root, version: values.version, channel: values.channel,
      expectCurrent: values['expect-current'], withdraw: command === 'withdraw' }));
  } else {
    throw new Error('使用 deliver-dmg --build-info --team-id --freeze、stage --build-info --team-id 或 promote/withdraw --version --expect-current');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
