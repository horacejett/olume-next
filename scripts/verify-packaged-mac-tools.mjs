#!/usr/bin/env node
// @ts-check
// Node 22.22+。仅在签名后运行 node scripts/verify-packaged-mac-tools.mjs /path/to/OLUME.app [--commit SHA]。
// 改编自 v0.1.198 scripts/macos-qualification/verify-candidate.mts 的资源清单、沙盒和架构核验。
// Copyright 2026 XD Inc. Apache-2.0. 这里仅核对 OLUME 桌面内置工具，不代替发行的身份与公证校验。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import plist from 'plist';
import { extractFile } from '@electron/asar';

import { CODEX_PACKAGE_PLATFORMS, validateCodexPackageDirectory } from '../tools/codex-package/update.mjs';
import { readCachedAssetDigest } from '../tools/pi/update.mjs';
import { sha256File } from '../tools/shared/verify-sha256.mjs';
import { currentPlatformKey, readInstalledVersion, updateScriptForKind } from './ensure-agent-binaries.mjs';
import { isolatedEnv } from './verify-remote-agent-e2e.mjs';

const root = path.resolve(import.meta.dirname, '..');
const json = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const nativePath = 'agent-net/olume-agent-net.node';
const engineRoot = 'tools/agent-runtimes/';

function isolatedRunner(scratch) {
  const env = isolatedEnv(scratch);
  const profile = '(version 1) (allow default) (deny network*) (deny file-write*) (allow file-write* (subpath (param "SCRATCH")))';
  return (file, args) => execFileSync('/usr/bin/sandbox-exec', [
    '-D', 'SCRATCH=' + scratch, '-p', profile, file, ...args,
  ], { env, cwd: env.HOME, timeout: 60_000, encoding: 'utf8' }).trim();
}

async function inspectFile(file) {
  const hash = createHash('sha256');
  let magic = '';
  for await (const bytes of fs.createReadStream(file)) {
    if (!magic) magic = bytes.subarray(0, 4).toString('hex');
    hash.update(bytes);
  }
  return { digest: hash.digest('hex'), macho: /^(feedfa(ce|cf)|(ce|cf)faedfe|cafebab(e|f)|(be|bf)bafeca)$/.test(magic) };
}

// 签名会改变 Mach-O 的字节。安装阶段的 .manifest 核对非签名内容，最终逐项摘要以本包签名资源为准。
async function inventory(resources, run, arch) {
  const seal = plist.parse(fs.readFileSync(path.join(resources, '../_CodeSignature/CodeResources'), 'utf8'));
  assert(typeof seal === 'object' && 'files2' in seal && typeof seal.files2 === 'object', '缺少签名资源清单');
  const { files2 } = seal;
  const files = new Map();
  async function visit(relative) {
    const file = path.join(resources, relative);
    const stat = fs.lstatSync(file);
    assert(!stat.isSymbolicLink(), '工具目录存在链接 ' + relative);
    if (stat.isDirectory()) {
      for (const name of fs.readdirSync(file).sort()) await visit(relative + '/' + name);
      return;
    }
    assert(stat.isFile(), '工具文件异常 ' + relative);
    const { digest, macho } = await inspectFile(file);
    const signed = files2['Resources/' + relative]?.hash2;
    assert(Buffer.isBuffer(signed) && signed.toString('hex') === digest, '签名资源摘要不符 ' + relative);
    if (macho) {
      run('/usr/bin/codesign', ['--verify', '--strict', '--all-architectures', file]);
      const archs = run('/usr/bin/lipo', ['-archs', file]).trim().split(/\s+/);
      assert(archs.includes(arch), '工具架构不符 ' + relative);
    }
    files.set(relative, { digest, macho, size: stat.size });
  }
  for (const folder of ['tools/agent-runtimes', 'tools/ripgrep', 'tools/login-item', 'tools/trackpad', 'tools/desktop-blur', 'agent-net']) await visit(folder);
  return files;
}

