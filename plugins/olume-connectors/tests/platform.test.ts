import { randomUUID } from 'node:crypto';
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
  it('按类别和关键词搜索，连接目录只投影非秘密字段', async () => {
    const { service, start } = fixture();
    try {
      const dir = await service.handle('workspace/providers', { query: 'GitHub', category: 'Developer Tools' }, authority);
      expect(dir).toMatchObject({ total: 1, categoryLabels: { 'Developer Tools': '开发工具' }, entries: [{ id: 'github', actionIds: ['github.list_repos'] }] });
      await expect(service.handle('workspace/schema', { provider: 'github' }, authority))
        .resolves.toMatchObject({ provider: 'github', actions: [{ id: 'github.list_repos', operationType: 'read' }] });
      const result = await service.handle('workspace/connections', {}, authority);
      expect(result).toMatchObject([{ id: accounts[0]!.id }, { id: accounts[1]!.id }]);
      expect(JSON.stringify(result)).not.toContain('never expose');
      expect(start).toHaveBeenCalledTimes(1);
    } finally { await service.close(); }
  });

  it('使用宿主可信存储与本次收单，不从工具参数或另一操作读取凭据', async () => {
    const { service, request } = fixture();
    const operationId = randomUUID();
    const args = { operationId };
    const input = JSON.stringify({ operationId, values: { key: 'd'.repeat(64) } });
    try {
      await expect(service.handle('workspace/session', { ...args, scope: 'untrusted' }, { ...authority, input }))
        .rejects.toMatchObject({ code: 'SCOPE_CHANGED' });
      await expect(service.handle('workspace/session', args, { ...authority, input }))
        .resolves.toMatchObject({ origin: 'http://127.0.0.1:44973' });
      await expect(service.handle('workspace/session', { ...args, operationId: randomUUID() }, { ...authority, input }))
        .rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
      await expect(service.handle('workspace/session', args, { ...authority, input }))
        .rejects.toMatchObject({ code: 'CREDENTIAL_REQUIRED' });
      expect(request).not.toHaveBeenCalled();
      await expect(service.handle('workspace/connections', {}, { ...authority, key: 'b'.repeat(64) }))
        .rejects.toMatchObject({ code: 'INSTANCE_CHANGED' });
    } finally { await service.close(); }
  });

  it('同一平台两个账号按不透明 ID 精确执行，连接失效拒绝调用', async () => {
    const { service, request } = fixture();
    try {
      for (const account of accounts) {
        await expect(service.handle('workspace/run', { ...action, connection: account.id }, authority))
          .resolves.toEqual({ id: account.id, name: account.connectionName });
      }
      await expect(service.handle('workspace/run', { ...action, connection: randomUUID() }, authority))
        .rejects.toMatchObject({ code: 'CONNECTION_GONE' });
      expect(request.mock.calls.filter(([req]) => new URL(req.url).pathname.startsWith('/v1/actions/')))
        .toHaveLength(2);
    } finally { await service.close(); }
  });

  it('严格按上游 Node 支持线判断，旧 Host 不加载升级运行库', async () => {
    const { service, start } = fixture('22.22.3');
    await expect(service.handle('workspace/providers', {}, authority))
      .rejects.toMatchObject({ code: 'RUNTIME_UPDATE_REQUIRED' });
    expect(start).not.toHaveBeenCalled();
  });
});

it('使用官方只读操作搜索和 Schema，保留原始参数定义', async () => {
  const { service, request } = fixture();
  try {
    await expect(service.handle('workspace/schema', { query: ' list repositories ' }, authority))
      .resolves.toEqual({ entries: [{
        id: 'github.list_repos', service: 'github', name: 'List repositories', operationType: 'read',
      }] });
    await expect(service.handle('workspace/schema', { query: 'q'.repeat(257) }, authority))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(service.handle('workspace/schema', { query: 'q', provider: 'github' }, authority))
      .rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(service.handle('workspace/schema', { action: 'github.list_repos' }, authority))
      .resolves.toMatchObject({
        inputSchema: { required: ['owner'], properties: { owner: { type: 'string' }, max: { type: 'integer' } } },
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
