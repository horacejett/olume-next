// @ts-check
// 签名后工具与锁定版本、可执行入口和实际签名资源一致。此前仅核对了暂存目录。
// 借用 v0.1.198 scripts/macos-qualification/package.test.mts 的临时包和系统检查注入方式。
// Copyright 2026 XD Inc. Apache-2.0.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import plist from 'plist';
import { createPackage } from '@electron/asar';

import { writeDirDistManifest } from '../../tools/shared/dir-dist-manifest.mjs';
import { sha256File } from '../../tools/shared/verify-sha256.mjs';
import { verifyPackagedMacTools } from '../verify-packaged-mac-tools.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const platformKey = 'darwin-arm64';
const commit = 'a'.repeat(40);
const macho = Buffer.from('cffaedfe01', 'hex');

async function fixture(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'Mac <test> & ')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = path.join(dir, 'OLUME.app');
  const contents = path.join(app, 'Contents');
  const resources = path.join(contents, 'Resources');
  const versions = {};
  const outputs = new Map();
  /** @type {Record<string, {hash2: Buffer}>} */
  const files2 = {};
  const entry = rel => path.join(resources, rel);
  /** @param {string} rel */
  function record(rel) {
    const file = entry(rel);
    files2['Resources/' + rel] = { hash2: Buffer.from(sha256File(file), 'hex') };
    return file;
  }
  /** @param {string} rel @param {string | Buffer} [value] */
  function write(rel, value = macho) {
    const file = entry(rel);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value, { mode: 0o755 });
    return record(rel);
  }
  const seal = () => {
    fs.mkdirSync(path.join(contents, '_CodeSignature'), { recursive: true });
    fs.writeFileSync(path.join(contents, '_CodeSignature/CodeResources'), plist.build({ files2 }));
  };
  write('cindy-source.json', JSON.stringify({ sourceCommit: commit }));
  for (const [kind, pinned, main] of [
    ['codex', 'codex-package', 'bin/codex'], ['claude-code', 'claude', 'claude'], ['pi', 'pi', 'pi'], ['ripgrep', 'ripgrep', 'rg'],
  ]) {
    const lock = JSON.parse(fs.readFileSync(path.join(root, 'tools', pinned, 'latest.json'), 'utf8'));
    const { version } = lock;
    const base = kind === 'ripgrep' ? 'tools/ripgrep/' : 'tools/agent-runtimes/' + kind + '/';
    const binary = write(base + main);
    outputs.set(binary, { codex: 'codex-cli ' + version, 'claude-code': version + ' (Claude Code)',
      pi: version, ripgrep: 'ripgrep ' + version + '\nsecond line' }[kind]);
    if (kind === 'ripgrep') continue;
    versions[kind] = version;
    write(base + '.version', version + '\n');
    if (kind === 'claude-code') continue;
    write(base + '.asset-digest.bin', lock.runtimeAssets[platformKey].sha256);
    if (kind === 'codex') {
      write(base + 'codex-package.json', JSON.stringify({
        layoutVersion: 1, version, variant: 'codex', target: 'aarch64-apple-darwin', entrypoint: main,
        execServer: 'bin/codex-exec-server', pathDir: 'codex-path', resourcesDir: 'codex-resources',
      }));
      for (const file of ['bin/codex-code-mode-host', 'bin/codex-exec-server', 'codex-path/rg', 'codex-resources/stub']) write(base + file);
    } else {
      for (const file of ['theme/dark.json', 'theme/light.json', 'theme/theme-schema.json']) write(base + file, '{}');
      write(base + 'photon_rs_bg.wasm', Buffer.from('0061736d01000000', 'hex'));
      write(base + 'package.json', JSON.stringify({ version }));
    }
    writeDirDistManifest(entry(base));
    record(base + '.manifest');
    // macOS 签名和 OLUME 启动脚本会改变 Forge 的输入。验证成品时用 CodeResources 核对。
    write(base + main, Buffer.from('cffaedfe02', 'hex'));
    if (kind === 'codex') {
      const rel = base + 'codex-path/codex';
      fs.copyFileSync(path.join(root, 'tools/codex-package/codex-path-launcher.sh'), entry(rel), fs.constants.COPYFILE_EXCL);
      fs.chmodSync(entry(rel), 0o755);
      record(rel);
    }
  }
  write('tools/agent-runtimes/manifest.json', JSON.stringify({ platformKey, versions }));
  write('tools/login-item/olume-login-item.node');
  write('tools/trackpad/olume-trackpad.node');
  write('tools/desktop-blur/olume-desktop-blur.node');
  const build = path.join(dir, 'input', '.vite/build');
  fs.mkdirSync(build, { recursive: true });
  fs.writeFileSync(path.join(build, 'claudeCliStatusWorker.js'), 'throw Error("fixture");');
  await createPackage(path.join(dir, 'input'), entry('app.asar'));
  write('agent-net/olume-agent-net.node');
  write('agent-net/core.wasm', Buffer.from('0061736d01000000', 'hex'));
  write('agent-net/relay.mjs', 'export {}');
  write('agent-net/node-worker.mjs', 'export {}');
  seal();
  function run(file, args) {
    if (file === '/usr/bin/lipo') return 'arm64';
    if (file === '/usr/bin/codesign') return '';
    if (file === process.execPath && args.at(-1)?.endsWith('olume-login-item.node')) return '["start"]';
    if (file === process.execPath && args.at(-1)?.endsWith('olume-desktop-blur.node')) return '["apply","setSidebar"]';
    if (file === process.execPath && args.at(-1)?.endsWith('olume-trackpad.node'))
      return '["start","position","stop","watchScrollPhase","unwatchScrollPhase"]';
    if (file === process.execPath && args.at(-1)?.endsWith('mock-cli')) return '{"status":{"loggedIn":false}}';
    if (file === process.execPath) return '{"ok":false,"code":"AGENT_NET_ENGINE_CLOSED"}';
    if (args[0] === '--version' && outputs.has(file)) return outputs.get(file);
    throw new Error('意外程序 ' + file);
  }
  const verify = (options = {}) => verifyPackagedMacTools(app, { platformKey, expectedCommit: commit, run, ...options });
  return { entry, write, seal, outputs, run, verify };
}

