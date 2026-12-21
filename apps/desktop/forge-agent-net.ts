import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { ForgeArch, ForgePlatform } from '@electron-forge/shared-types';

const ADDON = 'olume-agent-net.node';
const AGENT_NET_NATIVE_TARGETS: Record<string, string> = {
  'win32-x64': 'x86_64-pc-windows-msvc',
  'win32-arm64': 'aarch64-pc-windows-msvc',
  'darwin-x64': 'x86_64-apple-darwin',
  'darwin-arm64': 'aarch64-apple-darwin',
  'linux-x64': 'x86_64-unknown-linux-gnu',
  'linux-arm64': 'aarch64-unknown-linux-gnu',
};

export function stageAgentNetNative(desktopDir: string, platform: ForgePlatform, arch: ForgeArch): void {
  const dest = path.join(desktopDir, 'resources', 'agent-net', ADDON);
  fs.rmSync(dest, { force: true });
  const required = platform === 'win32' || (process.env.OLUME_REQUIRE_AGENT_NET_NATIVE ?? process.env.CINDY_REQUIRE_AGENT_NET_NATIVE) === '1';
  const target = AGENT_NET_NATIVE_TARGETS[`${platform}-${arch}`];
  if (!target) {
    if (required) throw new Error(`[forge] No Agent-Net native engine target for ${platform}-${arch}`);
    console.warn(`[forge:prePackage] Agent-Net native engine: no target for ${platform}-${arch}; the worker uses WASM`);
    return;
  }
  const result = spawnSync(
    process.execPath,
    [path.join(desktopDir, '..', '..', 'packages', 'agent-net-native', 'node', 'build.mjs'), '--target', target, '--out', dest],
    { stdio: 'inherit', windowsHide: true },
  );
  if (!result.error && result.status === 0 && fs.statSync(dest, { throwIfNoEntry: false })?.size) return;
  fs.rmSync(dest, { force: true });
  const reason = result.error?.message ?? (result.status === 0 ? 'empty or missing addon' : `exited ${result.status}`);
  if (required) throw new Error(`[forge] Agent-Net native engine build failed (${target}): ${reason}`);
  console.warn(`[forge:prePackage] Agent-Net native engine not built for ${target} (${reason}); the worker uses WASM`);
}

// 打包器不会检查 extraResource 目录里是否缺少单个文件，签名前按暂存结果复核。
export function verifyPackagedAgentNet(sourceResources: string, packagedResources: string): void {
  const source = path.join(sourceResources, 'agent-net');
  const packaged = path.join(packagedResources, 'agent-net');
  const files = ['core.wasm', 'node-worker.mjs', 'relay.mjs'];
  if (fs.existsSync(path.join(source, ADDON))) files.push(ADDON);
  else if (fs.existsSync(path.join(packaged, ADDON))) throw new Error(`[forge] Unexpected Agent-Net resource: ${ADDON}`);
  for (const file of files) {
    const expected = fs.readFileSync(path.join(source, file));
    if (!expected.length || !fs.readFileSync(path.join(packaged, file)).equals(expected)) {
      throw new Error(`[forge] Agent-Net resource mismatch: ${file}`);
    }
  }
}
