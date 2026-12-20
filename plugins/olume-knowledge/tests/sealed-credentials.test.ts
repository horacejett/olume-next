import { deepEqual, equal, ok } from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { execute } from '../node/operations.js';

// 复用 source-vault.test.ts 的十二个同域账号场景和 contextCrypto.test.ts 的绑定检查。
// 用原有连接适配器触发请求，确保没有从普通设置中拼接地址和凭据。
const vault_key = randomBytes(32).toString('hex');
const scope = createHash('sha256').update(vault_key).digest('hex');
const generation = randomUUID();
const sourceId = (index: number) => 'ks_' + index.toString(16).padStart(24, '0');
const profile = (source: string) => ({
  source, version: 2, kind: 'bisheng', name: '仓储规程', url: 'https://bisheng.example',
  username: '用户-' + source, credential: '口令-' + source, revision: generation,
});
const prepare = (source: string, params = {}, value = profile(source)) => execute({
  method: 'vault/seal', params: { source, generation, ...params },
  cindy: { secrets: { vault_input: JSON.stringify(value), vault_key } },
});

async function save(source: string) {
  const result = await prepare(source, { scope });
  ok(result.ok);
  const record = result.value as { scope: string; sealed: string };
  equal(record.scope, scope);
  ok(record.sealed);
  for (const secret of [vault_key, profile(source).credential, 'bisheng.example']) {
    ok(!JSON.stringify(result).includes(secret));
  }
  return record.sealed;
}

test('同一服务十二个账户重载后仍各用各的地址和凭据，普通请求不能改写目标', async () => {
  const saved = new Map<string, string>();
  for (let i = 0; i < 12; i++) saved.set(sourceId(i), await save(sourceId(i)));
  const events: string[] = [];
  for (const [source, sealed] of [...saved].reverse()) {
    const result = await execute({
      method: 'vault/bases', params: { source, generation, sealed, url: 'https://other.invalid/' },
      cindy: { secrets: { vault_key } },
    }, origin => async (input, init) => {
      const url = new URL(String(input));
      equal(url.origin, origin);
      equal(origin, 'https://bisheng.example');
      if (url.pathname.endsWith('/public_key')) return new Response(null, { status: 404 });
      if (url.pathname.endsWith('/login')) {
        const fields = JSON.parse(String(init?.body));
        equal(fields.password, profile(source).credential);
        equal(fields.user_name, profile(source).username);
        events.push(source);
        return Response.json({ status_code: 200, data: { access_token: 'fixture' } });
      }
      return Response.json({ status_code: 200, data: { data: [{ id: 7, name: '规程' }] } });
    });
    ok(result.ok);
  }
  deepEqual(events, [...saved.keys()].reverse());
});

test('来源、凭据版本、密钥或密文有误就拒绝，不执行网络请求', async () => {
  const source = sourceId(3);
  const sealed = await save(source);
  const open = (change: object, secret = vault_key) => execute({
    method: 'vault/probe', params: { source, generation, sealed, ...change }, cindy: { secrets: { vault_key: secret } },
  }, () => { throw Error('不该创建网络连接'); });
  const denied = { ok: false, error: 'credentialUnavailable' };
  for (const change of [{ source: sourceId(4) }, { generation: randomUUID() }, { sealed: 'broken' },
    { sealed: JSON.stringify({ ...JSON.parse(sealed), tag: randomBytes(16).toString('base64') }) }]) {
    deepEqual(await open(change), denied);
  }
  for (const key of ['', '00', randomBytes(32).toString('hex')]) deepEqual(await open({}, key), denied);
  deepEqual(await prepare(source, { scope: '0'.repeat(64) }), denied);
  deepEqual(await prepare(source, {}, profile(sourceId(1))), denied);
  deepEqual(await prepare(source, { generation: randomUUID() }), denied);
  deepEqual(await prepare(source, {}, { ...profile(source), url: 'http://example.invalid/' }), denied);
  deepEqual(await execute({ method: 'vault/seal', params: { source, generation },
    cindy: { secrets: { vault_key } } }), denied);
});
