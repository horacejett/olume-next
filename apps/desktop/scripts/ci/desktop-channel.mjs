// 正式本地交付通过后，按平台准备自主下载的增量文件。部署时先上传安装包及公告，
// 再切换该平台的索引和清单。其他平台、历史公告和老版本安装包保留在服务器上。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import semver from 'semver';
import { z } from 'zod';
import { sha256File } from '../../../../tools/shared/verify-sha256.mjs';
import { packagedAppName } from './lib.mjs';
import { recordFile, requireVersion, verifyMacArtifacts } from './local-desktop-release.mjs';
import { artifactBaseName, PLATFORM_ARCHS, releaseScopeArgs } from './package-lib.mjs';

// 对齐 releaseNotesService 的读取预算和 releaseNotesContent 的 v2 主题格式。
const maxMetadataBytes = 8 * 1024 * 1024;
const text = z.string().regex(/\S/);
const noticeSchema = z.object({
  version: z.string(),
  date: z.iso.date(),
  intro: text,
  topics: z.array(z.object({ title: text, text })).min(1),
});

function readJSON(file) {
  if (recordFile(file).size > maxMetadataBytes) throw new Error(`发行元数据过大：${file}`);
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function readReleaseNotice(file, version) {
  const notes = noticeSchema.safeParse(readJSON(file));
  if (!notes.success || notes.data.version !== version) throw new Error('公告格式无效或与安装包版本不一致');
  return notes.data;
}

function writeJSON(file, value) {
  const content = JSON.stringify(value, null, 2) + '\n';
  if (Buffer.byteLength(content) > maxMetadataBytes) throw new Error('发行元数据超出桌面读取上限');
  fs.writeFileSync(file, content, { flag: 'wx' });
}

function validDigest(asset) {
  return Number.isSafeInteger(asset?.size) && asset.size > 0
    && typeof asset.sha256 === 'string' && /^[a-f0-9]{64}$/.test(asset.sha256);
}

function selectInstaller(info, { teamId, windowsThumbprint }) {
  requireVersion(info?.version);
  const { platform, arch, signing, files } = info;
  if (info.schemaVersion !== 2 || info.product !== 'olume-next-desktop' || info.region !== 'cn'
    || info.versionless !== false || typeof info.commitSha !== 'string' || !/^[a-f0-9]{40}$/.test(info.commitSha)
    || !['darwin', 'win32'].includes(platform) || !['arm64', 'x64'].includes(arch)
    || info.platformKey !== `${platform}-${arch}`) {
    throw new Error('需要绑定源码提交与目标平台的 OLUME 国内正式构建记录');
  }
  releaseScopeArgs(info);
  const mac = platform === 'darwin';
  if (mac) {
    if (signing?.mode !== 'developer-id+notarized' || !/^[A-Z0-9]{10}$/.test(teamId)) {
      throw new Error('macOS 需要已签名公证的 DMG 和 --team-id');
    }
  } else {
    if (signing?.installerSigned !== true || signing.internalExesSigned !== true) {
      throw new Error('Windows 安装器和包内程序均须签名');
    }
    if (!/^[a-f0-9]{40}$/i.test(windowsThumbprint)) throw new Error('Windows 需要 --windows-thumbprint 指定发行证书指纹');
  }

  // package-desktop 的版本化构建还会登记 hotfix，独立交付可只有 installer。
  const base = artifactBaseName(info);
  const name = mac ? `${base}-${arch}.dmg` : `${base}-Setup.exe`;
  const installers = Array.isArray(files) ? files.filter(asset => asset?.role === 'installer') : [];
  const [installer] = installers;
  if (installers.length !== 1 || installer.name !== name || !validDigest(installer)) {
    throw new Error(`需要唯一的安装包、大小与 SHA-256：${name}`);
  }
  return installer;
}

function installerFile(version, platformKey) {
  const extension = platformKey.startsWith('darwin-') ? 'dmg' : 'exe';
  const id = `${version}-${platformKey}`;
  return `desktop/${id}/olume-next-${id}.${extension}`;
}

function nextIndex(history, platformKey, version) {
  if (history === undefined) return [version];
  const manifest = readJSON(path.join(history, `manifest-${platformKey}.json`));
  const current = requireVersion(manifest?.app?.version);
  const { installer } = manifest.app;
  if (manifest.platformKey !== platformKey || !validDigest(installer) || installer.file !== installerFile(current, platformKey)) {
    throw new Error('历史清单与目标平台不符');
  }
  const versions = readJSON(path.join(history, 'notice', platformKey, 'index.json'));
  if (!Array.isArray(versions) || versions.at(-1) !== current) throw new Error('历史公告索引与清单版本不一致');
  versions.push(version);
  for (const [i, entry] of versions.entries()) {
    requireVersion(entry);
    if (i && !semver.gt(entry, versions[i - 1])) throw new Error('公告版本必须从旧到新追加，不得覆盖或降级');
  }
  return versions;
}

async function verifyInstaller(file, info, { teamId, windowsThumbprint }) {
  if (info.platform === 'darwin') return verifyMacArtifacts({ info, dmg: file, teamId });
  // NSIS 引导程序本身的 PE 架构不能证明内含应用的架构。只开放已接通的正式打包目标。
  if (!PLATFORM_ARCHS.win32.includes(info.arch)) throw new Error(`当前 Windows 打包入口不支持 ${info.arch}`);
  if (process.platform !== 'win32') throw new Error('请在 Windows 上核验 Authenticode 签名后暂存安装包');
  // 只向 PowerShell 传静态命令，路径用环境变量作为字面量读取。
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const identity = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command', [
    "$ErrorActionPreference = 'Stop'",
    '$sig = Get-AuthenticodeSignature -LiteralPath $env:OLUME_INSTALLER',
    '$meta = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($env:OLUME_INSTALLER)',
    "if ($sig.Status -eq 'Valid') { $sig.SignerCertificate.Thumbprint; $meta.ProductName; $meta.ProductVersion }",
  ].join('\n')], { env: { ...process.env, OLUME_INSTALLER: file }, encoding: 'utf8' }).trim();
  if (identity.replaceAll('\r\n', '\n') !== [windowsThumbprint.toUpperCase(), packagedAppName(info.region), info.version].join('\n')) {
    throw new Error('Windows 安装器签名无效或发行证书、产品、版本不符');
  }
}

