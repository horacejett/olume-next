// 复用独立云的 bot-worker.test.ts 和 authorizationTestHarness.ts，仅提供本次合成身份。
import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { once } from 'node:events';

const source = process.env.OLUME_CLOUD_SOURCE;
const directory = path.join(process.cwd(), 'bot');
assert.ok(process.send && path.isAbsolute(source));
const load = name => import(pathToFileURL(path.join(source, 'services', name)).href);
const { createBotWorker, createScopedBotWorkerAuthorization } = await load('bot-worker.ts');
const { botOwnerKey } = await load('bot-owner-key.ts');
const { migrateBotStorage } = await load('companion-cloud/storage-migration.ts');

async function authenticate(token) {
  assert.ok(['one:a', 'two:a', 'two:b'].includes(token));
  const [ownerId, deviceId] = token.split(':');
  return { ownerId, deviceId, sessionId: token, region: 'cn', expiresAt: Date.now() + 3600000 };
}
const authorization = createScopedBotWorkerAuthorization({
  authenticate,
  async check() {},
  async canUseHomeDevice(principal, id) { return id === principal.deviceId; },
  async readAccountProfile({ ownerId, region }) {
    return { ownerId, region, displayName: ownerId, avatarUrl: null };
  },
  async readAuthorizations(token, keys) {
    const principal = await authenticate(token);
    return { principal, authorizations: keys.map(ownerKey => ({ ownerKey, access: { active: true, generation: 1 } })) };
  },
}, botOwnerKey);
const options = {
  publicBaseUrl: 'http://127.0.0.1', region: 'cn', dataDirectory: directory,
  port: 0, drainTimeoutMs: 250, authorization,
};
const origin = worker => 'http://127.0.0.1:' + worker.server.address().port;
if (!existsSync(directory)) {
  mkdirSync(directory, { mode: 0o700 });
  const seed = await createBotWorker(options);
  try {
    const headers = { authorization: 'Bearer one:a' };
    const get = route => globalThis.fetch(origin(seed) + route, { headers, redirect: 'error' });
    assert.equal((await get('/v1/me')).status, 200);
    assert.equal((await get('/v1/inbox/settings')).status, 404);
  } finally {
    await seed.close();
  }
  migrateBotStorage('import', directory);
}
migrateBotStorage('check', directory);
const worker = await createBotWorker({ ...options, storageEngine: 'sqlite', peerInbox: true });
try {
  assert.equal((await globalThis.fetch(origin(worker) + '/readyz', { redirect: 'error' })).status, 200);
  process.send({ port: worker.server.address().port });
  await once(process, 'disconnect');
} finally {
  await worker.close();
  migrateBotStorage('check', directory);
}
