import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { isAbsolute, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describeSchemaType, readSchemaProperties, readSchemaRequired } from '../node/upstream.cjs';
import { ConnectorError } from './service.js';
import { connectorActionId as actionId, connectorProviderId as providerId } from './action-id.js';

type Fields = Record<string, unknown>;
type Runtime = { fetch(request: Request): Promise<Response>; close(): Promise<void> };
type RuntimeOptions = { dataDir: string; publicOrigin: string; encryptionKey: string; adminToken: string; runtimeToken: string; runLimit: number };
type StartRuntime = (options: RuntimeOptions) => Promise<Runtime>;
type StartedRuntime = { runtime: Runtime; adminToken: string; runtimeToken: string };
export type PlatformAuthority = { dataDir?: string; key?: string; input?: string };

const localOrigin = 'http://127.0.0.1:44973';
const callbackPath = '/oauth/callback';
const connectionNamePattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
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
  return module.createConnectorRuntime(options);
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

// Match OpenConnector's web/schema input example for the installed catalog.
function exampleValue(schema: Fields | undefined): unknown {
  if (!schema) return '';
  if (schema.default !== undefined) return schema.default;
  if (schema.const !== undefined) return schema.const;
  if (Array.isArray(schema.enum)) return schema.enum[0];
  if (schema.type === 'integer' || schema.type === 'number') return 1;
  if (schema.type === 'boolean') return false;
  if (schema.type === 'array') return [];
  if (schema.type === 'object') return {};
  return '';
}

