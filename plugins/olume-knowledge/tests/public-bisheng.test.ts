import { deepEqual, equal, notEqual, ok, rejects, throws } from 'node:assert/strict';
import { generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { resolvePinnedHostnameWithPolicy, type LookupFn } from '../../../packages/browser-control-runtime/src/_generated/leaf/src/infra/net/ssrf.js';
import { execute } from '../node/operations.js';
import { approvedEndpoint, providerFetch } from '../node/transport.js';

const source = 'ks_' + '2'.repeat(24);
const generation = randomUUID();
const vault_key = randomBytes(32).toString('hex');
const origin = 'http://kb.example:3042';
const account = {
  source, version: 2, revision: generation, kind: 'bisheng', url: origin + '/api/v1',
  publicOrigin: origin, username: 'fixture', credential: 'fixture-only',
};
const envelope = (data: unknown) => Response.json({ status_code: 200, data });
// 与旧版毕昇适配器测试一致，使用本地生成的 512 位 PKCS#1 公钥。
const { publicKey } = generateKeyPairSync('rsa', {
  modulusLength: 512, publicKeyEncoding: { format: 'pem', type: 'pkcs1' },
});

function seal(changes: object = {}) {
  const vault_input = JSON.stringify({ ...account, ...changes });
  return execute({ method: 'vault/seal', params: { source, generation }, cindy: { secrets: { vault_key, vault_input } } });
}

async function session(changes: object = {}) {
  const reply = await seal(changes);
  ok(reply.ok);
  const { sealed } = reply.value as { sealed: string };
  return (method: string, fetch: typeof globalThis.fetch) => execute({
    method: 'vault/' + method, params: { source, generation, sealed, nodeId: '7:11', publicOrigin: 'https://other.example' },
    cindy: { secrets: { vault_key } },
  }, () => fetch);
}

test('仅允许明确绑定来源、协议、主机和端口的毕昇 V2 公网连接', async () => {
  for (const change of [
    { publicOrigin: undefined }, { publicOrigin: '' }, { publicOrigin: origin + '/' }, { publicOrigin: 'https://kb.example:3042' },
    { publicOrigin: 'http://kb.example:3043' }, { privateOrigin: origin }, { version: 1 }, { kind: 'gbrain' },
    { url: origin + '/?password=hidden' }, { url: 'http://user@kb.example:3042' },
  ]) deepEqual(await seal(change), { ok: false, error: 'credentialUnavailable' });
  const custom = 'https://kb.example:8443';
  ok((await seal({ publicOrigin: custom, url: custom })).ok);
  throws(() => approvedEndpoint(custom));
  throws(() => providerFetch(origin, { local: true, publicOrigin: origin }));
  const fetch = providerFetch(origin, { publicOrigin: origin });
  await rejects(fetch('http://kb.example:3043/'), /invalidConnection/);
  await rejects(fetch('https://kb.example:3042/'), /invalidConnection/);
});

test('公网拒绝私网、元数据、保留地址和混合 DNS 结果', async () => {
  for (const host of ['127.1', '10.0.0.1', '172.16.2.3', '192.168.0.1', '[::1]', '[::ffff:10.0.0.1]',
    '[fd00:ec2::254]', '169.254.169.254', '100.100.100.200', 'metadata.google.internal',
    'localhost', 'kb.local', '198.18.0.1', '224.0.0.1', '0.0.0.0']) {
    const url = new URL('http://' + host + ':3042').origin;
    deepEqual(await seal({ url, publicOrigin: url }), { ok: false, error: 'credentialUnavailable' });
  }
  const lookupFn = (async () => [{ address: '8.8.8.8', family: 4 }, { address: '10.0.0.1', family: 4 }]) as unknown as LookupFn;
  await rejects(resolvePinnedHostnameWithPolicy('kb.example', { lookupFn }), /Blocked/);
});

test('公网 HTTP 先加密登录，再用令牌只读探测，禁止通过预览跨源', async () => {
  const run = await session();
  const paths: string[] = [];
  let preview = '/document.pdf';
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    equal(url.origin, origin);
    paths.push(url.pathname);
    if (url.pathname.endsWith('/public_key')) return envelope({ public_key: publicKey });
    if (url.pathname.endsWith('/login')) {
      const { user_name, password } = JSON.parse(String(init?.body));
      equal(user_name, account.username);
      notEqual(password, account.credential);
      equal(Buffer.from(password, 'base64').length, 64);
      return envelope({ access_token: 'fixture-token' });
    }
    equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token');
    if (url.pathname.endsWith('/file_share')) return envelope({ original_url: preview });
    if (url.pathname.includes('/file_list/')) return envelope({ data: [{ id: 11, file_name: '文档' }], total: 1 });
    equal(url.searchParams.get('page_size'), '1');
    return envelope({ data: [] });
  };
  deepEqual(await run('probe', fetch), { ok: true, value: true });
  deepEqual(paths, ['/api/v1/user/public_key', '/api/v1/user/login', '/api/v1/knowledge']);
  deepEqual(await run('preview', fetch), { ok: true, value: origin + preview });
  preview = 'https://other.example/document.pdf';
  deepEqual(await run('preview', fetch), { ok: false, error: 'operationFailed' });
});

test('公网 HTTP 公钥缺失、握手异常、密钥无效或加密失败时，登录请求次数为零', async () => {
  const otherKey = generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });
  for (const { getKey, credential } of [
    { getKey: () => new Response(null, { status: 404 }) }, { getKey: () => { throw new Error('timeout'); } },
    { getKey: () => envelope({}) }, { getKey: () => envelope({ public_key: 'malformed' }) },
    { getKey: () => envelope({ public_key: otherKey }) },
    { getKey: () => envelope({ public_key: publicKey }), credential: 'X'.repeat(54) },
  ]) {
    const run = await session({ credential: credential ?? account.credential });
    const requests: string[] = [];
    const result = await run('probe', async input => {
      requests.push(String(input));
      return getKey();
    });
    deepEqual(requests, [origin + '/api/v1/user/public_key']);
    deepEqual(result, { ok: false, error: 'connectionFailed' });
  }
});

test('公网 HTTPS 自定义端口保留原版兼容登录，不能从普通请求改写地址', async () => {
  const custom = 'https://kb.example:8443';
  const run = await session({ publicOrigin: custom, url: custom });
  const result = await run('probe', async (input, init) => {
    const url = new URL(String(input));
    equal(url.origin, custom);
    if (url.pathname.endsWith('/public_key')) return new Response(null, { status: 404 });
    if (url.pathname.endsWith('/login')) {
      equal(JSON.parse(String(init?.body)).password, account.credential);
      return envelope({ access_token: 'fixture-token' });
    }
    equal(new Headers(init?.headers).get('authorization'), 'Bearer fixture-token');
    return envelope({ data: [] });
  });
  deepEqual(result, { ok: true, value: true });
});

test('同源跳转也不跟随，沿用单次请求流程', async () => {
  const requests: string[] = [];
  const server = createServer((request, response) => {
    requests.push(request.url ?? '');
    response.writeHead(302, { Location: '/unexpected' });
    response.end();
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    ok(address && typeof address === 'object');
    const local = 'http://127.0.0.1:' + address.port;
    await rejects(providerFetch(local, { local: true })(local + '/start'), /redirectNotAllowed/);
    deepEqual(requests, ['/start']);
  } finally {
    server.close();
  }
});
