// unit · stageDesktopChannel 产出供客户端下载的四个文件。旧双制品发布用例未覆盖
// 独立公告与分平台增量。最小失败输入为另一平台清单、同版本覆盖或一字节变更。
// 真实临时文件树，仅替换 Apple 和 Windows 系统签名检查，不启动安装包。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, onTestFinished, test } from 'vitest';
import { sha256Hex } from '../../../../tools/shared/verify-sha256.mjs';
import { buildBuildInfo } from './package-lib.mjs';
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
