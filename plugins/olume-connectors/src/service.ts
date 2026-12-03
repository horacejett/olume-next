import { provider, hackernewsActionHandlers, providerFetch, validateActionInput } from '../node/upstream.cjs';

const hosts = new Set(['hacker-news.firebaseio.com', 'hn.algolia.com']);
const actions = new Map(provider.actions.map((action) => [action.id, action]));

export class ConnectorError extends Error {
  constructor(public readonly code: string, message: string) { super(message); }
}

/** 依赖注入仅供合成传输验收；正式 Worker 不接受 URL、凭据、租户或 fetch 配置。 */
export function createConnectorService(fetcher: typeof fetch = providerFetch) {
  return {
    async handle(method: string, raw: unknown): Promise<unknown> {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        throw new ConnectorError('INVALID_INPUT', '请提供有效的连接器参数。');
      }
      const params = raw as Record<string, unknown>;
      if (method === 'connector/providers') {
        if (Object.keys(params).length) throw new ConnectorError('INVALID_INPUT', '目录查询不接受额外参数。');
        return [{ id: provider.service, name: provider.displayName, authentication: 'none',
          actions: provider.actions.map(({ id, description }) => ({ id, description })) }];
      }
      if (method !== 'connector/schema' && method !== 'connector/run') {
        throw new ConnectorError('UNKNOWN_METHOD', '不支持此连接器操作。');
      }
      const allowedKeys = method === 'connector/run' ? ['action', 'input'] : ['action'];
      if (Object.keys(params).some((key) => !allowedKeys.includes(key))) {
        throw new ConnectorError('INVALID_INPUT', '连接器参数包含不支持的字段。');
      }
      const action = typeof params.action === 'string' ? actions.get(params.action) : undefined;
      if (!action || action.operationType !== 'read') {
        throw new ConnectorError('ACTION_UNAVAILABLE', '请选择已启用的只读操作。');
      }
      if (method === 'connector/schema') return structuredClone(action);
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
        return fetcher(url, { ...init, redirect: 'error',
          signal: init?.signal ? AbortSignal.any([timeout, init.signal]) : timeout });
      };
      try {
        return await hackernewsActionHandlers[action.name]!(input as Record<string, unknown>, { fetcher: boundedFetch });
      } catch (error) {
        if (error instanceof ConnectorError) throw error;
        // 原服务商正文与传输异常不进入聊天、UI 或 stdout。
        throw new ConnectorError('PROVIDER_UNAVAILABLE', '暂时无法访问 Hacker News，请稍后重试。');
      }
    },
  };
}
