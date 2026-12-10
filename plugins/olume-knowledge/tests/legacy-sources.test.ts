import { deepEqual, equal, ok, throws } from 'node:assert/strict';
import { test } from 'node:test';
import { importLegacySources, parseLegacySources } from '../legacy-sources.js';

const old = (sources: unknown[]) => JSON.stringify({ version: 1, sources });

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
