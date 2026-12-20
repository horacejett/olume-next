import { deepEqual, equal, ok, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { importLegacySources, parseLegacySources } from '../legacy-sources.js';

const old = (sources: unknown[]) => JSON.stringify({ version: 1, sources });

test('导入毕昇草稿按主机预选网络，HTTP 或自定义端口不代表局域网，也不代表已授权', () => {
  const addresses = [
    'http://93.184.216.34:3001', 'http://cloud.example', 'https://cloud.example:8443',
    'http://127.0.0.1:3001', 'http://kb.internal:3001', 'https://192.168.1.10:3001', 'http://[::1]:3001',
  ];
  const drafts = parseLegacySources(old(addresses.map(baseUrl => ({
    type: 'bisheng', baseUrl, publicOrigin: baseUrl, privateOrigin: baseUrl, enabled: true,
  }))));
  deepEqual(drafts.map(row => row?.local), [false, false, false, true, true, true, true]);
  ok(drafts.every(row => row && !('publicOrigin' in row) && !('privateOrigin' in row)));
});

test('legacy knowledge import projects metadata without credentials or network activity', async () => {
  let state: Record<string, unknown> = { version: 1, connections: {
    bisheng: { state: 'ready', name: 'Current', url: 'https://current.example/' },
  }, keep: true };
  const fetcher = async (path: string, init?: RequestInit) => {
    equal(path, '/kv');
    if (init?.method === 'PUT') state = JSON.parse(String(init.body));
    return Response.json(state);
  };
  const lock = { request: (_name: string, options: { mode: string }, operation: () => Promise<unknown>) => {
    equal(options.mode, 'exclusive');
    return operation();
  } };
  const disabled = { type: 'bisheng', baseUrl: 'http://kb.internal:3080', name: 'Operations', username: 'staff',
    enabled: false, encryptedCredential: 'excluded-old-secret', credential: 'excluded-plaintext' };
  const file = new File([old([
    disabled, disabled,
    { type: 'gbrain', baseUrl: 'https://graph.example/mcp', name: 'Graph', enabled: true },
    { type: 'gbrain', baseUrl: 'https://user:excluded-embedded@graph.example/mcp' },
    { type: 'gbrain', baseUrl: 'https://graph.example/mcp?token=excluded-query' },
  ])], 'knowledge-sources.json');
  deepEqual(await importLegacySources(file, fetcher, lock), { imported: 2, skipped: 3 });
  const [one, two] = Object.keys(state.connections as object).filter(id => /^ks_[a-f0-9]{24}$/u.test(id));
  deepEqual(state, { version: 1, connections: {
    bisheng: { state: 'ready', name: 'Current', url: 'https://current.example/' },
    [one]: { kind: 'bisheng', name: 'Operations', url: 'http://kb.internal:3080/', username: 'staff', local: true,
      startDisabled: true, state: 'draft' },
    [two]: { kind: 'gbrain', name: 'Graph', url: 'https://graph.example/mcp', local: false, startDisabled: false, state: 'draft' },
  }, keep: true });
  ok(!JSON.stringify(state).includes('excluded'));
  deepEqual(await importLegacySources(file, fetcher, lock), { imported: 0, skipped: 5 });
  throws(() => parseLegacySources('{"version":2,"sources":[]}'), { message: 'invalidImport' });
});

test('旧库同址不同账号保留独立草稿，重复导入不覆盖原配置', async () => {
  let state = { connections: { bisheng: { state: 'ready', generation: 'untouched' } } };
  const fetcher = async (path: string, init?: RequestInit) => {
    equal(path, '/kv');
    if (init?.method === 'PUT') state = JSON.parse(String(init.body));
    return Response.json(state);
  };
  const locks = { request: (_name: string, _options: unknown, operation: () => Promise<unknown>) => operation() };
  const file = new File([old(Array.from({ length: 12 }, (_, index) => ({
    id: '11111111-1111-1111-1111-' + (index + 1).toString(16).padStart(12, '0'),
    type: 'gbrain', baseUrl: 'https://shared.example/mcp', name: `组织 ${index + 1}`,
    enabled: index !== 11, encryptedCredential: 'must-not-be-copied',
  })))], 'knowledge-sources.json');
  deepEqual(await importLegacySources(file, fetcher, locks), { imported: 12, skipped: 0 });
  deepEqual(await importLegacySources(file, fetcher, locks), { imported: 0, skipped: 12 });
  equal(state.connections.bisheng.generation, 'untouched');
  const drafts = Object.values(state.connections).slice(1) as unknown as Record<string, unknown>[];
  equal(drafts.length, 12);
  ok(drafts.every(entry => entry.state === 'draft' && !entry.credential));
  equal(drafts.find(entry => entry.name === '组织 12').startDisabled, true);
});
