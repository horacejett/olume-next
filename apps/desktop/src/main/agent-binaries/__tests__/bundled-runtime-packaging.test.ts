import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stageAgentRuntimes, verifyPackagedAgentRuntimes } from '../../../../forge-agent-runtimes';
import { BUNDLED_RUNTIME_LAYOUT, bundledRuntimeFiles, findBundledRuntime, type BundledRuntimeKind } from '../bundled-runtime';

const { ensure } = vi.hoisted(() => ({ ensure: vi.fn(() => ({ status: 0 })) }));
vi.mock('node:child_process', () => ({ spawnSync: ensure }));

// R03 打包资源契约：调用生产 staging，再由生产启动解析器读取输出。
// 现有 startup-policy 只构造已打包目录，不能发现拷贝漏文件/跨架构混入。
// 使用独立临时仓库和合成 ensure，unit；不安装、下载、签名或执行任何内核。
let root: string;
let desktop: string;
let resources: string;
const kinds = Object.keys(BUNDLED_RUNTIME_LAYOUT) as BundledRuntimeKind[];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-bundled-runtimes-'));
  desktop = path.join(root, 'apps', 'desktop');
  resources = path.join(desktop, 'resources');
  ensure.mockReset().mockReturnValue({ status: 0 });
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

function seed(platform: string) {
  const script = path.join('tools', 'codex-package', 'codex-path-launcher.sh');
  fs.mkdirSync(path.join(root, path.dirname(script)), { recursive: true });
  fs.copyFileSync(path.resolve(__dirname, '../../../../../..', script), path.join(root, script));
  for (const kind of kinds) {
    const directory = path.join(root, 'apps', BUNDLED_RUNTIME_LAYOUT[kind].source, platform);
    for (const name of [...bundledRuntimeFiles(kind, platform), '.version', 'LICENSE']) {
      const file = path.join(directory, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, name === '.version' ? '1.0.0' : 'synthetic', { mode: 0o755 });
    }
  }
}

describe('随包 Agent 目录闭包', () => {
  it.each(['darwin-arm64', 'darwin-x64', 'win32-x64', 'win32-arm64', 'linux-x64', 'linux-arm64'])(
    '只复制 %s 的完整目录，保留旁侧资源与许可，启动端可读取', (platform) => {
      seed(platform);
      const stale = path.join(resources, 'tools', 'agent-runtimes', 'stale-other-arch');
      fs.mkdirSync(stale, { recursive: true });
      stageAgentRuntimes(desktop, platform);
      expect(ensure.mock.calls[0]).toEqual([
        process.execPath,
        [path.join(root, 'scripts', 'ensure-agent-binaries.mjs'), '--kinds=claude,codex,pi', `--platform=${platform}`],
        { cwd: root, stdio: 'inherit' },
      ]);
      expect(fs.existsSync(stale)).toBe(false);
      for (const kind of kinds) {
        const runtime = findBundledRuntime(resources, platform, kind);
        expect(runtime).toEqual({
          binaryPath: path.join(resources, 'tools', 'agent-runtimes', kind, bundledRuntimeFiles(kind, platform)[0]),
          version: '1.0.0',
        });
        expect(fs.readFileSync(path.join(resources, 'tools', 'agent-runtimes', kind, 'LICENSE'), 'utf8')).toBe('synthetic');
      }
      const cli = path.join(resources, 'tools', 'agent-runtimes', 'codex', 'codex-path', 'codex');
      expect(fs.existsSync(cli)).toBe(!platform.startsWith('win32-'));
      if (!platform.startsWith('win32-')) {
        expect(fs.readFileSync(cli, 'utf8')).toContain('../bin/codex');
        fs.accessSync(cli, fs.constants.X_OK);
      }
      expect(fs.existsSync(path.join(root, 'apps', 'codex-package-bin', platform, 'codex-path', 'codex'))).toBe(false);
      expect(findBundledRuntime(resources, 'unknown-arch', 'codex')).toBeNull();
    },
  );

  it.each(['darwin-arm64', 'linux-x64', 'win32-x64'])('在 %s 明确检查 Photon 原名，缺失时阻止打包和发布', (platform) => {
    seed(platform);
    const photon = 'photon_rs_bg.wasm';
    const source = path.join(root, 'apps', 'pi-bin', platform, photon);
    expect(fs.existsSync(source)).toBe(true);
    stageAgentRuntimes(desktop, platform);
    const packaged = path.join(root, 'packaged');
    fs.cpSync(resources, packaged, { recursive: true });
    fs.unlinkSync(path.join(packaged, 'tools', 'agent-runtimes', 'pi', photon));
    expect(() => verifyPackagedAgentRuntimes(resources, packaged, platform)).toThrow(`${platform} pi`);
    fs.unlinkSync(source);
    expect(() => stageAgentRuntimes(desktop, platform)).toThrow(photon);
  });

  it('固定版本准备失败时不打包陈旧资源', () => {
    seed('darwin-arm64');
    ensure.mockReturnValue({ status: 1 });
    expect(() => stageAgentRuntimes(desktop, 'darwin-arm64')).toThrow('无法准备安装包内核');
    expect(findBundledRuntime(resources, 'darwin-arm64', 'codex')).toBeNull();
  });

  it.each(['bin/codex-code-mode-host', '.version'])('源目录缺少 %s 时拒绝产出有效 manifest', (missing) => {
    seed('darwin-arm64');
    fs.unlinkSync(path.join(root, 'apps', 'codex-package-bin', 'darwin-arm64', missing));
    expect(() => stageAgentRuntimes(desktop, 'darwin-arm64')).toThrow();
    expect(findBundledRuntime(resources, 'darwin-arm64', 'claude-code')).toBeNull();
  });

  it('打包后的实际目录缺旁侧文件或清单版本不符时拒绝生成分发文件', () => {
    const platform = 'darwin-arm64';
    seed(platform);
    stageAgentRuntimes(desktop, platform);
    const packaged = path.join(root, 'packaged-resources');
    fs.cpSync(resources, packaged, { recursive: true });
    expect(() => verifyPackagedAgentRuntimes(resources, packaged, platform)).not.toThrow();

    const manifestPath = path.join(packaged, 'tools', 'agent-runtimes', 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, versions: { ...manifest.versions, pi: '2.0.0' } }));
    expect(() => verifyPackagedAgentRuntimes(resources, packaged, platform)).toThrow('darwin-arm64 pi');

    fs.writeFileSync(manifestPath, JSON.stringify(manifest));
    fs.unlinkSync(path.join(packaged, 'tools', 'agent-runtimes', 'codex', 'bin', 'codex-code-mode-host'));
    expect(() => verifyPackagedAgentRuntimes(resources, packaged, platform)).toThrow('darwin-arm64 codex');
  });
});

it('保留 Codex 自带的命令行入口，应用复制后缺失入口时拦截发包', () => {
  const platform = 'darwin-arm64';
  seed(platform);
  const cli = path.join('codex-path', 'codex');
  fs.writeFileSync(path.join(root, 'apps', 'codex-package-bin', platform, cli), 'native', { mode: 0o755 });
  stageAgentRuntimes(desktop, platform);
  const staged = path.join(resources, 'tools', 'agent-runtimes', 'codex', cli);
  expect(fs.readFileSync(staged, 'utf8')).toBe('native');
  fs.unlinkSync(staged);
  expect(() => verifyPackagedAgentRuntimes(resources, resources, platform)).toThrow();
});
