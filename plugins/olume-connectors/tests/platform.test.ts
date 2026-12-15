import { randomUUID } from 'node:crypto';
import { Server, get } from 'node:http';
import { describe, expect, it, vi } from 'vitest';
import { createPlatformService } from '../src/platform.js';
import { connectorActionId } from '../src/action-id.js';

const directory = process.platform === 'win32' ? 'C:\\connector-test' : '/synthetic/connector-test';
const authority = { dataDir: directory, key: 'a'.repeat(64) };
const accounts = [
  { id: '9ed87162-7495-4a79-8bfc-aeea355a7dda', service: 'abstract', connectionName: 'team-alpha', configured: true },
  { id: '901333f2-3f4b-4fc3-86d2-3eecd51fa851', service: 'abstract', connectionName: 'team-beta', configured: true },
];
const action = { action: 'abstract.validate_email', input: { email: 'fixture@example.com' } };

function fixture(version = '22.23.4') {
  const request = vi.fn(async (input: Request) => {
    const path = new URL(input.url).pathname;
    if (path === '/api/providers') return Response.json([
      { service: 'abstract', displayName: 'Abstract', categories: ['Developer Tools'], categoryDisplayNames: { 'Developer Tools': '开发工具' }, authTypes: ['api_key'], actions: [{}] },
      { service: 'github', displayName: 'GitHub', categories: ['Developer Tools'], categoryDisplayNames: { 'Developer Tools': '开发工具' }, authTypes: ['oauth2'], actions: [{ id: 'github.list_repos' }] },
    ]);
    if (path === '/api/actions/search') {
      expect(new URL(input.url).searchParams.get('q')).toBe('list repositories');
      expect(new URL(input.url).searchParams.get('limit')).toBe('50');
      return Response.json([{ id: 'github.list_repos', service: 'github', name: 'List repositories',
        operationType: 'read', inputSchema: { type: 'object' }, metadata: 'omit from search' }]);
    }
    if (path === '/api/actions/github.list_repos') return Response.json({
      id: 'github.list_repos', service: 'github',
      inputSchema: { type: 'object', required: ['owner'], properties: {
        owner: { type: 'string', description: 'Repository owner' }, max: { type: 'integer' },
      } },
      outputSchema: { type: 'array' },
    });
    if (path === '/api/providers/github') return Response.json({
      service: 'github', actions: [{ id: 'github.list_repos', operationType: 'read' }],
    });
    if (path === '/api/connections') return Response.json(accounts.map(row => ({ ...row, authType: 'api_key', private: 'never expose' })));
    if (path === '/api/connections/abstract' && input.method === 'PUT') {
      expect(await input.json()).toMatchObject({ values: { apiKey: 'fake-saved-key' } });
      return Response.json({ ...accounts[0], authType: 'api_key', private: 'never expose' });
    }
    if (path === '/v1/actions/abstract.validate_email') {
      const params = await input.json();
      return Response.json({ id: input.headers.get('x-oo-connector-app-id'), name: params.connectionName });
    }
    return Response.json({}, { status: 404 });
  });
  const start = vi.fn(async () => ({ fetch: request, close: vi.fn() }));
  return { service: createPlatformService(start, version), start, request };
}

