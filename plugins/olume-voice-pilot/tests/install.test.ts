import { spawn, execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import { ghostInstallApprovalToken } from '../../../apps/desktop/src/shared/ghost';
import { build } from 'esbuild';
import { it, expect } from 'vitest';
import { GhostManager } from '../../../apps/desktop/src/main/cindy-brain/GhostManager';
import {
  GhostNodeRuntimeBroker,
  type NodeWorkerProcess,
} from '../../../apps/desktop/src/main/cindy-brain/nodeRuntimeBroker';
import { runGhostSnapshotWorkerRequest } from '../../../apps/desktop/src/main/cindy-brain/ghostSnapshotWorkerProcess';

const root = fileURLToPath(new URL('../', import.meta.url));
const manifest = JSON.parse(readFileSync(join(root, 'ghost.json'), 'utf8'));

// 对比归档和实际安装目录，避免安装器丢失可执行位、签名资源或已装订的公证票据。
async function verifyNativeApps(directory: string, archive: JSZip) {
  for (const [name, identifier] of [
    ['VoicePilot', 'app.olume.voicepilot'],
    ['CityGuide', 'app.olume.voicepilot.example'],
    ['PilotBrain', 'app.olume.voicepilot.brain'],
  ]) {
    const folder = 'node/' + name + '.app';
    const app = join(directory, folder);
    const contents = join(app, 'Contents');
    const executable = 'MacOS/' + name;
    const ticket = 'CodeResources';
    const prefix = folder + '/Contents/';
    const files = Object.keys(archive.files)
      .filter((name) => name.startsWith(prefix) && !archive.files[name].dir)
      .map((name) => name.slice(prefix.length));
    expect(files).toEqual(expect.arrayContaining(['Info.plist', '_CodeSignature/CodeResources', executable]));
    const stapled = files.includes(ticket);
    if (name === 'PilotBrain')
      expect(files).toEqual(expect.arrayContaining(['Resources/brain/pilot.py', 'Resources/stdlib.zip']));
    expect(existsSync(join(contents, ticket)), folder).toBe(stapled);
    for (const file of files) {
      const relative = folder + '/Contents/' + file;
      const entry = archive.file(relative);
      if (!entry) throw new Error('归档缺少 ' + relative);
      const installed = join(contents, file);
      const stat = lstatSync(installed);
      expect(stat.isFile(), relative).toBe(true);
      expect(stat.mode & 0o7022, relative).toBe(0);
      const launchable =
        file === executable ||
        (file.startsWith('Frameworks/') && Boolean(Number(entry.unixPermissions) & 0o111));
      expect(stat.mode & 0o700, relative).toBe(launchable ? 0o700 : 0o600);
      if (!launchable) expect(stat.mode & 0o111, relative).toBe(0);
      expect(readFileSync(installed).equals(await entry.async('nodebuffer')), relative).toBe(true);
    }
    const plist: Record<string, unknown> = JSON.parse(
      execFileSync('plutil', ['-convert', 'json', '-o', '-', join(contents, 'Info.plist')], {
        encoding: 'utf8',
      }),
    );
    expect(plist).toMatchObject({ CFBundleIdentifier: identifier, CFBundleExecutable: name });
    if (name !== 'VoicePilot') {
      expect(Object.keys(plist).filter((key) => key.endsWith('UsageDescription'))).toEqual([]);
    } else {
      expect(plist.NSMicrophoneUsageDescription).toMatch(/\S/);
      expect(plist.NSAccessibilityUsageDescription).toMatch(/\S/);
    }
    const archs = execFileSync('lipo', ['-archs', join(contents, executable)], { encoding: 'utf8' });
    expect(archs.trim().split(/\s+/).sort()).toEqual(['arm64', 'x86_64']);
    execFileSync('codesign', ['--verify', '--all-architectures', '--deep', '--strict', app]);
    if (name === 'PilotBrain') {
      const library = files.find((file) => /^Frameworks\/libpython[0-9.]+\.dylib$/.test(file));
      if (!library) throw new Error('缺少隔离运行库');
      const archs = execFileSync('lipo', ['-archs', join(contents, library)], { encoding: 'utf8' });
      expect(archs.trim().split(/\s+/).sort()).toEqual(['arm64', 'x86_64']);
      // 只验证无图、无音频的协议握手。两个 UI 应用都在测试替身之后。
      const pong = execFileSync(join(contents, executable), [], {
        input: JSON.stringify({ type: 'ping' }) + '\n',
        encoding: 'utf8',
        timeout: 8_000,
        cwd: directory,
        env: { PATH: '/usr/bin:/bin', HOME: directory, LANG: 'zh_CN.UTF-8' },
      });
      expect(JSON.parse(pong)).toMatchObject({ type: 'ready', version: '0.2.0' });
    }
    if (stapled) execFileSync('xcrun', ['stapler', 'validate', app]);
  }
}

// 使用真实虚拟 stdin、require 入口和 broker，仅模拟 Electron parentPort 和不接触桌面的原生助手。
async function bootstrap(directory: string) {
  const outfile = join(directory, 'bootstrap.cjs');
  await build({
    entryPoints: [join(root, '../../apps/desktop/src/main/cindy-brain/nodeRuntimeWorkerProcess.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    alias: {
      '@cindy/maker-shared/branding': join(root, '../../packages/maker-shared/src/branding.ts'),
      '@cindy/plugin-protocol': join(root, '../../packages/plugin-protocol/src/index.ts'),
      '@cindy/device-link': join(root, '../../packages/device-link/src/index.ts'),
    },
    banner: {
      js: [
        'const actual = process.stdin;',
        'const port = new (require("node:events").EventEmitter)();',
        'port.postMessage = () => {};',
        'actual.on("data", data => port.emit("message", { data: { type: "stdin", chunk: data.toString() } }));',
        'actual.on("end", () => port.emit("message", {data:{type:"stdin-end"}}));',

        'process.parentPort = port;',
        'const stream = require("node:stream");',
        'const cp = require("node:child_process");',
        'if (Object.getOwnPropertyDescriptor(cp.ChildProcess.prototype, "spawn")?.writable !== false) throw Error("测试保护未启用");',
        'let examplePID;',
        'cp.spawn = (file, args, settings) => {',
        '  const demo = file.endsWith("/node/CityGuide.app/Contents/MacOS/CityGuide");',
        '  if ((!demo && !file.endsWith("/node/VoicePilot.app/Contents/MacOS/VoicePilot")) || args.length || settings.shell !== false) throw Error();',
        '  const child = Object.assign(new (require("node:events").EventEmitter)(), {',
        '    pid: demo ? 2200 : 2201, stdin: new stream.PassThrough(), stdout: new stream.PassThrough(), exitCode: null, signalCode: null,',
        '    kill(signal) { this.signalCode = signal; this.emit("close"); return true; },',
        '  });',
        '  if (demo) examplePID = child.pid;',
        '  queueMicrotask(() => child.emit("spawn"));',
        '  child.stdin.once("close", () => { child.exitCode = 0; child.emit("close"); });',
        '  child.stdin.once("data", payload => {',
        '    const input = JSON.parse(String(payload));',
        '    if (demo || !["guide", "assist"].includes(input.mode) || input.examplePID !== examplePID) throw Error();',
        '    if (input.engine === "vision") {',
        '      const id = "00000000-0000-4000-8000-000000000001";',
        '      child.stdin.once("data", line => {',
        '        const result = JSON.parse(String(line));',
        '        if (result.type !== "modelResult" || result.id !== id || result.text !== "click 1") throw Error();',
        '        child.stdout.write(JSON.stringify({phase:"working"}) + "\\n");',
        '      });',
        '      const jpeg = Buffer.from([255,216,255,0,255,217]).toString("base64");',
        '      child.stdout.write(JSON.stringify({type:"model",id,prompt:"单窗测试",jpeg,kind:"plan"}) + "\\n");',
        '    } else if (input.source === "voice" && input.text === "") {',
        '      child.stdout.write(JSON.stringify({phase: "listening"}) + "\\n");',
        '    } else if (input.source !== "text" || !input.text) throw Error();',
        '  });',
        '  return child;',
        '};',
      ].join('\n'),
    },
  });
  return outfile;
}

it('安装和重载候选包，保留可执行位与签名。旧宿主通用接口支持两种模式', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'voice-pilot-test-'));
  try {
    const options = {
      getRootDir: () => join(dir, 'plugins'),
      getLocale: () => 'zh-CN',
      mutateSnapshot: async (
        request: Parameters<typeof runGhostSnapshotWorkerRequest>[0] & {
          parentDir: string;
        },
      ) => {
        const { parentDir, ...workerRequest } = request;
        await runGhostSnapshotWorkerRequest(workerRequest, parentDir);
      },
    };
    const pkg = join(root, 'dist', manifest.id + '-' + manifest.version + '.olume');
    const initial = new GhostManager(options);
    expect(initial.list()).toHaveLength(0);
    const result = await initial.install(pkg, { taskCapabilityApproved: true });
    if (!('ghost' in result)) throw new Error(JSON.stringify(result));
    const manager = new GhostManager(options);
    const [ghost] = manager.list();
    if (!ghost?.instanceKey) throw new Error('插件重载失败');
    expect(ghost.manifest.mainView?.title).toBe('言出法随');
    expect(ghost.manifest.tools ?? []).toHaveLength(0);
    expect(ghost.manifest.agent).toMatchObject({ tasks: true, hiddenTasks: true });
    expect(ghost.taskCapabilityApproved).toBe(true);
    const zip = await JSZip.loadAsync(readFileSync(pkg));
    await verifyNativeApps(ghost.dir, zip);
    expect(await manager.install(pkg)).toHaveProperty('rejection');
    const bootstrapFile = await bootstrap(dir);
    const id = ghost.instanceKey;
    let incoming: unknown;
    const broker = new GhostNodeRuntimeBroker({
      sendToGhost: (key, event) => {
        if (key === id && event.name === 'node-notification') incoming = event;
      },
      getGhost: (key) => (key === id ? ghost : null),
      spawnProcess: (entry) =>
        spawn(process.execPath, ['--require', join(root, 'tests/prevent-launch.cjs'), bootstrapFile, entry], {
          cwd: dir,
          stdio: ['pipe', 'pipe', 'pipe'],
        }) as unknown as NodeWorkerProcess,
    });
    try {
      const status = await broker.handleRequest(id, {
        type: 'node-request',
        method: 'pilot/status',
        params: {},
      });
      expect(status).toMatchObject({
        ok: true,
        result: { phase: 'idle', supported: true },
      });
      async function run(method: string, params: Record<string, string>, phase: string) {
        const { mode } = params;
        const started = await broker.handleRequest(id, {
          type: 'node-request',
          method,
          params,
        });
        expect(started).toMatchObject({
          ok: true,
          result: { phase, mode },
        });
        if (!started.ok) throw new Error('启动失败');
        const session = started.result as { id: string };
        if (params.engine === 'vision') {
          const request = { id: '00000000-0000-4000-8000-000000000001', sessionId: session.id };
          expect(incoming).toMatchObject({
            type: 'event',
            name: 'node-notification',
            method: 'pilot/model',
            params: { ...request, kind: 'plan', prompt: '单窗测试' },
          });
          const accepted = await broker.handleRequest(id, {
            type: 'node-request',
            method: 'pilot/modelResult',
            params: { ...request, text: 'click 1' },
          });
          expect(accepted).toMatchObject({ ok: true, result: { phase: 'working' } });
        }
        const stopped = await broker.handleRequest(id, {
          type: 'node-request',
          method: 'pilot/stop',
          params: { id: session.id },
        });
        expect(stopped).toMatchObject({
          ok: true,
          result: { phase: 'cancelled', mode },
        });
      }
      for (const mode of ['guide', 'assist']) {
        await run('pilot/start', { mode, source: 'text', text: '点击搜索' }, 'waiting');
      }
      await run(
        'pilot/start',
        { mode: 'assist', source: 'text', engine: 'vision', text: '点击搜索' },
        'waiting',
      );
      if (status.ok && (status.result as { voiceSupported: boolean }).voiceSupported) {
        await run('pilot/start', { mode: 'assist', source: 'voice', text: '' }, 'listening');
        await run('pilot/demo', { mode: 'guide' }, 'listening');
      }
    } finally {
      await broker.stopAndWait(id);
    }
    // 只改变测试副本的版本，验证插件可独立升级，绝不把这份合成包交付给用户。
    const next = manifest.version.split('.').map(Number);
    next[2]++;
    zip.file('ghost.json', JSON.stringify({ ...manifest, version: next.join('.') }), {
      unixPermissions: 0o100644,
    });
    const updated = join(dir, 'synthetic.olume');
    writeFileSync(updated, await zip.generateAsync({ type: 'nodebuffer', platform: 'UNIX' }));
    const inspection = await manager.inspect(updated);
    if (!('manifest' in inspection)) throw new Error('测试升级包无法打开');
    const update = {
      expectedPackageSha256: inspection.packageSha256,
      expectedInstalledApproval: ghostInstallApprovalToken(ghost.approval),
    };
    const interrupted = await manager.update(updated, {
      ...update,
      beforePackageCommit: () => {
        throw new Error('模拟中断');
      },
    });
    expect(interrupted).toHaveProperty('rejection');
    const restored = new GhostManager(options);
    const [original] = restored.list();
    expect(original.manifest.version).toBe(manifest.version);
    await verifyNativeApps(original.dir, zip);
    const success = await restored.update(updated, update);
    if (!('ghost' in success)) throw new Error(JSON.stringify(success));
    expect(success.ghost.instanceKey).toBe(id);
    expect(success.ghost.manifest.version).toBe(next.join('.'));
    await verifyNativeApps(success.ghost.dir, zip);
    expect(await restored.uninstall(ghost.manifest.id)).toEqual({ ok: true });
    expect(new GhostManager(options).list()).toHaveLength(0);
    expect(existsSync(ghost.dir)).toBe(false);
    expect(existsSync(success.ghost.dir)).toBe(false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 100_000);
