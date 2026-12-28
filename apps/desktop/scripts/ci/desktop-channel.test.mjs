// unit · stageDesktopChannel 产出供客户端下载的四个文件。旧双制品发布用例未覆盖
// 独立公告与分平台增量。最小失败输入为另一平台清单、同版本覆盖或一字节变更。
// 真实临时文件树，仅替换 Apple 和 Windows 系统签名检查，不启动安装包。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { sha256Hex } from '../../../../tools/shared/verify-sha256.mjs';
import { buildBuildInfo } from './package-lib.mjs';
import { prepareChannel, verifyPublicFiles } from './publish-desktop-channel.mjs';
import { stageDesktopChannel } from './desktop-channel.mjs';

const read = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const save = (file, data) => fs.writeFileSync(file, JSON.stringify(data));
const verified = async () => {};

function fixture(platformKey = 'darwin-arm64', version = '0.0.10') {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-channel-'));
  onTestFinished(() => fs.rmSync(work, { recursive: true, force: true }));
  const [platform, arch] = platformKey.split('-');
  const mac = platform === 'darwin';
  const name = `olume-next-${version}-${mac ? arch + '.dmg' : 'Setup.exe'}`;
  const bytes = Buffer.from('installer');
  const asset = { name, role: 'installer', size: bytes.length, sha256: sha256Hex(bytes) };
  const info = buildBuildInfo({
    version, region: 'cn', versionless: false, platform, arch, commitSha: '1'.repeat(40),
    files: [asset], fixScope: '内部记录',
    signing: mac ? { mode: 'developer-id+notarized' } : { installerSigned: true, internalExesSigned: true },
  });
  const input = path.join(work, name);
  const root = path.join(work, 'staged');
  const buildInfo = path.join(work, 'build-info.json');
  const notice = path.join(work, 'notice.json');
  const notes = { version, date: '2026-12-27', intro: '可自主下载新版。', topics: [{ title: '更新', text: '查看更新内容。' }] };
  fs.writeFileSync(input, bytes);
  save(buildInfo, info);
  save(notice, notes);
  const options = { root, buildInfo, notice, teamId: 'ABC1234567', windowsThumbprint: 'a'.repeat(40) };
  return { work, input, root, info, options, notes, manifest: path.join(root, `manifest-${platformKey}.json`),
    notices: path.join(root, 'notice', platformKey) };
}

test('单个 Mac 镜像与公告一起暂存，公开树只含下载所需字段和文件，原包保持不变', async () => {
  const { input, root, info, options, notes, manifest, notices } = fixture();
  const installer = path.join(path.dirname(input), '交付副本.dmg');
  fs.renameSync(input, installer);
  save(options.notice, { ...notes, internal: '内部', topics: [{ ...notes.topics[0], internal: '内部' }] });
  await stageDesktopChannel({ ...options, installer }, verified);
  // 公开清单使用 URL 路径，与宿主系统分隔符无关。
  const file = 'desktop/0.0.10-darwin-arm64/olume-next-0.0.10-darwin-arm64.dmg';
  const [{ size, sha256 }] = info.files;
  expect(read(manifest)).toEqual({ platformKey: info.platformKey, app: { version: info.version, installer: { file, size, sha256 } } });
  expect(read(path.join(notices, 'index.json'))).toEqual([info.version]);
  expect(read(path.join(notices, '0.0.10.json'))).toEqual(notes);
  expect(fs.readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())).toHaveLength(4);
  fs.writeFileSync(installer, 'replaced');
  expect(fs.readFileSync(path.join(root, file), 'utf8')).toBe('installer');
});