describe('完整连接工作台', () => {
  // integration：原串行授权未覆盖并发首开。改用系统分配的回环端口，两个状态应共享一个回调入口。
  it('授权监听失败后可重试，并发申请的两个回调各生效一次', async () => {
    const listen = Server.prototype.listen;
    const servers: Server[] = [];
    const binding = vi.spyOn(Server.prototype, 'listen').mockImplementation(function (this: Server, ...args) {
      servers.push(this);
      if (servers.length === 1) {
        queueMicrotask(() => this.emit('error', new Error('EADDRINUSE')));
        return this;
      }
      return Reflect.apply(listen, this, [0, '127.0.0.1', args.at(-1)]);
    });
    const { service, request } = fixture();
    const start = () => service.handle('connector-platform/oauth-start', { provider: 'github' }, authority);
    try {
      await expect(start()).rejects.toThrow('EADDRINUSE');
      request.mockImplementation(async input => {
        const url = new URL(input.url);
        if (url.pathname === '/oauth/callback') return new Response('ok');
        const remote = new URL('https://example.invalid/oauth');
        remote.searchParams.set('state', randomUUID());
        remote.searchParams.set('redirect_uri', url.origin + '/oauth/callback');
        return Response.json({ authorizationUrl: remote.href });
      });
      const links = await Promise.all([start(), start()]) as { url: string }[];
      const address = servers[1]!.address();
      if (!address || typeof address === 'string') throw new Error('回环监听未就绪');
      const callback = (url: string) => new Promise<number | undefined>((resolve, reject) => {
        const state = new URL(url).searchParams.get('state');
        get({ host: '127.0.0.1', port: address.port, path: '/oauth/callback?state=' + state,
          headers: { host: '127.0.0.1:44973' } }, response => {
          response.resume();
          resolve(response.statusCode);
        }).on('error', reject);
      });
      for (const { url } of links) {
        expect(await callback(url)).toBe(200);
        expect(await callback(url)).toBe(404);
      }
      expect(servers).toHaveLength(2);
    } finally {
      binding.mockRestore();
      for (const server of servers) if (server.listening) server.close();
      await service.close();
    }
  });

  it('按类别和关键词搜索，连接目录只投影非秘密字段', async () => {
    const { service, start } = fixture();
    try {
      const dir = await service.handle('connector-platform/providers', { query: 'GitHub', category: 'Developer Tools' }, authority);
      expect(dir).toMatchObject({ total: 1, categoryLabels: { 'Developer Tools': '开发工具' }, entries: [{ id: 'github', actionIds: ['github.list_repos'] }] });
      await expect(service.handle('connector-platform/schema', { provider: 'github' }, authority))
        .resolves.toMatchObject({ provider: 'github', actions: [{ id: 'github.list_repos', operationType: 'read' }] });
      const result = await service.handle('connector-platform/connections', {}, authority);
      expect(result).toMatchObject([{ id: accounts[0]!.id }, { id: accounts[1]!.id }]);
      expect(JSON.stringify(result)).not.toContain('never expose');
      expect(start).toHaveBeenCalledTimes(1);
    } finally { await service.close(); }
  });

  it('使用宿主可信存储与本次收单，不从工具参数或另一操作读取凭据', async () => {
    const { service, request } = fixture();
    const operationId = randomUUID();
    const args = { provider: 'abstract', authType: 'api_key', operationId };
    const input = JSON.stringify({ operationId, values: { apiKey: 'fake-saved-key' } });
    try {
      await expect(service.handle('connector-platform/connect', args, { ...authority, input }))
        .resolves.toMatchObject({ id: accounts[0]!.id });
      await expect(service.handle('connector-platform/connect', { ...args, operationId: randomUUID() }, { ...authority, input }))
        .rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
      await expect(service.handle('connector-platform/connect', args, { ...authority, input }))
        .rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
      expect(request).toHaveBeenCalledTimes(1);
      await expect(service.handle('connector-platform/connections', {}, { ...authority, key: 'b'.repeat(64) }))
        .rejects.toMatchObject({ code: 'INSTANCE_CHANGED' });
    } finally { await service.close(); }
  });

  it('同一平台两个账号按不透明 ID 精确执行，连接失效拒绝调用', async () => {
    const { service, request } = fixture();
    try {
      for (const account of accounts) {
        await expect(service.handle('connector-platform/run', { ...action, connection: account.id }, authority))
          .resolves.toEqual({ id: account.id, name: account.connectionName });
      }
      await expect(service.handle('connector-platform/run', { ...action, connection: randomUUID() }, authority))
        .rejects.toMatchObject({ code: 'CONNECTION_GONE' });
      expect(request.mock.calls.filter(([req]) => new URL(req.url).pathname.startsWith('/v1/actions/')))
        .toHaveLength(2);
    } finally { await service.close(); }
  });

  it('严格按上游 Node 支持线判断，旧 Host 不加载升级运行库', async () => {
    const { service, start } = fixture('22.22.3');
    await expect(service.handle('connector-platform/providers', {}, authority))
      .rejects.toMatchObject({ code: 'RUNTIME_UPDATE_REQUIRED' });
    expect(start).not.toHaveBeenCalled();
  });
});

