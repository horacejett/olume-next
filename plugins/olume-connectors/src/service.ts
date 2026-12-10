import { provider, hackernewsActionHandlers, abstractProvider, abstractActionHandlers,
  providerFetch, validateActionInput, readBoundedResponseBytes } from '../node/upstream.cjs';

const hosts = new Set(['hacker-news.firebaseio.com', 'hn.algolia.com', 'emailvalidation.abstractapi.com']);
const providers = [provider, abstractProvider];
const actions = new Map(providers.flatMap((item) => item.actions.map((action) => [action.id, action] as const)));

export class ConnectorError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/** 依赖注入仅供合成传输验收；正式 Worker 不接受 URL、凭据、租户或 fetch 配置。 */
export function createConnectorService(fetcher: typeof fetch = providerFetch) {
  return {
    async handle(method: string, raw: unknown, abstractApiKey?: string): Promise<unknown> {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ConnectorError('INVALID_INPUT', '请提供有效的连接器参数。');
      }
      const params = raw as Record<string, unknown>;
      if (method === 'connector/providers') {
        if (Object.keys(params).some((key) => !['query', 'offset'].includes(key))) {
          throw new ConnectorError('INVALID_INPUT', '目录查询包含不支持的字段。');
        }
        const query = typeof params.query === 'string' ? params.query.trim().toLowerCase() : '';
        const offset = typeof params.offset === 'number' && Number.isSafeInteger(params.offset) && params.offset >= 0 ? params.offset : 0;
        return providers.filter((item) => [item.service, item.displayName].some((name) => name.toLowerCase().includes(query)))
          .slice(offset).map((item) => ({ id: item.service, name: item.displayName,
          authentication: item.service === 'abstract' ? 'api_key' : 'none',
          actions: item.actions.map(({ id, description }) => ({ id, description })) }));
      }
      if (!['connector/schema', 'connector/run', 'connector/run-abstract'].includes(method)) {
        throw new ConnectorError('UNKNOWN_METHOD', '不支持此连接器操作。');
      }
      const allowedKeys = method === 'connector/schema' ? ['action', 'provider'] :
        method === 'connector/run-abstract' ? ['action', 'input', 'generation'] : ['action', 'input'];
      if (Object.keys(params).some((key) => !allowedKeys.includes(key))) {
        throw new ConnectorError('INVALID_INPUT', '连接器参数包含不支持的字段。');
      }
      if (method === 'connector/schema' && params.provider !== undefined) {
        const provider = params.action === undefined && providers.find((item) => item.service === params.provider);
        if (!provider) throw new ConnectorError('ACTION_UNAVAILABLE', '请选择可用的平台。');
        return { provider: provider.service, actions: provider.actions.map(({ id, description, operationType }) =>
          ({ id, description, operationType })) };
      }
      const action = typeof params.action === 'string' ? actions.get(params.action) : undefined;
      if (!action || action.operationType !== 'read') {
        throw new ConnectorError('ACTION_UNAVAILABLE', '请选择已启用的只读操作。');
      }
      if (method === 'connector/schema') return structuredClone(action);
      const authenticated = action.service === 'abstract';
      if (authenticated !== (method === 'connector/run-abstract')) {
        throw new ConnectorError('ACTION_UNAVAILABLE', '请选择对应平台的操作。');
      }
      if (authenticated) {
        try {
          const saved = JSON.parse(abstractApiKey ?? 'null');
          if (!saved || typeof saved.generation !== 'string' || saved.generation !== params.generation ||
            typeof saved.apiKey !== 'string' || !saved.apiKey.trim() || saved.apiKey.length > 16_384) throw new Error();
          abstractApiKey = saved.apiKey;
        } catch { throw new ConnectorError('CREDENTIAL_REQUIRED', '请在插件设置中保存 Abstract API Key。'); }
      }
      const input = params.input ?? {};
      if (!validateActionInput(action, input).valid) {
        throw new ConnectorError('INVALID_INPUT', '操作参数不符合要求，请查看操作说明。');
      }
      const timeout = AbortSignal.timeout(15_000);
      const boundedFetch: typeof fetch = async (url, init) => {
        const target = new URL(url instanceof Request ? url.url : String(url));
        if (target.protocol !== 'https:' || target.port || target.username || target.password || !hosts.has(target.hostname)) {
          throw new ConnectorError('EGRESS_DENIED', '连接器访问地址不受支持。');
        }
        const signal = init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout;
        const response = await fetcher(url, { ...init, redirect: 'error', signal });
        const bytes = await readBoundedResponseBytes(response, { maxBytes: 1024 * 1024, signal,
          fieldName: 'provider response', createError: () => new ConnectorError('RESULT_TOO_LARGE', '平台返回内容过大，请缩小查询范围。') });
        return new Response(bytes, { status: response.status, statusText: response.statusText, headers: response.headers });
      };
      try {
        const result = authenticated
          ? await abstractActionHandlers[action.name]!(input as Record<string, unknown>, {
              apiKey: abstractApiKey!, fetcher: boundedFetch, signal: timeout,
            })
          : await hackernewsActionHandlers[action.name]!(input as Record<string, unknown>, { fetcher: boundedFetch });
        // 即便外部平台错误地回显凭据，也不得把它转交 main.js、页面或模型。
        if (authenticated && JSON.stringify(result).includes(JSON.stringify(abstractApiKey).slice(1, -1))) {
          throw new ConnectorError('PROVIDER_RESPONSE_REJECTED', '平台返回内容无效，请稍后重试。');
        }
        return authenticated ? { generation: params.generation, value: result } : result;
      } catch (error) {
        if (error instanceof ConnectorError) throw error;
        // 原服务商正文与传输异常不进入聊天、UI 或 stdout。
        throw new ConnectorError('PROVIDER_UNAVAILABLE', '暂时无法访问外部平台，请稍后重试。');
      }
    },
  };
}