test.each([
  ['win32-x64', 'olume-next-0.0.10-hotfix.zip', 'desktop/0.0.10-win32-x64/olume-next-0.0.10-win32-x64.exe'],
  ['darwin-arm64', 'olume-next-0.0.10-arm64-hotfix.zip', 'desktop/0.0.10-darwin-arm64/olume-next-0.0.10-darwin-arm64.dmg'],
])('%s 双制品仅取安装包，索引从 9 追加到 10，无须读取热更 ZIP 和旧安装包', async (platformKey, hotfix, file) => {
  const previous = fixture(platformKey, '0.0.9');
  await stageDesktopChannel(previous.options, verified);
  fs.rmSync(path.join(previous.root, 'desktop'), { recursive: true });
  fs.unlinkSync(path.join(previous.notices, '0.0.9.json'));
  const { root, info, options, manifest, notices } = fixture(platformKey);
  info.files.push({ ...info.files[0], role: 'hotfix', name: hotfix });
  save(options.buildInfo, info);
  await stageDesktopChannel({ ...options, history: previous.root }, verified);
  const { app } = read(manifest);
  expect(app.installer.file).toBe(file);
  expect(fs.readFileSync(path.join(root, app.installer.file), 'utf8')).toBe('installer');
  expect(app.hotfix).toBeUndefined();
  expect(read(path.join(notices, 'index.json'))).toEqual(['0.0.9', '0.0.10']);
  expect(read(path.join(previous.notices, 'index.json'))).toEqual(['0.0.9']);
});

test('不能覆盖其他平台，拒绝跨平台历史、过期索引和同版本重发', async () => {
  const previous = fixture('darwin-x64');
  await stageDesktopChannel(previous.options, verified);
  const { options } = fixture('win32-x64');
  await expect(stageDesktopChannel({ ...options, root: previous.root }, verified)).rejects.toThrow(/禁止覆盖/);
  const next = fixture('darwin-x64');
  const advance = () => stageDesktopChannel({ ...next.options, history: previous.root }, verified);
  await expect(advance()).rejects.toThrow(/覆盖或降级/);
  save(path.join(previous.notices, 'index.json'), ['0.0.9']);
  await expect(advance()).rejects.toThrow(/索引与清单/);
  save(previous.manifest, { ...read(previous.manifest), platformKey: 'win32-x64' });
  await expect(advance()).rejects.toThrow(/历史清单/);
  expect(fs.existsSync(next.root)).toBe(false);
});

test('未签名、架构标错、重复安装包或公告不可展示时拒绝生成清单', async () => {
  const { root, info, options, notes } = fixture('win32-x64');
  for (const [overrides, reason] of [
    [{ signing: { installerSigned: true, internalExesSigned: false } }, /均须签名/],
    [{ platformKey: 'win32-arm64' }, /目标平台/],
    [{ files: [...info.files, ...info.files] }, /唯一的安装包/],
  ]) {
    save(options.buildInfo, { ...info, ...overrides });
    await expect(stageDesktopChannel(options, verified)).rejects.toThrow(reason);
  }
  save(options.buildInfo, info);
  for (const changes of [{ version: '0.0.9' }, { date: '2026-02-29' }, { topics: [{ title: '更新', text: ' ' }] }]) {
    save(options.notice, { ...notes, ...changes });
    await expect(stageDesktopChannel(options, verified)).rejects.toThrow(/公告/);
  }
  expect(fs.existsSync(root)).toBe(false);
});

test('签名校验失败或安装包等长替换时清理整个暂存树', async () => {
  const { work, input, options } = fixture();
  const original = fs.readdirSync(work);
  await expect(stageDesktopChannel(options, async () => { throw new Error('签名失败'); })).rejects.toThrow(/签名失败/);
  expect(fs.readdirSync(work)).toEqual(original);
  fs.writeFileSync(input, 'installeR');
  await expect(stageDesktopChannel(options, verified)).rejects.toThrow(/SHA-256/);
  expect(fs.readdirSync(work)).toEqual(original);
});

function publication(platformKey, version) {
  const { work, root, options, notes } = fixture(platformKey, version);
  const platform = path.join(work, platformKey);
  fs.mkdirSync(platform);
  save(path.join(platform, version + '.json'), notes);
  return {
    platform, notes,
    prepare: fetchMetadata => prepareChannel({
      root, 'build-info': options.buildInfo, 'team-id': options.teamId, 'windows-thumbprint': options.windowsThumbprint,
    }, { releaseDir: work, fetchMetadata, verify: verified }),
  };
}

