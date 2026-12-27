import type { IncomingMessage, ServerResponse } from 'node:http';
import { prepareCatalogs, prepareV206Catalog } from './catalog.ts';

export const PUBLIC_CATALOG_PATH = '/api/model-catalog/catalog';

const V206_FLAGS = ['registryRecommendedAgents', 'registryModelIdentity', 'registryClaude56'];

function declared(params: URLSearchParams, name: string): boolean {
  const values = params.getAll(name);
  return values.length === 1 && values[0] === '1';
}

/** 公共静态 HTTP 模块，无账户鉴权、出站请求、后台任务或持久化。宿主拥有端口与关闭。 */
export function createPublicModelCatalog(input?: unknown) {
  const variants = prepareCatalogs(input);
  const v206 = input === undefined
    ? prepareV206Catalog(variants.get('6:true')!, process.env.OLUME_PUBLIC_CATALOG_V206)
    : undefined;
  function handleHttp(request: IncomingMessage, response: ServerResponse): boolean {
    const url = new URL(request.url ?? '/', 'http://localhost');
    if (url.pathname !== PUBLIC_CATALOG_PATH) return false;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      response.writeHead(405, { Allow: 'GET, HEAD', 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end('{"error":{"code":"METHOD_NOT_ALLOWED"}}');
      return true;
    }
    const requested = url.searchParams.getAll('registrySchemaVersion');
    const version = requested[0] ?? '5';
    if (requested.length > 1 || !['4', '5', '6'].includes(version)) {
      response.writeHead(400, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : '{"error":{"code":"UNSUPPORTED_REGISTRY_SCHEMA"}}');
      return true;
    }
    const key = version === '4' || !declared(url.searchParams, 'registryMedia')
      ? 'legacy' : `${version}:${declared(url.searchParams, 'registryLocalRuntimes')}`;
    const catalog = v206 !== undefined && key === '6:true' && V206_FLAGS.every(flag => declared(url.searchParams, flag))
      ? v206 : variants.get(key)!;
    if (!catalog) {
      response.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(request.method === 'HEAD' ? undefined : '{"error":{"code":"CATALOG_UNAVAILABLE"}}');
      return true;
    }
    const headers = {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'public, max-age=0, must-revalidate',
      'X-Content-Type-Options': 'nosniff',
      ETag: catalog.etag,
    };
    const condition = request.headers['if-none-match'];
    const tags = (Array.isArray(condition) ? condition.join(',') : condition ?? '').split(',');
    if (tags.some(tag => tag.trim() === '*' || tag.trim().replace(/^W\//, '') === catalog.etag)) {
      response.writeHead(304, headers);
      response.end();
    } else {
      response.writeHead(200, { ...headers, 'Content-Length': catalog.bytes });
      response.end(request.method === 'HEAD' ? undefined : catalog.body);
    }
    return true;
  }
  return { handleHttp };
}