test('成品工具按签名后的字节验收，保留每种工具的版本和独立摘要', async t => {
  const { verify, entry } = await fixture(t);
  const result = await verify();
  assert.equal(result.sourceCommit, commit);
  assert.equal(result.tools.ripgrep.sha256, sha256File(entry('tools/ripgrep/rg')));
  assert.equal(result.tools.codex.sha256, sha256File(entry('tools/agent-runtimes/codex/bin/codex')));
  assert.equal(result.tools.agentNet.sha256, sha256File(entry('agent-net/olume-agent-net.node')));
  assert.equal(result.tools.agentNet.binding, 'loaded');
  assert.equal(result.tools.loginItem.sha256, sha256File(entry('tools/login-item/olume-login-item.node')));
  assert.equal(result.tools.desktopBlur.sha256, sha256File(entry('tools/desktop-blur/olume-desktop-blur.node')));
  assert.equal(result.tools.trackpad.sha256, sha256File(entry('tools/trackpad/olume-trackpad.node')));
  assert.equal(result.tools.claudeStatus.worker, 'loaded');
});

test('不能从未签名的目录、旧提交或其他架构借用结果', async t => {
  const { verify, run } = await fixture(t);
  await assert.rejects(verify({ expectedCommit: 'b'.repeat(40) }), /提交/);
  await assert.rejects(verify({ run: (file, args) => file === '/usr/bin/lipo' ? 'x86_64' : run(file, args) }), /架构/);
  await assert.rejects(verify({ run(file) { if (file === '/usr/bin/codesign') throw new Error('签名失败'); } }), /签名失败/);
});

test('四个 CLI 均按实际输出核对版本，Agent-Net 绑定调用必须有效', async t => {
  const { verify, run, outputs } = await fixture(t);
  for (const binary of outputs.keys()) {
    await assert.rejects(verify({ run: (file, args) => file === binary ? '0.0.1' : run(file, args) }), /版本/);
  }
  await assert.rejects(verify({ run: (file, args) => file === process.execPath ? '{}' : run(file, args) }), /Agent-Net/);
});

test('同长度字节变化、缺原生库、包内文件缺失或指向包外时拦截', async t => {
  const { verify, entry, write, seal } = await fixture(t);
  const rg = entry('tools/ripgrep/rg');
  fs.writeFileSync(rg, Buffer.from('cffaedfe02', 'hex'));
  await assert.rejects(verify(), /摘要/);
  write('tools/ripgrep/rg');
  const addon = entry('agent-net/olume-agent-net.node');
  fs.unlinkSync(addon);
  await assert.rejects(verify(), /olume-agent-net.node/);
  write('agent-net/olume-agent-net.node');
  const exec = entry('tools/agent-runtimes/codex/bin/codex-exec-server');
  fs.unlinkSync(exec);
  await assert.rejects(verify(), /codex-exec-server/);
  if (process.platform !== 'win32') {
    fs.symlinkSync(rg, exec);
    await assert.rejects(verify(), /链接/);
  }
  fs.rmSync(exec, { force: true });
  write('tools/agent-runtimes/codex/bin/codex-exec-server');
  write('tools/agent-runtimes/pi/theme/light.json', '[]');
  seal();
  await assert.rejects(verify(), /light.json/);
});

test('登录项、触控板和桌面模糊模块须入包且提供实际使用的原生接口', async t => {
  const { verify, entry, run, write, seal } = await fixture(t);
  for (const addon of [
    'tools/login-item/olume-login-item.node',
    'tools/trackpad/olume-trackpad.node',
    'tools/desktop-blur/olume-desktop-blur.node',
  ]) {
    await assert.rejects(verify({ run: (file, args) =>
      file === process.execPath && args.at(-1) === entry(addon) ? '[]' : run(file, args) }), /缺少导出/);
    fs.unlinkSync(entry(addon));
    await assert.rejects(verify(), /缺少原生模块/);
    write(addon);
  }
  write('tools/trackpad/olume-trackpad.node', 'placeholder');
  seal();
  await assert.rejects(verify(), /缺少原生模块/);
});

test('Claude 状态线程须从应用归档读取并返回有效状态', async t => {
  const { verify, entry, run } = await fixture(t);
  await assert.rejects(verify({ run: (file, args) =>
    file === process.execPath && args.at(-1)?.endsWith('mock-cli') ? '{"failed":true}' : run(file, args) }), /状态线程/);
  fs.unlinkSync(entry('app.asar'));
  await assert.rejects(verify(), /app.asar/);
});