test.each([['darwin-arm64', 'Mac', 'dmg'], ['win32-x64', 'Windows', 'exe']])(
  '首发只读取 %s，公告与下载页过滤内部字段、转义内容并绑定同一安装包',
  async (key, osName, extension) => {
    const { platform, notes, prepare } = publication(key, '0.0.10');
    save(path.join(platform, '0.0.9.json'), {
      ...notes, version: '0.0.9', internal: '未公开', topics: [{ title: 'A & B', text: '<script>test</script>' }],
    });
    save(path.join(platform, '0.0.11.json'), { ...notes, version: '0.0.11' });
    const requested = [];
    const { root, hashes, previous } = await prepare(async name => { requested.push(name); return null; });
    expect(requested).toEqual(['manifest-' + key + '.json', 'notice/' + key + '/index.json']);
    expect(previous).toBe('none');
    const notice = path.join(root, 'notice', key);
    expect(read(path.join(notice, 'index.json'))).toEqual(['0.0.9', '0.0.10']);
    expect(read(path.join(notice, '0.0.9.json')).internal).toBeUndefined();
    const { app } = read(path.join(root, 'manifest-' + key + '.json'));
    const html = fs.readFileSync(path.join(root, key + '.html'), 'utf8');
    expect(html).toContain('下载 ' + osName + ' 版');
    expect(html).toContain('href="' + app.installer.file + '"');
    expect(html).toContain(app.installer.sha256);
    expect(app.installer.file.endsWith('.' + extension)).toBe(true);
    expect(html).toContain('&lt;script&gt;');
    expect(html).not.toMatch(/<script|未公开|0\.0\.11/);
    expect(hashes).toHaveLength(6);
    for (const [name, digest] of hashes) {
      expect(sha256Hex(fs.readFileSync(path.join(root, name)))).toBe(digest);
    }
  },
);

test('已有通道只追加新版，保存旧清单摘要用于检测并发发布，拒绝不完整的线上状态', async () => {
  const key = 'win32-x64';
  const prior = publication(key, '0.0.8');
  const previous = await prior.prepare(async () => null);
  const current = publication(key, '0.0.10');
  save(path.join(current.platform, '0.0.8.json'), prior.notes);
  const fromServer = file => fs.readFileSync(path.join(previous.root, file));
  const result = await current.prepare(fromServer);
  expect(result.previous).toBe(sha256Hex(fromServer('manifest-' + key + '.json')));
  expect(read(path.join(result.root, 'notice', key, 'index.json'))).toEqual(['0.0.8', '0.0.10']);
  expect(result.hashes).toHaveLength(5);
  expect(result.hashes.some(([file]) => file.includes('0.0.8'))).toBe(false);
  const next = publication(key, '0.0.11');
  await expect(next.prepare(name => name.startsWith('manifest-') ? fromServer(name) : null)).rejects.toThrow(/不一致/);
});

test('公网回读重试只覆盖断开的 GET，清空部分摘要，状态码与内容异常不重试', async () => {
  const hashes = [['darwin-arm64.html', sha256Hex(Buffer.from('complete'))]];
  const broken = new TypeError('fetch failed', { cause: { code: 'UND_ERR_SOCKET' } });
  let calls = 0;
  await verifyPublicFiles(hashes, async (url, options) => {
    expect(url).toBe('https://c.olume.cn/desktop-updates/darwin-arm64.html');
    expect(options.redirect).toBe('error');
    if (++calls === 1) return {
      status: 200, body: (async function* () { yield Buffer.from('partial'); throw broken; })(),
    };
    return new Response('complete');
  });
  expect(calls).toBe(2);
  calls = 0;
  await expect(verifyPublicFiles(hashes, async () => { calls++; throw broken; })).rejects.toBe(broken);
  expect(calls).toBe(2);
  for (const response of [new Response('corrupt'), new Response(null, { status: 404 })]) {
    calls = 0;
    await expect(verifyPublicFiles(hashes, async () => { calls++; return response; })).rejects.toThrow(/公网/);
    expect(calls).toBe(1);
  }
});

const macFile = 'desktop/0.0.10-darwin-arm64/olume-next-0.0.10-darwin-arm64.dmg';
const winFile = 'desktop/0.0.10-win32-x64/olume-next-0.0.10-win32-x64.exe';
const oss = 'https://olume-update.oss-cn-shenzhen.aliyuncs.com/olume-next/';
const signature = '?x-oss-signature=private-sample';
const redirect = location => new Response(null, { status: 302, headers: { location } });

