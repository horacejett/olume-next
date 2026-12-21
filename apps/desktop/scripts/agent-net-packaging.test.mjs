import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { stageAgentNetNative, verifyPackagedAgentNet } from '../forge-agent-net';
import { adhocSignMacApp, signMacAppWithIdentity } from './ci/lib.mjs';

const { execSync, spawnSync } = vi.hoisted(() => ({ execSync: vi.fn(), spawnSync: vi.fn() }));
vi.mock('node:child_process', async (original) => ({ ...await original(), execSync, spawnSync }));

let root, desktop, source, app, destination, addon;
const binding = 'olume-agent-net.node';

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'olume-agent-net-'));
  desktop = path.join(root, 'apps', 'desktop');
  source = path.join(desktop, 'resources');
  app = path.join(root, 'OLUME.app');
  destination = path.join(app, 'Contents', 'Resources');
  addon = path.join(source, 'agent-net', binding);
  fs.mkdirSync(path.dirname(addon), { recursive: true });
  for (const file of ['core.wasm', 'node-worker.mjs', 'relay.mjs', binding]) {
    fs.writeFileSync(path.join(source, 'agent-net', file), 'fixture');
  }
  fs.cpSync(source, destination, { recursive: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

it('passes the arm64 Apple target and the public resource name to the native builder', () => {
  spawnSync.mockImplementation((_cmd, args) => {
    expect(fs.existsSync(addon)).toBe(false);
    expect(args).toEqual([
      path.join(root, 'packages', 'agent-net-native', 'node', 'build.mjs'),
      '--target', 'aarch64-apple-darwin', '--out', addon,
    ]);
    fs.writeFileSync(addon, 'fixture');
    return { status: 0 };
  });
  stageAgentNetNative(desktop, 'darwin', 'arm64');
  expect(spawnSync).toHaveBeenCalledOnce();
  verifyPackagedAgentNet(source, destination);
});

it.each(['win32', 'darwin'])('blocks missing required native output for %s', (platform) => {
  vi.stubEnv('OLUME_REQUIRE_AGENT_NET_NATIVE', platform === 'win32' ? '0' : '1');
  spawnSync.mockReturnValue({ status: 0 });
  expect(() => stageAgentNetNative(desktop, platform, 'x64')).toThrow('empty or missing addon');
  expect(fs.existsSync(addon)).toBe(false);
});

it('allows WASM fallback but rejects a stale native addon from another target', () => {
  vi.stubEnv('OLUME_REQUIRE_AGENT_NET_NATIVE', '0');
  spawnSync.mockReturnValue({ status: 1 });
  stageAgentNetNative(desktop, 'darwin', 'arm64');
  expect(() => verifyPackagedAgentNet(source, destination)).toThrow(binding);
  fs.rmSync(path.join(destination, 'agent-net', binding));
  verifyPackagedAgentNet(source, destination);
});

it.each(['core.wasm', 'node-worker.mjs', 'relay.mjs', binding])('rejects a stale packaged %s', (file) => {
  fs.writeFileSync(path.join(destination, 'agent-net', file), 'stale');
  expect(() => verifyPackagedAgentNet(source, destination)).toThrow(file);
});

it.each([adhocSignMacApp, signMacAppWithIdentity])('signs the addon before the app in %s', (sign) => {
  execSync.mockImplementation((command) => {
    if (command.includes('/usr/bin/codesign ')) throw new Error('first signature');
  });
  expect(() => sign(app, 'helper', 'main', { signIdentity: 'fixture' })).toThrow('first signature');
  expect(execSync.mock.lastCall[0]).toContain(path.join(destination, 'agent-net', binding));
});
