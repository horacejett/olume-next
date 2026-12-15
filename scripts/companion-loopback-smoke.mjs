// Node 22.22+ • node --experimental-transform-types scripts/companion-loopback-smoke.mjs ../OLume-cloud
// 只加载指定源码仓的 BOT 模块。不读取部署配置，不连接真实账号或设备。
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

if (!process.argv[2]) throw new Error('请指定 OLUME 云服务源码目录');
const root = resolve(import.meta.dirname, '..');
const entry = resolve(process.argv[2], 'services/companion-cloud/index.ts');
const { createCompanionCloud } = await import(pathToFileURL(entry).href);
const dir = await mkdtemp(join(tmpdir(), 'olume-companion-test-'));
const devices = new Set();
const allowed = new Set(['macmini', 'laptop']);
let owner;
let service;
let server;
try {
  service = createCompanionCloud({
    dataDir: join(dir, 'cloud'),
    region: 'cn',
    readAccountAuthorization: () => ({ active: true, generation: 1 }),
    authenticate: async token => {
      const match = /^(e2e[a-z0-9]+)@(macmini|laptop|studio)$/.exec(token);
      if (!match || (owner && owner !== match[1])) throw new Error('无效测试身份');
      const [, ownerId, deviceId] = match;
      owner ??= ownerId;
      devices.add(deviceId);
      return { ownerId, deviceId, region: 'cn', sessionId: 'synthetic-' + deviceId, expiresAt: Date.now() + 3600000 };
    },
    canUseHomeDevice: async (principal, target) =>
      principal.ownerId === owner && devices.has(target) && allowed.has(principal.deviceId) && allowed.has(target),
  });
  server = createServer((req, res) => {
    void service.handleHttp(req, res).then(handled => {
      if (!handled) res.writeHead(404).end();
    }).catch(() => res.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = 'http://127.0.0.1:' + server.address().port;
  const child = spawn(process.execPath, [
    join(root, 'node_modules/vitest/vitest.mjs'), 'run', '--project', 'standard', '--no-cache',
    'src/main/companion-cloud/__tests__/twoDevices.harness.test.ts',
  ], {
    cwd: join(root, 'apps/desktop'),
    env: { PATH: process.env.PATH, HOME: dir, TMPDIR: dir, XDT_ISOLATED: '1', OLUME_CHAT_LOOPBACK_URL: url },
    stdio: 'inherit',
  });
  const [code] = await once(child, 'exit');
  if (code !== 0 || devices.size !== 3) throw new Error('BOT 双设备回环验证未完成');
} finally {
  server?.close();
  server?.closeAllConnections();
  await service?.close();
  await rm(dir, { recursive: true, force: true });
}
