import { BishengRestAdapter } from './bisheng.js';
import { createMcpClient, GBrainMcpAdapter } from './gbrain.js';
import { approvedEndpoint, providerFetch } from './transport.js';
import type { KnowledgeSource, KnowledgeSourceType } from './types.js';

const SEARCH_LIMIT = 12;
const PREVIEW_CHARS = 12_000;
const names = { bisheng: '毕昇 / BISHENG', gbrain: 'GBrain' } as const;
const methods = ['probe', 'bases', 'browse', 'search', 'read'] as const;
type Operation = typeof methods[number];
type ErrorCode = 'invalidRequest' | 'notConfigured' | 'connectionFailed' | 'operationFailed';

type Params = { generation?: unknown; query?: unknown; nodeId?: unknown; parentId?: unknown };
interface Request {
  method?: unknown;
  params?: Params;
  cindy?: { secrets?: Record<string, string> };
}

export async function execute(
  request: Request,
  fetchForOrigin = providerFetch,
): Promise<{ ok: true; value: unknown } | { ok: false; error: ErrorCode }> {
  const [kind, operation] = typeof request.method === 'string' ? request.method.split('/') : [];
  if ((kind !== 'bisheng' && kind !== 'gbrain') || !methods.includes(operation as Operation) ||
    request.method !== `${kind}/${operation}`) return { ok: false, error: 'invalidRequest' };
  const raw = request.cindy?.secrets?.[`${kind}_connection`];
  const config = connection(kind, raw);
  if (!config || config.generation !== request.params?.generation) return { ok: false, error: 'notConfigured' };
  const { source, password, origin } = config;
  const fetch = fetchForOrigin(origin);
  const adapter = kind === 'bisheng'
    ? new BishengRestAdapter({ fetchFn: fetch, resolveCredential: () => password })
    : new GBrainMcpAdapter({ clientFactory: createMcpClient(fetch), resolveCredential: () => password });
  try {
    const params = request.params;
    switch (operation as Operation) {
      case 'probe': {
        const result = await adapter.testConnection(source);
        return result.success ? { ok: true, value: true } : { ok: false, error: 'connectionFailed' };
      }
      case 'bases': {
        const nodes = await adapter.listBases(source);
        return { ok: true, value: nodes.slice(0, 200).map(({ id, title, kind }) => ({ id, title: title.slice(0, 240), kind })) };
      }
      case 'browse': {
        const parentId = text(params?.parentId, 512);
        if (!parentId || kind === 'bisheng' && !/^\d+$/u.test(parentId)) return { ok: false, error: 'invalidRequest' };
        const nodes = await adapter.listChildren(source, parentId);
        return { ok: true, value: nodes.slice(0, 200).map(({ id, title, kind }) => ({ id, title: title.slice(0, 240), kind })) };
      }
      case 'search': {
        const query = text(params?.query, 200);
        if (!query) return { ok: false, error: 'invalidRequest' };
        const results = await adapter.search(source, query, SEARCH_LIMIT);
        return { ok: true, value: results.map(({ nodeId, title, path }) => ({
          source: kind, nodeId, title: title.slice(0, 240), path: path?.slice(0, 240),
        })) };
      }
      case 'read': {
        const id = text(params?.nodeId, 512);
        if (!id) return { ok: false, error: 'invalidRequest' };
        const [detail, page] = await Promise.all([adapter.getDocDetail(source, id), adapter.listChunks(source, id)]);
        const body = page.items.map(chunk => chunk.text).join('\n\n');
        const title = detail.title.slice(0, 240);
        return { ok: true, value: {
          source: kind, nodeId: id, title, citation: `[${names[kind]} · ${title}]`,
          content: body.slice(0, PREVIEW_CHARS), partial: Boolean(page.nextCursor) || body.length > PREVIEW_CHARS,
          contentRole: 'external_reference',
        } };
      }
    }
  } catch {
    return { ok: false, error: operation === 'probe' ? 'connectionFailed' : 'operationFailed' };
  } finally {
    if (adapter instanceof GBrainMcpAdapter) await adapter.dispose();
  }
  return { ok: false, error: 'invalidRequest' };
}

function text(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string' || value.length > limit) return undefined;
  return value.trim() || undefined;
}

function connection(kind: KnowledgeSourceType, raw: string | undefined) {
  if (!raw || raw.length > 4096) return undefined;
  try {
    const value = JSON.parse(raw);
    if (value?.version !== 1 || typeof value.revision !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value.revision)) return undefined;
    const endpoint = approvedEndpoint(value.url);
    const username = text(value.username, 200);
    const password = text(value.credential, 2048);
    if (!password || (kind === 'bisheng' && !username) || /[\u0000-\u001f\u007f]/u.test(password)) return undefined;
    const baseUrl = endpoint.href.replace(/\/+$/u, '').replace(kind === 'gbrain' ? /\/mcp$/u : /\/api\/v[12]$/u, '');
    const source: KnowledgeSource = {
      id: kind, name: names[kind], type: kind, baseUrl, username,
      authMode: kind === 'bisheng' ? 'jwt' : 'bearer', encryptedCredential: '', enabled: true,
      createdAt: '', updatedAt: '',
    };
    return { source, password, origin: endpoint.origin, generation: value.revision as string };
  } catch {
    return undefined;
  }
}
