import { randomBytes, timingSafeEqual } from 'node:crypto';
import { withGateway } from './gateway.js';
import { createConsole } from './console.js';
import { basename, isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ConnectorError } from './service.js';
import { connectorActionId as actionId, connectorProviderId as providerId } from './action-id.js';

type Fields = Record<string, unknown>;
export type Runtime = { origin?: string; fetch(request: Request): Promise<Response>; close(): Promise<void> };
export type RuntimeOptions = { dataDir: string; publicOrigin: string; encryptionKey: string; adminToken: string; runtimeToken: string; runLimit: number };
export type StartRuntime = (options: RuntimeOptions) => Promise<Runtime>;
export type StartedRuntime = { runtime: Runtime; adminToken: string; runtimeToken: string };
export type PlatformAuthority = { dataDir?: string; key?: string; input?: string };

const localOrigin = 'http://127.0.0.1:44973';
const connectionId = /^[A-Za-z0-9._:@/-]{1,160}$/;
const defaultFailure = '暂时无法完成连接器操作。';

function fields(value: unknown): Fields {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ConnectorError('INVALID_INPUT', '连接器请求格式有误。');
  }
  return value as Fields;
}

function text(value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new ConnectorError('INVALID_INPUT', '连接器参数有误。');
  }
  return value;
}

function nodeSupported(version: string): boolean {
  const [major, minor, patch] = version.split('.').map(Number);
  if (major === 22) return minor > 23 || (minor === 23 && patch >= 4);
  if (major === 24) return minor > 22 || (minor === 22 && patch >= 1);
  return major > 26 || (major === 26 && (minor > 12 || (minor === 12 && patch >= 1)));
}

async function loadRuntime(options: RuntimeOptions): Promise<Runtime> {
  const url = pathToFileURL(join(__dirname, 'open-connector.mjs')).href;
  const module = await import(url) as { createConnectorRuntime: StartRuntime };
  return withGateway(options, module.createConnectorRuntime);
}

function savedInput(input: string | undefined, operationId: unknown): Fields {
  try {
    const packet = fields(JSON.parse(input ?? 'null'));
    const expected = Buffer.from(text(operationId, /^[a-f0-9-]{36}$/));
    const actual = Buffer.from(text(packet.operationId, /^[a-f0-9-]{36}$/));
    if (!timingSafeEqual(actual, expected)) throw new Error();
    return fields(packet.values);
  } catch {
    throw new ConnectorError('CREDENTIAL_REQUIRED', '请在连接页面重新确认凭据。');
  }
}

function publicActions(actions: unknown) {
  return Array.isArray(actions) ? actions.map((raw) => {
    const action = fields(raw);
    return { id: action.id, name: action.name, description: action.description, operationType: action.operationType };
  }) : [];
}

const publicConnection = (row: Fields) => ({
  id: text(row.id, connectionId),
  service: text(row.service, providerId),
  connectionName: typeof row.connectionName === 'string' ? row.connectionName.slice(0, 120) : '',
  authType: typeof row.authType === 'string' ? row.authType : '',
  configured: row.configured === true,
  virtual: row.virtual === true,
  default: row.default === true,
  status: row.status === 'reauth_required' ? 'reauth_required' : 'active',
});