test.each([macFile, winFile])('安装包只可重定向一次到同路径的私有 OSS，断流重新取签名并从头校验 %s', async file => {
  let calls = 0;
  const hashes = [[file, sha256Hex(Buffer.from('complete'))]];
  await verifyPublicFiles(hashes, async (url, { redirect: mode }) => {
    calls++;
    if (calls % 2) {
      expect(mode).toBe('manual');
      expect(url).toBe('https://c.olume.cn/desktop-updates/' + file);
      return redirect(oss + file + signature + calls);
    }
    expect(mode).toBe('error');
    expect(url).toBe(oss + file + signature + (calls - 1));
    if (calls === 2) return {
      status: 200, body: (async function* () {
        yield Buffer.from('partial');
        throw Object.assign(new Error(url), { code: 'ECONNRESET' });
      })(),
    };
    return new Response('complete');
  }, 'oss');
  expect(calls).toBe(4);
  await verifyPublicFiles(hashes, async () => new Response('complete'), 'local');
  await expect(verifyPublicFiles(hashes, async () => new Response('complete'), 'oss')).rejects.toThrow(/公网/);
});

test('拒绝公告跳转、错文件、错主机、路径归一化、显式端口和模式切换，不请求目标', async () => {
  const invalid = [
    oss.replace('https:', 'http:') + macFile, oss.replace('.com/', '.com.evil.test/') + macFile,
    oss.replace('.com/', '.com:443/') + macFile, oss.replace('https://', 'https://user@') + macFile,
    oss + winFile, oss + 'other/../' + macFile, oss + macFile + '#fragment',
  ];
  for (const [file, url, storage] of [
    ...invalid.map(url => [macFile, url, 'oss']),
    ['manifest-darwin-arm64.json', oss + 'manifest-darwin-arm64.json', 'oss'],
    ['notice/darwin-arm64/index.json', oss + 'notice/darwin-arm64/index.json', 'oss'],
    [macFile, oss + macFile, 'local'],
  ]) {
    let calls = 0;
    await expect(verifyPublicFiles([[file, 'bad']], async () => {
      calls++;
      return redirect(url + signature);
    }, storage)).rejects.toThrow(/公网/);
    expect(calls).toBe(1);
  }
});

test('OSS 二次跳转、内容不符或网络失败均拒绝发布验收，异常不包含签名地址', async () => {
  for (const fail of [
    () => redirect(oss + macFile + signature), () => new Response('corrupt'),
    url => { throw new Error('request failed: ' + url); },
    url => ({ status: 200, body: (async function* () { yield Buffer.from('partial'); throw new Error(url); })() }),
  ]) {
    let calls = 0;
    const error = await verifyPublicFiles([[macFile, sha256Hex(Buffer.from('good'))]], async url =>
      ++calls === 1 ? redirect(oss + macFile + signature) : fail(url), 'oss').catch(error => error);
    expect(calls).toBe(2);
    expect(error).toBeInstanceOf(Error);
    expect(error.stack).not.toContain('private-sample');
    expect(error.cause).toBeUndefined();
  }
});