function checkDirectory(folder, kind, pin, platform, files) {
  const asset = pin.runtimeAssets?.[platform];
  assert(asset?.sha256 && readCachedAssetDigest(folder) === asset.sha256, kind + ' 安装来源不符');
  const entries = json(path.join(folder, '.manifest')).files;
  assert(Array.isArray(entries) && entries.length, kind + ' 缺少安装清单');
  const prefix = engineRoot + kind + '/';
  for (const item of entries) {
    const actual = files.get(prefix + item.path);
    assert(actual && (actual.macho || item.sha256 === actual.digest), '安装文件缺失或摘要不符 ' + item.path);
  }
  if (kind === 'codex') {
    const layout = CODEX_PACKAGE_PLATFORMS.find(item => item.key === platform);
    const { manifest } = validateCodexPackageDirectory(folder, { ...layout, version: pin.version });
    assert(manifest.execServer === 'bin/codex-exec-server', 'Codex 执行入口不符');
    for (const file of [manifest.execServer, 'bin/codex-code-mode-host', 'codex-path/rg', 'codex-path/codex']) {
      fs.accessSync(path.join(folder, file), fs.constants.X_OK);
    }
    if (!entries.some(item => item.path === 'codex-path/codex')) {
      assert.equal(files.get(prefix + 'codex-path/codex').digest, sha256File(path.join(root, 'tools/codex-package/codex-path-launcher.sh')), '启动器摘要不符');
    }
  } else {
    assert.equal(json(path.join(folder, 'package.json')).version, pin.version, 'Pi 包版本不符');
  }
}

// 只装载并检查导出，不修改登录项、监听触控板或更改窗口材质。
function checkMacAddon(resources, files, run, name, methods) {
  const relative = 'tools/' + name + '/olume-' + name + '.node';
  const addon = files.get(relative);
  assert(addon?.macho, '缺少原生模块 ' + relative);
  const probe = 'const mod = require(process.argv[1]);'
    + 'console.log(JSON.stringify(Object.getOwnPropertyNames(mod).filter(k => typeof mod[k] === "function")));';
  const exports = JSON.parse(run(process.execPath, ['-e', probe, path.join(resources, relative)]));
  for (const key of methods) assert(Array.isArray(exports) && exports.includes(key), name + ' 缺少导出 ' + key);
  return { binding: 'loaded', sha256: addon.digest };
}

// 复用 Forge 归档中的实际线程和隔离目录。假 CLI 只接受状态读取，不启动登录。
function checkClaudeStatusWorker(resources, scratch, run) {
  const code = extractFile(path.join(resources, 'app.asar'), '.vite/build/claudeCliStatusWorker.js');
  const worker = path.join(scratch, 'claudeCliStatusWorker.cjs');
  const binary = path.join(scratch, 'mock-cli');
  fs.writeFileSync(worker, code);
  fs.writeFileSync(binary, `#!/bin/sh
[ "$*" = "auth status --json" ] || exit 1
echo '{"loggedIn":false}'
`, { mode: 0o700 });
  const probe = 'const { Worker } = require("node:worker_threads");'
    + 'const workerData = {binary: process.argv[2], env: process.env, timeoutMs: 5000};'
    + 'new Worker(process.argv[1], {workerData}).once("message", m => console.log(JSON.stringify(m)));';
  const reply = JSON.parse(run(process.execPath, ['-e', probe, worker, binary]));
  assert.equal(reply?.status?.loggedIn, false, 'Claude 状态线程没有返回模拟 CLI 的状态');
  return { worker: 'loaded', sha256: sha256File(worker) };
}

function checkAgentNet(resources, files, run) {
  const addon = files.get(nativePath);
  assert(addon?.macho, '缺少本机 Agent-Net ' + nativePath);
  for (const file of ['node-worker.mjs', 'relay.mjs', 'core.wasm']) assert(files.get('agent-net/' + file)?.size, '缺少 ' + file);
  assert(WebAssembly.validate(fs.readFileSync(path.join(resources, 'agent-net/core.wasm'))), 'Agent-Net WASM 无效');
  // 绑定无独立版本字段。使用生产入口装载 N-API 并验证空句柄错误，不创建设备、监听端口或连接中继。
  const module = pathToFileURL(path.join(root, 'packages/agent-net/src/nodeNativeEngine.ts')).href;
  const probe = 'const {loadNodeNativeBinding}=await import(process.argv[1]);'
    + 'console.log(loadNodeNativeBinding(process.argv[2]).command(0, "{}"));';
  const reply = run(process.execPath, ['--experimental-transform-types', '--input-type=module', '-e', probe, module, path.join(resources, nativePath)]);
  const response = JSON.parse(reply);
  assert(response.ok === false && response.code === 'AGENT_NET_ENGINE_CLOSED', 'Agent-Net 绑定调用失败');
  return { binding: 'loaded', sha256: addon.digest };
}

