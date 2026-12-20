import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createConnectorRuntime } from '@oomol-lab/open-connector';
import { expect, it } from 'vitest';
import { withGateway } from '../src/gateway.js';

it('回环请求进入官方 OAuth、SDK 和 MCP 路由，外部不取得管理权限', async () => {
  const root = await mkdtemp(join(tmpdir(), 'olume-connectors-test-'));
  const key = () => randomBytes(32).toString('hex');
  const options = {
    dataDir: join(root, 'connector'), publicOrigin: 'http://127.0.0.1:44973',
    encryptionKey: key(), adminToken: key(), runtimeToken: key(), runLimit: 5,
  };
  const platform = await withGateway(options, createConnectorRuntime);
  try {
    const url = platform.origin;
    const result = await platform.fetch(new Request(url + '/api/runtime-tokens', {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + options.adminToken },
      body: JSON.stringify({ name: '仅测试', allowedActions: ['hackernews.get_item'] }),
    }));
    expect(result.status).toBe(200);
    const { token } = await result.json();
    const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
    const callback = await fetch(url + '/oauth/callback?state=unissued&code=unissued');
    expect(callback.status).toBe(400);
    expect(await callback.json()).toMatchObject({ error: { code: 'invalid_oauth_state' } });
    expect((await fetch(url + '/api/connections', { headers })).status).toBe(404);
    expect((await fetch(url + '/v1/actions')).status).toBe(401);
    expect((await fetch(url + '/v1/actions/hackernews.get_item', { headers })).status).toBe(200);
    const schemaError = await fetch(url + '/v1/actions/hackernews.get_item', {
      method: 'POST', headers, body: JSON.stringify({ input: {} }),
    });
    expect(schemaError.status).toBe(400);
    expect(await schemaError.json()).toMatchObject({ success: false });
    const initialize = await fetch(url + '/mcp', {
      method: 'POST', headers: { ...headers, accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize',
        params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }),
    });
    expect(initialize.status).toBe(200);
    expect(await initialize.text()).toContain('serverInfo');
  } finally {
    await platform.close();
    await rm(root, { recursive: true, force: true });
  }
});