export async function stageDesktopChannel(options, verify = verifyInstaller) {
  const { buildInfo, installer, history, notice, root } = options;
  const info = readJSON(buildInfo);
  const { name, size, sha256 } = selectInstaller(info, options);
  const { version, platformKey } = info;
  const notes = readReleaseNotice(notice, version);
  const index = nextIndex(history, platformKey, version);
  const source = installer ?? path.join(path.dirname(buildInfo), name);
  if (recordFile(source).size !== size) throw new Error('安装包大小与构建记录不符');
  const output = path.resolve(root);
  if (fs.lstatSync(output, { throwIfNoEntry: false })) throw new Error('请用全新的暂存目录，禁止覆盖已有发行内容');
  const temporary = fs.mkdtempSync(path.join(path.dirname(output), '.desktop-channel-'));
  try {
    const file = installerFile(version, platformKey);
    const target = path.join(temporary, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    if (recordFile(target).size !== size || sha256File(target) !== sha256) throw new Error('安装包大小或 SHA-256 与构建记录不符');
    await verify(target, info, options);

    const notices = path.join(temporary, 'notice', platformKey);
    fs.mkdirSync(notices, { recursive: true });
    writeJSON(path.join(notices, `${version}.json`), notes);
    writeJSON(path.join(notices, 'index.json'), index);
    writeJSON(path.join(temporary, `manifest-${platformKey}.json`), {
      platformKey, app: { version, installer: { file, size, sha256 } },
    });
    fs.renameSync(temporary, output);
    return output;
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  const string = { type: 'string' };
  const { values } = parseArgs({ args, options: {
    root: string, 'build-info': string, notice: string, installer: string,
    'team-id': string, 'windows-thumbprint': string, history: string,
  } });
  if (command !== 'stage' || !values.root || !values['build-info'] || !values.notice || values.history === '') {
    throw new Error('用法：stage --root 新目录 --build-info 构建记录 --notice 公告 (--team-id 团队标识 | --windows-thumbprint 证书指纹) [--installer 安装包] [--history 上期清单与索引根目录]');
  }
  const output = await stageDesktopChannel({
    root: values.root, buildInfo: values['build-info'], installer: values.installer, notice: values.notice,
    teamId: values['team-id'], windowsThumbprint: values['windows-thumbprint'], history: values.history,
  });
  process.stdout.write(output + '\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