export function createPlatformService(startRuntime: StartRuntime = loadRuntime, nodeVersion = process.versions.node) {
  let runtime: { directory: string; key: string; ready: Promise<StartedRuntime> } | undefined;
  const web = createConsole();
  const consumedInputs = new Map<string, number>();

  function claimInput(authority: PlatformAuthority, operationId: unknown): Fields {
    const values = savedInput(authority.input, operationId);
    const now = Date.now();
    for (const [id, expiry] of consumedInputs) if (expiry <= now) consumedInputs.delete(id);
    const id = String(operationId);
    if (consumedInputs.has(id) || consumedInputs.size >= 128) {
      throw new ConnectorError('CREDENTIAL_REQUIRED', '请在连接页面重新确认凭据。');
    }
    consumedInputs.set(id, now + 5 * 60_000);
    return values;
  }

  async function getRuntime(authority: PlatformAuthority): Promise<StartedRuntime> {
    if (!nodeSupported(nodeVersion)) throw new ConnectorError('RUNTIME_UPDATE_REQUIRED', '请更新桌面版 OLUME 后使用完整连接工作台。');
    const dataDir = authority.dataDir;
    const key = authority.key;
    if (!dataDir || !isAbsolute(dataDir) || !key || !/^[a-f0-9]{64}$/.test(key)) {
      throw new ConnectorError('SETUP_REQUIRED', '请先从连接页面启用工作台。');
    }
    if (runtime) {
      if (runtime.directory !== dataDir || runtime.key !== key) {
        throw new ConnectorError('INSTANCE_CHANGED', '当前连接工作台已切换，请重新打开。');
      }
      return runtime.ready;
    }
    const adminToken = randomBytes(32).toString('hex');
    const runtimeToken = randomBytes(32).toString('hex');
    const ready = startRuntime({ dataDir, publicOrigin: localOrigin, encryptionKey: key, adminToken, runtimeToken, runLimit: 500 })
      .then((runtime) => ({ runtime, adminToken, runtimeToken }));
    runtime = { directory: dataDir, key, ready };
    try {
      return await ready;
    } catch (error) {
      runtime = undefined;
      throw error;
    }
  }

  async function request(start: StartedRuntime, path: string, method = 'GET', body?: Fields,
    boundConnection?: string): Promise<unknown> {
    const token = path.startsWith('/v1/') ? start.runtimeToken : start.adminToken;
    const response = await start.runtime.fetch(new Request((start.runtime.origin ?? localOrigin) + path, {
      method,
      headers: {
        authorization: 'Bearer ' + token, 'content-type': 'application/json', 'accept-language': 'zh-CN',
        ...(boundConnection ? { 'x-oo-connector-app-id': boundConnection } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(20_000),
    }));
    if (!response.ok) {
      throw new ConnectorError(response.status === 404 ? 'NOT_FOUND' : 'PLATFORM_OPERATION_FAILED', defaultFailure);
    }
    return response.status === 204 ? null : response.json();
  }

  return {
    async handle(method: string, raw: unknown, authority: PlatformAuthority): Promise<unknown> {
      const args = fields(raw);
      const scope = authority.dataDir ? basename(authority.dataDir) : undefined;
      if (method === 'workspace/session' && args.scope !== undefined && args.scope !== scope) {
        throw new ConnectorError('SCOPE_CHANGED', '连接器原始密钥不可用。');
      }
      const start = await getRuntime(authority);
      switch (method) {
        case 'workspace/session': {
          const values = claimInput(authority, args.operationId);
          return { ...web.open(args.operationId, values.key, start.runtime.origin), scope };
        }
        case 'workspace/request': return web.handle(start, args);
        case 'workspace/providers': {
          const query = typeof args.query === 'string' ? args.query.trim().toLocaleLowerCase() : '';
          const offset = typeof args.offset === 'number' && Number.isSafeInteger(args.offset) && args.offset >= 0
            ? args.offset : 0;
          const result = await request(start, '/api/providers') as Fields[];
          const connected = args.connected === true
            ? new Set((await request(start, '/api/connections') as Fields[]).filter((row) =>
                row.configured === true && row.virtual !== true).map((row) => row.service))
            : undefined;
          const category = typeof args.category === 'string' ? args.category : '';
          const categories = new Map<string, number>();
          const categoryLabels = new Map<string, string>();
          const filtered = result.filter((item) => {
            const tags = Array.isArray(item.categories) ? item.categories.filter((tag): tag is string => typeof tag === 'string') : [];
            const labels = item.categoryDisplayNames as Fields | undefined;
            for (const tag of tags) {
              categories.set(tag, (categories.get(tag) ?? 0) + 1);
              const label = labels?.[tag];
              if (typeof label === 'string') categoryLabels.set(tag, label);
            }
            return (!connected || connected.has(item.service)) && (!category || tags.includes(category))
              && [item.service, item.displayName, item.description, ...tags, ...tags.map((tag) => labels?.[tag])]
                .some((value) => typeof value === 'string' && value.toLocaleLowerCase().includes(query));
          });
          return {
            total: filtered.length,
            categoryLabels: Object.fromEntries(categoryLabels),
            categories: [...categories.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name),
            entries: filtered.slice(offset, offset + 75).map((item) => ({
              id: item.service, name: item.displayName, description: item.description,
              categories: item.categories, authTypes: item.authTypes,
              actionCount: Array.isArray(item.actions) ? item.actions.length : 0,
              actionIds: Array.isArray(item.actions) ? item.actions.slice(0, 12).map((raw) => fields(raw).id) : [],
            })),
          };
        }
        case 'workspace/connections': {
          const result = await request(start, '/api/connections') as Fields[];
          return result.map(publicConnection);
        }
        case 'workspace/schema': {
          if (args.query !== undefined) {
            if (typeof args.query !== 'string' || !args.query.trim() || args.query.length > 256 ||
              args.provider !== undefined || args.action !== undefined) {
              throw new ConnectorError('INVALID_INPUT', '请输入要搜索的操作。');
            }
            const query = new URLSearchParams({ q: args.query.trim(), limit: '50' });
            const result = await request(start, '/api/actions/search?' + query) as Fields[];
            return { entries: result.map(({ id, service, name, description, operationType }) =>
              ({ id, service, name, description, operationType })) };
          }
          if (args.provider !== undefined && args.action === undefined) {
            const result = fields(await request(start, '/api/providers/' + encodeURIComponent(text(args.provider, providerId))));
            return { provider: result.service, actions: publicActions(result.actions) };
          }
          if (args.provider !== undefined) throw new ConnectorError('INVALID_INPUT', '请选择查询平台或查看单项操作。');
          return request(start, '/api/actions/' + encodeURIComponent(text(args.action, actionId)));
        }
        case 'workspace/run': {
          const action = text(args.action, actionId);
          const service = action.slice(0, action.indexOf('.'));
          let connectionName: string | undefined;
          const input = fields(args.input ?? {});
          const selectedId = args.connection === undefined ? undefined : text(args.connection, connectionId);
          if (selectedId) {
            const list = await request(start, '/api/connections') as Fields[];
            const selected = list.find((row) => row.id === selectedId && row.service === service
              && row.configured === true && row.status !== 'reauth_required');
            if (!selected) throw new ConnectorError('CONNECTION_GONE', '当前任务选择的连接不可用。');
            connectionName = publicConnection(selected).connectionName;
          }
          return request(start, '/v1/actions/' + encodeURIComponent(action), 'POST', {
            input, ...(connectionName ? { connectionName } : {}),
          }, selectedId);
        }
        default:
          throw new ConnectorError('UNKNOWN_METHOD', '不支持此连接操作。');
      }
    },
    async close() {
      web.close();
      consumedInputs.clear();
      const current = runtime;
      runtime = undefined;
      if (current) await (await current.ready).runtime.close();
    },
  };
}