// 在临时目录执行原安装脚本。只替换服务器绝对路径、运维权限、上传与下载探测命令。
test.skipIf(process.platform === 'win32').each([
  'local', 'oss', 'oss-windows', 'upload-failed', 'signer-down', 'mode-changed', 'rollback', 'digest-missing', 'digest-duplicate',
])(
  '发行脚本先验证本地包和私有对象，再切换本平台静态清单 %s', async mode => {
    const key = mode === 'oss-windows' ? 'win32-x64' : 'darwin-arm64';
    const file = mode === 'oss-windows' ? winFile : macFile;
    const { root } = await publication(key, '0.0.10').prepare(async () => null);
    const home = path.dirname(root);
    const stage = path.join(home, 'desktop-release.1234567890');
    fs.mkdirSync(stage);
    fs.renameSync(root, path.join(stage, 'public'));
    const publicDir = path.join(home, 'updates/public');
    fs.mkdirSync(publicDir, { recursive: true });
    const manifest = path.join(publicDir, 'manifest-' + key + '.json');
    const page = path.join(publicDir, key + '.html');
    if (mode === 'rollback') fs.writeFileSync(page, 'previous');
    if (mode !== 'local') fs.writeFileSync(path.join(home, 'enabled'), '');
    if (mode.startsWith('digest-')) {
      const sums = path.join(stage, 'public/SHA256SUMS');
      const lines = fs.readFileSync(sums, 'utf8').trimEnd().split('\n');
      const installer = lines.splice(lines.findIndex(line => line.endsWith(file)), 1)[0];
      if (mode === 'digest-duplicate') lines.push(installer, installer);
      fs.writeFileSync(sums, lines.join('\n') + '\n');
    }
    const script = fs.readFileSync(new URL('./desktop-channel-install.sh', import.meta.url), 'utf8')
      .replace('/home/olume-admin/', '$HOME/')
      .replace('/srv/olume-desktop-updates', '$HOME/updates')
      .replace('/etc/olume-desktop-oss/enabled', '$HOME/enabled')
      .replace('/opt/olume-runtime/node-v22.22.3-linux-x64/bin/node', 'upload_stub');
    const stubs = `
flock() { :; }
sudo() {
  shift
  if [[ $2 == -T ]]; then
    command "$1" "$3" "$4"
    if [[ $MODE == rollback && $4 == "$HOME/updates/public/$KEY.html" && -f "$HOME/enabled" ]]; then
      rm "$HOME/enabled"
    fi
  else
    command "$@"
  fi
}
curl() {
  [[ -f "$HOME/args" && -f "$HOME/updates/public/$FILE" ]] || return 2
  [[ \${!#} == "https://c.olume.cn/desktop-updates/$FILE" ]] || return 2
  [[ ! -e "$HOME/updates/public/manifest-$KEY.json" ]] || return 2
  if [[ $MODE == signer-down ]]; then echo 503; else echo 302; fi
}
upload_stub() {
  printf '%s\\n' "$@" > "$HOME/args"
  [[ $MODE == rollback || ! -e "$HOME/updates/public/$KEY.html" ]] || return 2
  [[ ! -e "$HOME/updates/public/notice/$KEY/index.json" && ! -e "$HOME/updates/public/manifest-$KEY.json" ]] || return 2
  echo private-sample >&2
  if [[ $MODE == upload-failed ]]; then return 1; fi
  if [[ $MODE == mode-changed ]]; then rm "$HOME/enabled"; fi
}
`;
    const run = spawnSync('/bin/bash', ['-s', '--', stage, key, 'none'], {
      input: stubs + script, encoding: 'utf8', env: { HOME: home, MODE: mode, KEY: key, FILE: file, PATH: '/usr/bin:/bin:/usr/sbin:/sbin' },
    });
    const ok = mode === 'local' || mode.startsWith('oss');
    expect(run.status === 0, run.stderr).toBe(ok);
    expect(run.stdout + run.stderr).not.toContain('private-sample');
    expect(fs.existsSync(manifest)).toBe(ok);
    if (mode === 'upload-failed' || mode === 'mode-changed') {
      expect(fs.existsSync(path.join(publicDir, file))).toBe(false);
    }
    if (mode === 'signer-down') {
      expect(run.stderr).toContain('下载入口未就绪');
      expect(fs.existsSync(page)).toBe(false);
    }
    if (mode === 'rollback') {
      expect(run.stderr).toContain('下载源已切换');
      expect(fs.readFileSync(page, 'utf8')).toBe('previous');
    }
    if (ok) {
      expect(run.stdout).toContain(mode === 'local' ? 'storage=local' : 'storage=oss');
      expect(fs.readFileSync(path.join(publicDir, file), 'utf8')).toBe('installer');
    }
    const args = path.join(home, 'args');
    if (mode === 'local' || mode.startsWith('digest-')) expect(fs.existsSync(args)).toBe(false);
    else expect(fs.readFileSync(args, 'utf8').trim().split('\n')).toEqual([
      '/opt/olume-desktop-oss/current/server.cjs', 'upload', path.join(stage, 'public', file),
      file, sha256Hex(Buffer.from('installer')),
    ]);
  },
);
