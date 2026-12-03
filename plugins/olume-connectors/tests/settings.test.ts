import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { expect, it } from 'vitest';
import { handleGhostSecretsRequest } from '../../../apps/desktop/src/main/cindy-brain/runtime/ghostSecretsEndpoint';
import * as connectionStateModule from '../connection-state.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = readFileSync(`${root}settings.js`, 'utf8').replace(
  "import { CONNECTION_LOCK, changeConnection, readConnectionState, readyGeneration } from './connection-state.js';",
  'const { CONNECTION_LOCK, changeConnection, readConnectionState, readyGeneration } = connectionStateModule;',
);

it('实际设置页经原 Host /secrets 收单，UUID/Key 同存保险库；只给 /kv 非秘密代次', async () => {
  const dom = new JSDOM(readFileSync(`${root}settings.html`, 'utf8'));
  const stored = new Map<string, string>();
  const published: unknown[] = [];
  let state = {};
  let failStore = false;
  let queued: Promise<unknown> = Promise.resolve();
  const locks = { request: (_name: string, _options: unknown, callback: () => Promise<unknown>) => {
    const pending = queued.then(callback); queued = pending.catch(() => {}); return pending;
  } };
  const fetcher = async (path: string, options?: RequestInit) => {
    if (path === '/kv') {
      if (options?.method === 'PUT') {
        state = JSON.parse(String(options.body)); published.push(state); return new Response(null, { status: 204 });
      }
      return Response.json(state);
    }
    const result = await handleGhostSecretsRequest({
      method: options?.method ?? 'GET', pathname: path, readBodyText: async () => String(options?.body ?? ''),
      ghostId: 'olume-connectors', userSecretKeys: ['abstract_api_key'],
      vault: {
        saved: (_id, key) => stored.has(key), tail: () => null,
        store: (_id, key, value) => { if (failStore) return false; stored.set(key, value); return true; },
        remove: (_id, key) => { stored.delete(key); },
      },
    });
    if (result.body) published.push(JSON.parse(result.body));
    return new Response(result.body ?? null, { status: result.status });
  };
  runInNewContext(source, { document: dom.window.document, fetch: fetcher,
    navigator: { locks }, crypto, connectionStateModule });
  const input = dom.window.document.getElementById('api-key') as HTMLInputElement;
  const form = dom.window.document.getElementById('credentials')!;
  const status = dom.window.document.getElementById('credential-status')!;
  try {
    await expect.poll(() => status.textContent).toBe('尚未保存 API Key');
    input.value = 'synthetic-key-1234';
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    expect(input.value).toBe('');
    await expect.poll(() => status.textContent).toBe('API Key 已保存');
    const first = JSON.parse(stored.get('abstract_api_key')!);
    expect(first.apiKey).toBe('synthetic-key-1234');
    expect(first.generation).toBe(connectionStateModule.readyGeneration(state, 'abstract'));
    expect(JSON.stringify(published)).not.toContain('synthetic-key-1234');

    input.value = 'replacement-key-1234';
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await expect.poll(() => JSON.parse(stored.get('abstract_api_key')!).generation).not.toBe(first.generation);
    await expect.poll(() => (dom.window.document.getElementById('save') as HTMLButtonElement).disabled).toBe(false);
    const replacement = JSON.parse(stored.get('abstract_api_key')!);
    expect(replacement.apiKey).toBe('replacement-key-1234');

    failStore = true; input.value = 'failed-key-1234';
    form.dispatchEvent(new dom.window.Event('submit', { cancelable: true }));
    await expect.poll(() => status.textContent).toBe('API Key 未保存，请重新输入。');
    expect(JSON.parse(stored.get('abstract_api_key')!).generation).toBe(replacement.generation);
    expect(connectionStateModule.readyGeneration(state, 'abstract')).toBeUndefined();
    expect(JSON.stringify(published)).not.toContain('replacement-key-1234');
    expect(JSON.stringify(published)).not.toContain('failed-key-1234');

    dom.window.document.getElementById('remove')!.dispatchEvent(new dom.window.Event('click'));
    await expect.poll(() => stored.size).toBe(0);
    await expect.poll(() => status.textContent).toBe('尚未保存 API Key');
  } finally { dom.window.close(); }
});