/**
 * @param {string} appPath
 * @param {{expectedCommit?: string, platformKey?: string, run?: (file: string, args: string[]) => string}} [options]
 */
export async function verifyPackagedMacTools(appPath, { expectedCommit, platformKey = currentPlatformKey(), run } = {}) {
  const app = fs.realpathSync(appPath);
  assert(app.endsWith('.app') && /^darwin-(arm64|x64)$/.test(platformKey), '需在匹配架构的 Mac 上验证 .app');
  const resources = path.join(app, 'Contents/Resources');
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'olume-package-tools-')));
  try {
    run ??= isolatedRunner(scratch);
    run('/usr/bin/codesign', ['--verify', '--strict', '--deep', '--all-architectures', app]);
    const { sourceCommit } = json(path.join(resources, 'cindy-source.json'));
    assert(/^[a-f0-9]{40}$/.test(sourceCommit) && (!expectedCommit || sourceCommit === expectedCommit), '应用来源提交不符');
    const files = await inventory(resources, run, platformKey === 'darwin-x64' ? 'x86_64' : 'arm64');
    const { findBundledRuntime } = await import('../apps/desktop/src/main/agent-binaries/bundled-runtime.ts');
    const { parseBinaryVersionOutput } = await import('../apps/desktop/src/main/agent-binaries/binary-version-probe.ts');
    const tools = {};
    for (const kind of /** @type {const} */ (['codex', 'pi', 'claude-code', 'ripgrep'])) {
      const pinned = updateScriptForKind(kind === 'claude-code' ? 'claude' : kind);
      const pin = json(path.join(root, 'tools', pinned, 'latest.json'));
      let executable = path.join(resources, 'tools/ripgrep/rg');
      if (kind !== 'ripgrep') {
        const runtime = findBundledRuntime(resources, platformKey, kind);
        assert(runtime, kind + ' 包内入口或架构不符');
        executable = runtime.binaryPath;
        const folder = path.join(resources, engineRoot, kind);
        assert(runtime.version === pin.version && readInstalledVersion(path.join(folder, '.version')) === pin.version, kind + ' 版本不符');
        if (kind !== 'claude-code') checkDirectory(folder, kind, pin, platformKey, files);
      }
      const binary = files.get(path.relative(resources, executable).split(path.sep).join('/'));
      assert(binary?.macho, kind + ' 缺少原生程序');
      const output = run(executable, ['--version']);
      const version = parseBinaryVersionOutput(kind === 'ripgrep' ? output.replace(/^ripgrep /, '') : output, '');
      assert(version && version === pin.version, kind + ' 实际版本不符，应为 ' + pin.version);
      tools[kind] = { version, sha256: binary.digest };
    }
    tools.agentNet = checkAgentNet(resources, files, run);
    tools.loginItem = checkMacAddon(resources, files, run, 'login-item', ['start']);
    tools.trackpad = checkMacAddon(resources, files, run, 'trackpad',
      ['start', 'position', 'stop', 'watchScrollPhase', 'unwatchScrollPhase']);
    tools.desktopBlur = checkMacAddon(resources, files, run, 'desktop-blur', ['apply', 'setSidebar']);
    tools.claudeStatus = checkClaudeStatusWorker(resources, scratch, run);
    return { sourceCommit, platformKey, verifiedFiles: files.size, tools };
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({ allowPositionals: true, options: { commit: { type: 'string' } } });
    assert(positionals.length === 1, '请指定一个已签名的 .app 目录');
    console.log(JSON.stringify(await verifyPackagedMacTools(positionals[0], { expectedCommit: values.commit }), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