it('手动调用要求已连接的明确账号，匿名公开操作独立选源', async () => {
  const request = vi.fn(async (input: Request) => {
    const path = new URL(input.url).pathname;
    if (path === '/api/providers/abstract') return Response.json({ authTypes: ['api_key'] });
    if (path === '/api/providers/hackernews') return Response.json({ authTypes: ['no_auth'] });
    if (path === '/api/connections') return Response.json(accounts);
    if (path.startsWith('/v1/actions/')) {
      const params = await input.json();
      const id = input.headers.get('x-oo-connector-app-id');
      return Response.json({ success: true, data: { id, name: params.connectionName }, metadata: { profile: 'private' } });
    }
    if (path === '/api/runs') return Response.json({ items: [], nextCursor: new URL(input.url).searchParams.get('cursor') });
    return Response.json({}, { status: 404 });
  });
  const service = createPlatformService(async () => ({ fetch: request, close: vi.fn() }), '24.23.0');
  try {
    const manual = { ...action, manual: true };
    for (const connection of [undefined, null, 'revoked']) {
      await expect(service.handle('connector-platform/run', { ...manual, connection }, authority))
        .rejects.toMatchObject({ code: 'CONNECTION_GONE' });
    }
    expect(request.mock.calls.filter(([req]) => new URL(req.url).pathname.startsWith('/v1/actions/'))).toHaveLength(0);
    await expect(service.handle('connector-platform/run', { ...manual, connection: accounts[1]!.id }, authority))
      .resolves.toEqual({ output: { id: accounts[1]!.id, name: accounts[1]!.connectionName } });
    await expect(service.handle('connector-platform/run', {
      action: 'hackernews.get_item', input: { id: 42 }, manual: true, connection: null,
    }, authority)).resolves.toMatchObject({ output: { id: null, name: /^olume-public-/ } });
    const cursor = encodeURIComponent(JSON.stringify({ startedAt: '2026-12-10T06:00:00.000Z', id: randomUUID() }));
    await expect(service.handle('connector-platform/history', { service: 'abstract', cursor }, authority))
      .resolves.toEqual({ items: [], nextCursor: cursor });
    const history = new URL(request.mock.calls.at(-1)![0].url);
    expect(history.searchParams.get('service')).toBe('abstract');
    expect(history.searchParams.get('limit')).toBe('30');
  } finally { await service.close(); }
});

it('使用官方只读操作搜索和 Schema，从工具及本地参数说明省去不相关字段', async () => {
  const { service, request } = fixture();
  try {
    await expect(service.handle('connector-platform/schema', { query: ' list repositories ' }, authority))
      .resolves.toEqual({ entries: [{
        id: 'github.list_repos', service: 'github', name: 'List repositories', operationType: 'read',
      }] });
    await expect(service.handle('connector-platform/schema', { query: 'q'.repeat(257) }, authority))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(service.handle('connector-platform/schema', { query: 'q', provider: 'github' }, authority))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(service.handle('connector-platform/schema', { action: 'github.list_repos', preview: true }, authority))
      .resolves.toMatchObject({
        exampleInput: { owner: '' },
        parameters: [
          { name: 'owner', type: 'string', description: 'Repository owner', required: true },
          { name: 'max', type: 'integer', description: '', required: false },
        ],
        outputSchema: { type: 'array' },
      });
    expect(request.mock.calls.every(([call]) => call.method === 'GET')).toBe(true);
    expect(request.mock.calls).toHaveLength(2);
  } finally { await service.close(); }
});

it('按上游目录接受命名空间和大小写，不放宽路径语法', () => {
  expect(connectorActionId.test('googledrive.changes.getStartPageToken')).toBe(true);
  expect(connectorActionId.test('dokploy.admin-setupMonitoring')).toBe(true);
  expect(connectorActionId.test('github...repos')).toBe(false);
  expect(connectorActionId.test('github.list/repos')).toBe(false);
  expect(connectorActionId.test('github.list%2frepos')).toBe(false);
});