function parameterGuide(definition: Fields) {
  const inputSchema = fields(definition.inputSchema);
  const properties = readSchemaProperties(inputSchema);
  const required = readSchemaRequired(inputSchema);
  const requiredNames = new Set(required);
  return {
    exampleInput: Object.fromEntries(required.map((key) => [key, exampleValue(properties[key])])),
    parameters: Object.entries(properties).map(([name, property]) => ({
      name, required: requiredNames.has(name), type: describeSchemaType(property),
      description: typeof property.description === 'string' ? property.description : '',
    })),
  };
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
  let callbackServer: Promise<Server> | undefined;
  const outstanding = new Map<string, { expiresAt: number; service: string; name: string }>();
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
    const response = await start.runtime.fetch(new Request(localOrigin + path, {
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

  async function openCallbackServer(start: StartedRuntime): Promise<Server> {
    const server = createServer({ headersTimeout: 5_000, keepAliveTimeout: 1000 }, (incoming, response) => {
      void (async () => {
        try {
          const url = new URL(incoming.url ?? '/', localOrigin);
          const state = url.searchParams.get('state');
          if (incoming.method !== 'GET' || incoming.headers.host !== '127.0.0.1:44973' ||
            url.origin !== localOrigin || url.pathname !== callbackPath || !state ||
            url.searchParams.getAll('state').length !== 1 || (outstanding.get(state)?.expiresAt ?? 0) <= Date.now()) {
            response.writeHead(404).end();
            return;
          }
          outstanding.delete(state);
          const result = await start.runtime.fetch(new Request(url, { signal: AbortSignal.timeout(20_000) }));
          response.writeHead(result.ok ? 200 : 400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
            .end(result.ok ? '请回到 OLUME 检查连接是否生效。' : '此次授权未能完成，请回到 OLUME 重试。');
        } catch {
          response.writeHead(400, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
            .end('此次授权未能完成，请回到 OLUME 重试。');
        }
      })();
    });
    server.maxConnections = 8;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(44973, '127.0.0.1', () => {
        server.off('error', reject);
        server.on('error', () => undefined);
        resolve();
      });
    });
    server.unref();
    return server;
  }

  return {
    async handle(method: string, raw: unknown, authority: PlatformAuthority): Promise<unknown> {
      const args = fields(raw);
      const start = await getRuntime(authority);
      switch (method) {
        case 'connector-platform/providers': {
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
        case 'connector-platform/provider': {
          const id = text(args.provider, providerId);
          const result = fields(await request(start, '/api/providers/' + encodeURIComponent(id)));
          return { ...result, actions: publicActions(result.actions) };
        }
        case 'connector-platform/connections': {
          const result = await request(start, '/api/connections') as Fields[];
          return result.map(publicConnection);
        }
        case 'connector-platform/connect': {
          const id = text(args.provider, providerId);
          const authType = text(args.authType, /^(no_auth|api_key|custom_credential)$/);
          return publicConnection(fields(await request(start, '/api/connections/' + encodeURIComponent(id), 'PUT', {
            authType, ...(authType === 'no_auth' ? {} : {
              connectionName: args.name === undefined ? undefined : text(args.name, connectionNamePattern),
              values: claimInput(authority, args.operationId),
            }),
          })));
        }
        case 'connector-platform/disconnect': {
          const list = await request(start, '/api/connections') as Fields[];
          const selected = list.find((row) => row.id === args.id && row.virtual !== true);
          if (!selected) throw new ConnectorError('CONNECTION_GONE', '这条连接已经失效。');
          const service = text(selected.service, providerId);
          const name = text(selected.connectionName, connectionNamePattern);
          for (const [state, attempt] of outstanding) {
            if (attempt.service === service && attempt.name === name) outstanding.delete(state);
          }
          await request(start, '/api/connections/' + service, 'DELETE', { connectionName: name });
          return null;
        }
        case 'connector-platform/oauth-config': {
          const id = text(args.provider, providerId);
          const values = claimInput(authority, args.operationId);
          await request(start, '/api/oauth/configs/' + encodeURIComponent(id), 'PUT', values);
          return { callbackUrl: localOrigin + callbackPath };
        }
        case 'connector-platform/oauth-start': {
          const id = text(args.provider, providerId);
          const name = args.name === undefined ? 'default' : text(args.name, connectionNamePattern);
          // 所有授权共用固定回调端口，首次监听尚未就绪时也要复用同一次启动。
          callbackServer ??= openCallbackServer(start);
          const opening = callbackServer;
          try {
            await opening;
          } catch (error) {
            if (callbackServer === opening) callbackServer = undefined;
            throw error;
          }
          const authorization = fields(await request(start, '/api/oauth/authorizations', 'POST', {
            service: id, connectionName: name,
          }));
          const url = new URL(String(authorization.authorizationUrl));
          const state = url.searchParams.get('state');
          if (url.protocol !== 'https:' || url.username || url.password || !state ||
            url.searchParams.get('redirect_uri') !== localOrigin + callbackPath) {
            throw new ConnectorError('OAUTH_URL_REJECTED', '授权回调地址与本机连接器不一致。');
          }
          for (const [key, attempt] of outstanding) {
            if (attempt.expiresAt <= Date.now()) outstanding.delete(key);
          }
          if (outstanding.size >= 16) throw new ConnectorError('OAUTH_BUSY', '有太多尚未完成的授权。');
          outstanding.set(state, { expiresAt: Date.now() + 5 * 60_000, service: id, name });
          return { url: url.href };
        }
        case 'connector-platform/schema': {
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
          const definition = await request(start, '/api/actions/' + encodeURIComponent(text(args.action, actionId)));
          if (args.preview !== true) return definition;
          const action = fields(definition);
          return { ...action, ...parameterGuide(action) };
        }
        case 'connector-platform/history': {
          const query = new URLSearchParams({ limit: '30' });
          if (args.service !== undefined) query.set('service', text(args.service, providerId));
          if (args.cursor !== undefined) query.set('cursor', text(args.cursor, /^[A-Za-z0-9%._-]{1,512}$/));
          return request(start, '/api/runs?' + query);
        }
        case 'connector-platform/run': {
          const action = text(args.action, actionId);
          const manual = args.manual === true;
          const service = action.slice(0, action.indexOf('.'));
          let connectionName: string | undefined;
          const input = manual ? fields(args.input) : (args.input ?? {});
          const publicRun = manual && args.connection === null;
          if (publicRun) {
            const provider = fields(await request(start, '/api/providers/' + service));
            if (!Array.isArray(provider.authTypes) || provider.authTypes.length !== 1 || provider.authTypes[0] !== 'no_auth') {
              throw new ConnectorError('CONNECTION_GONE', '请先选择当前已授权的连接。');
            }
            // A fresh alias forces the upstream anonymous connection path, even if old rows survive a provider update.
            connectionName = 'olume-public-' + randomUUID();
          }
          if (manual && args.connection === undefined) {
            throw new ConnectorError('CONNECTION_GONE', '请先选择当前已授权的连接。');
          }
          const selectedId = publicRun || args.connection === undefined ? undefined : text(args.connection, connectionId);
          if (selectedId) {
            const list = await request(start, '/api/connections') as Fields[];
            const selected = list.find((row) => row.id === selectedId && row.service === service
              && row.configured === true && row.status !== 'reauth_required');
            if (!selected) throw new ConnectorError('CONNECTION_GONE', '当前任务选择的连接不可用。');
            connectionName = publicConnection(selected).connectionName;
          }
          const response = await request(start, '/v1/actions/' + encodeURIComponent(action), 'POST', {
            input, ...(connectionName ? { connectionName } : {}),
          }, selectedId);
          if (!manual) return response;
          const payload = fields(response);
          if (payload.success !== true) throw new ConnectorError('PLATFORM_OPERATION_FAILED', defaultFailure);
          return { output: payload.data ?? null };
        }
        default:
          throw new ConnectorError('UNKNOWN_METHOD', '不支持此连接操作。');
      }
    },
    async close() {
      const server = callbackServer;
      callbackServer = undefined;
      outstanding.clear();
      consumedInputs.clear();
      const current = runtime;
      runtime = undefined;
      const listener = await server?.catch(() => undefined);
      listener?.close();
      if (current) await (await current.ready).runtime.close();
    },
  };
}
