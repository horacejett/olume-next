import { deepEqual, equal, ok, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { importLegacySources, parseLegacySources } from '../legacy-sources.js';
import { handleKnowledgeSourceVault, KNOWLEDGE_SOURCE_VAULT_PATH } from '../../../apps/desktop/src/main/cindy-brain/knowledgeSourceVault.js';

const old = (sources: unknown[]) => JSON.stringify({ version: 1, sources });

test('legacy knowledge import projects metadata without credentials or network activity', async () => {
  let state: Record<string, unknown> = { version: 1, connections: {
    bisheng: { state: 'ready', name: 'Current', url: 'https://current.example/' },
  }, keep: true };
  const fetcher = async (path: string, init?: RequestInit) => {
    if (path === '/secrets/knowledge-sources') return new Response(null, { status: 404 });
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
  deepEqual(state, { version: 1, connections: {
    bisheng: { state: 'ready', name: 'Current', url: 'https://current.example/' },
    source1: { kind: 'bisheng', name: 'Operations', url: 'http://kb.internal:3080/', username: 'staff', local: true,
      startDisabled: true, state: 'draft' },
    gbrain: { kind: 'gbrain', name: 'Graph', url: 'https://graph.example/mcp', local: false, startDisabled: false, state: 'draft' },
  }, keep: true });
  ok(!JSON.stringify(state).includes('excluded'));
  deepEqual(await importLegacySources(file, fetcher, lock), { imported: 0, skipped: 5 });
  throws(() => parseLegacySources('{"version":2,"sources":[]}'), { message: 'invalidImport' });
});

test('legacy import preserves separate same-address entries and leaves all four configured slots intact', async () => {
  const vault = new Map<string, string>();
  const state = { connections: Object.fromEntries(['bisheng', 'gbrain', 'source1', 'source2'].map((source, index) => [source, {
    state: 'ready', url: `https://existing-${index}.example/`, kind: index === 0 ? 'bisheng' : 'gbrain',
  }])) };
  const fetcher = async (pathname: string, init?: RequestInit) => {
    if (pathname === '/kv') {
      equal(init?.method, undefined);
      return Response.json(state);
    }
    ok(pathname.startsWith(KNOWLEDGE_SOURCE_VAULT_PATH));
    const out = await handleKnowledgeSourceVault({
      pathname, method: init?.method ?? 'GET', readBodyText: async () => String(init?.body),
      isCurrent: () => true,
      confirm: async () => { throw Error('an import draft cannot request network authorization'); },
      vault: {
        keys: () => [...vault.keys()],
        read: source => vault.get(source) ?? null,
        write: (source, value) => { vault.set(source, value); return true; },
        remove: () => { throw Error('an import cannot delete a source'); },
      },
    });
    return new Response(out.body, { status: out.status });
  };
  const locks = { request: (_name: string, _options: unknown, operation: () => Promise<unknown>) => operation() };
  const file = new File([old(Array.from({ length: 12 }, (_, index) => ({
    id: '11111111-1111-1111-1111-' + (index + 1).toString(16).padStart(12, '0'),
    type: 'gbrain', baseUrl: 'https://shared.example/mcp', name: `组织 ${index + 1}`,
    enabled: index !== 11, encryptedCredential: 'must-not-be-copied',
  })))], 'knowledge-sources.json');
  deepEqual(await importLegacySources(file, fetcher, locks), { imported: 12, skipped: 0 });
  deepEqual(await importLegacySources(file, fetcher, locks), { imported: 0, skipped: 12 });
  equal(vault.size, 12);
  const drafts = [...vault.values()].map(value => JSON.parse(value));
  ok(drafts.every(entry => entry.state === 'draft' && !entry.credential));
  equal(drafts.find(entry => entry.name === '组织 12').startDisabled, true);
});
