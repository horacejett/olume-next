// 安装包与公告使用同一份签名构建记录。仅 --publish 会写入专用静态目录。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import semver from 'semver';
import { readReleaseNotice, stageDesktopChannel } from './desktop-channel.mjs';
import { writeDownloadPage } from './desktop-channel-page.mjs';
import { sha256File } from '../../../../tools/shared/verify-sha256.mjs';

const base = 'https://c.olume.cn/desktop-updates/';
const ossBase = 'https://olume-update.oss-cn-shenzhen.aliyuncs.com/olume-next/';
const host = 'olume-admin@c.olume.cn';
const source = fileURLToPath(new URL('../../../../docs/olume/releases/', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = data => createHash('sha256').update(data).digest('hex');

async function metadata(name) {
  const res = await fetch(base + name, { redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) });
  if (res.status === 404) return null;
  if (!res.ok || !res.headers.get('content-type')?.startsWith('application/json')) {
    throw new Error(`读取通道失败 ${name} (HTTP ${res.status})`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export async function prepareChannel(values, {fetchMetadata = metadata, releaseDir = source, verify} = {}) {
  const buildInfo = path.resolve(values['build-info']);
  const { platformKey: key, version } = read(buildInfo);
  if (!/^(win32|darwin)-(x64|arm64)$/.test(key) || !/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error('构建记录中的平台或版本无效');
  }
  const platform = path.join(releaseDir, key);
  const notice = path.join(platform, version + '.json');
  const dir = path.resolve(values.root);
  fs.mkdirSync(dir, {mode: 0o700});
  const root = path.join(dir, 'public');
  const index = `notice/${key}/index.json`;
  const manifest = `manifest-${key}.json`;
  const [previous, previousIndex] = await Promise.all([fetchMetadata(manifest), fetchMetadata(index)]);
  if (!!previous !== !!previousIndex) throw new Error('线上清单与日志索引不一致');
  let history;
  if (previous) {
    history = path.join(dir, 'history');
    fs.mkdirSync(path.dirname(path.join(history, index)), {recursive: true});
    fs.writeFileSync(path.join(history, manifest), previous);
    fs.writeFileSync(path.join(history, index), previousIndex);
  }
  await stageDesktopChannel({root, buildInfo, notice, history, teamId: values['team-id'],
    windowsThumbprint: values['windows-thumbprint']}, verify);
  const record = read(path.join(root, manifest));
  const versions = read(path.join(root, index));
  // 首发时补上此前仅以安装包交付的同平台日志，无须发布旧版安装包。
  if (!previous) {
    const earlier = fs.readdirSync(platform).filter(file => /^\d+\.\d+\.\d+\.json$/.test(file))
      .map(file => file.slice(0, -5)).filter(v => semver.lt(v, version)).sort(semver.compare);
    for (const old of earlier) {
      const notes = readReleaseNotice(path.join(platform, old + '.json'), old);
      fs.writeFileSync(path.join(root, 'notice', key, old + '.json'), JSON.stringify(notes, null, 2) + '\n', {flag:'wx'});
    }
    versions.unshift(...earlier);
    fs.writeFileSync(path.join(root, index), JSON.stringify(versions, null, 2) + '\n');
  }
  const earlierNotes = versions.slice(0, -1).reverse().map(v => readReleaseNotice(path.join(platform, v + '.json'), v));
  writeDownloadPage(root, record, read(path.join(root, 'notice', key, version + '.json')), earlierNotes);
  const files = fs.readdirSync(root, { recursive: true }).filter(file => fs.statSync(path.join(root, file)).isFile())
    .map(file => file.split(path.sep).join('/'));
  const hashes = files.map(file => [file, sha256File(path.join(root, file))]);
  fs.writeFileSync(path.join(root, 'SHA256SUMS'), hashes.map(([file, digest]) => digest + '  ' + file + '\n').join(''));
  return { root, key, hashes, previous: previous ? sha(previous) : 'none' };
}

function isInstaller(file) {
  const match = /^desktop\/(\d+\.\d+\.\d+-(darwin|win32)-(?:arm64|x64))\/olume-next-\1\.(dmg|exe)$/.exec(file);
  return !!match && match[2] === (match[3] === 'dmg' ? 'darwin' : 'win32');
}

// 几百 MB 的安装包上传期间，先前读取清单的连接可能已失效。只重试断开的
// GET，不重复 SSH 提交，也不重试状态码、摘要或证书不匹配的情况。
export async function verifyPublicFiles(hashes, request = fetch, storage = 'local') {
  for (const [file, expected] of hashes) {
    const signal = AbortSignal.timeout(30 * 60_000);
    const viaOss = storage === 'oss' && isInstaller(file);
    for (let attempt = 0; ; attempt++) {
      try {
        const options = { redirect: 'error', cache: 'no-store', signal };
        let response = await request(base + file, viaOss ? { ...options, redirect: 'manual' } : options);
        if (viaOss) {
          const location = response.headers.get('location');
          await response.body?.cancel();
          // 直接匹配原始前缀，避免 URL 解析器消除显式端口、点段或反斜线。
          if (![301, 302, 303, 307, 308].includes(response.status) ||
            !location?.startsWith(ossBase + file + '?') || /[\s#\\]/.test(location)) {
            throw new Error('安装包下载地址不符');
          }
          response = await request(location, options);
        }
        if (response.status !== 200) throw new Error('公网回读失败 ' + file);
        const hash = createHash('sha256');
        for await (const chunk of response.body) hash.update(chunk);
        if (hash.digest('hex') !== expected) throw new Error('公网内容校验失败 ' + file);
        console.log('SHA-256 OK', file);
        break;
      } catch (error) {
        const code = error.cause?.code ?? error.code;
        if (attempt || !['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE'].includes(code)) {
          // 网络错误及流读取错误可能携带完整签名地址，不输出原异常或 cause。
          if (viaOss) throw new Error('OSS 公网回读或校验失败 ' + file);
          throw error;
        }
        console.warn('下载连接中断，重新读取', file);
      }
    }
  }
}

async function publish(channel, identity) {
  const { root, key, hashes, previous } = channel;
  const args = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ServerAliveInterval=30'];
  if (identity) args.push('-o', 'IdentitiesOnly=yes', '-i', path.resolve(identity));
  const remote = (cmd, input) => execFileSync('ssh', [...args, host, cmd], {input, encoding: 'utf8'});
  const stage = remote('umask 077 && mktemp -d /home/olume-admin/desktop-release.XXXXXXXXXX').trim();
  if (!/^\/home\/olume-admin\/desktop-release\.[a-zA-Z0-9]{10}$/.test(stage)) throw new Error('无效远程暂存路径');
  console.log('暂存', stage);
  execFileSync('scp', [...args, '-r', 'public', host + ':' + stage + '/'], {cwd: path.dirname(root), stdio: 'inherit'});
  const install = fs.readFileSync(new URL('./desktop-channel-install.sh', import.meta.url));
  const installed = remote(`bash -s -- ${stage} ${key} ${previous}`, install);
  const storage = /^storage=(oss|local)$/m.exec(installed)?.[1];
  if (!storage) throw new Error('无法确认远端下载源');
  console.log(installed);
  await verifyPublicFiles(hashes, fetch, storage);
  remote(`rm -r -- ${stage}/public && rmdir -- ${stage}`);
  console.log(base + key + '.html');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const str = {type: 'string'};
  const {values} = parseArgs({options:{'build-info':str,root:str,'team-id':str,
    'windows-thumbprint':str,identity:str,publish:{type:'boolean'}}});
  if (!values.root || !values['build-info']) throw new Error('需要 --root <新暂存目录> 和 --build-info <签名构建记录>');
  const channel = await prepareChannel(values);
  console.log('已验证', channel.key, channel.root);
  if (values.publish) await publish(channel, values.identity);
}
