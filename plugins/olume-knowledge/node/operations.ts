import { randomUUID } from 'node:crypto';
import { canExtractText, extractDocumentText } from './document-text.js';
import { BishengRestAdapter } from './bisheng.js';
import { createMcpClient, GBrainMcpAdapter } from './gbrain.js';
import { approvedEndpoint, providerFetch } from './transport.js';
import type { KnowledgeNode, KnowledgeSource, KnowledgeSourceType } from './types.js';

const SEARCH_LIMIT = 20;
const PREVIEW_CHARS = 16_000;
const MAX_DOCUMENT_BYTES = 100 * 1024 * 1024;
export const MAX_UPLOAD_CHUNK = 128 * 1024;
const UPLOAD_TTL_MS = 5 * 60_000;
const names = { bisheng: '毕昇', gbrain: 'GBrain' } as const;
const managedSource = /^ks_[a-f0-9]{24}$/u;
const slots = new Set(['bisheng', 'gbrain', 'source1', 'source2']);
const methods = ['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
  'createBegin', 'createChunk', 'createFinish', 'createCancel'] as const;
type Operation = typeof methods[number];
type ErrorCode = 'invalidRequest' | 'notConfigured' | 'connectionFailed' | 'operationFailed' | 'uploadBusy' | 'formatUnsupported';
type Reply = { ok: true; value: unknown } | { ok: false; error: ErrorCode };
type Params = Record<string, unknown>;
interface Request {
  method?: unknown;
  params?: Params;
  cindy?: { secrets?: Record<string, string> };
}

interface PendingDocument {
  id: string;
  sourceId: string;
  generation: string;
  targetId: string;
  title: string;
  filename: string;
  bytes: Buffer<ArrayBuffer>;
  received: number;
  timer: ReturnType<typeof setTimeout>;
}

let pendingDocument: PendingDocument | undefined;
let committingDocument = false;

function success(value: unknown): Reply { return { ok: true, value }; }
function failed(error: ErrorCode): Reply { return { ok: false, error }; }

function releaseDocument(document: PendingDocument) {
  clearTimeout(document.timer);
  if (pendingDocument === document) pendingDocument = undefined;
}

function beginDocument(source: KnowledgeSource, generation: string, params?: Params): Reply {
  if (pendingDocument || committingDocument) return failed('uploadBusy');
  const targetId = text(params?.targetId, 512);
  const title = text(params?.title, 200);
  const filename = text(params?.filename, 255);
  const size = params?.size;
  if (!targetId || !title || !filename || typeof size !== 'number' || !Number.isSafeInteger(size)
    || size <= 0 || size > MAX_DOCUMENT_BYTES || /[\\/\u0000-\u001f\u007f]/u.test(filename)
    || (source.type === 'bisheng' && !/^\d+$/u.test(targetId))) return failed('invalidRequest');
  if (source.type === 'gbrain' && !canExtractText(filename)) {
    return failed('formatUnsupported');
  }
  const id = randomUUID();
  const timer = setTimeout(() => {
    if (pendingDocument?.id === id) releaseDocument(pendingDocument);
  }, UPLOAD_TTL_MS).unref();
  pendingDocument = { id, sourceId: source.id, generation, targetId, title, filename, timer,
    bytes: Buffer.alloc(size), received: 0 };
  return success({ uploadId: id });
}

function appendDocument(document: PendingDocument, params?: Params): Reply {
  const chunk = params?.chunk;
  if (params?.offset !== document.received || typeof chunk !== 'string'
    || chunk.length > Math.ceil(MAX_UPLOAD_CHUNK / 3) * 4 || !/^[a-z\d+/]+={0,2}$/iu.test(chunk)) return failed('invalidRequest');
  const bytes = Buffer.from(chunk, 'base64');
  if (bytes.length < 1 || bytes.length > MAX_UPLOAD_CHUNK || document.received + bytes.length > document.bytes.length) {
    return failed('invalidRequest');
  }
  bytes.copy(document.bytes, document.received);
  document.received += bytes.length;
  return success({ received: document.received });
}

function listNodes(nodes: KnowledgeNode[]) {
  const items = [];
  // The desktop broker caps every result line at 1 MiB. Leave room for its envelope.
  let remaining = 900 * 1024;
  for (const node of nodes.slice(0, 2000)) {
    if (node.id.length > 512 || (node.parentId?.length ?? 0) > 512) continue;
    const item = { id: node.id, title: node.title.slice(0, 240), kind: node.kind,
      hasChildren: node.hasChildren, parentId: node.parentId,
      ...(node.meta?.statusText ? { status: String(node.meta.statusText).slice(0, 64) } : {}) };
    remaining -= Buffer.byteLength(JSON.stringify(item), 'utf8') + 1;
    if (remaining < 0) break;
    items.push(item);
  }
  return items;
}

export async function execute(request: Request, fetchForOrigin = providerFetch): Promise<Reply> {
  const [slot, operation] = typeof request.method === 'string' ? request.method.split('/') : [];
  if (!slot || (!slots.has(slot) && !managedSource.test(slot)) || !methods.includes(operation as Operation)
    || request.method !== `${slot}/${operation}`) return failed('invalidRequest');
  const key = slots.has(slot) ? `${slot}_connection` : slot;
  const config = connection(slot, request.cindy?.secrets?.[key]);
  if (!config || config.generation !== request.params?.generation) return failed('notConfigured');
  const { source, password, origin, generation, local } = config;
  const params = request.params;
  if (operation === 'createBegin') return beginDocument(source, generation, params);
  let document;
  if (operation.startsWith('create')) {
    document = pendingDocument;
    if (!document || document.id !== params?.uploadId || document.sourceId !== source.id
      || document.generation !== generation) return failed('invalidRequest');
    if (operation === 'createChunk') return appendDocument(document, params);
    if (operation === 'createCancel') {
      releaseDocument(document);
      return success(null);
    }
    if (document.received !== document.bytes.length) return failed('invalidRequest');
    committingDocument = true;
    releaseDocument(document);
  }

  const budget = typeof params?.searchTimeoutMs === 'number' && Number.isInteger(params.searchTimeoutMs) && operation === 'search'
    ? Math.max(1000, Math.min(10_000, params.searchTimeoutMs)) : undefined;
  const fetch = fetchForOrigin === providerFetch
    ? providerFetch(origin, { write: operation === 'createFinish', local, deadlineMs: budget })
    : fetchForOrigin(origin);
  const adapter = source.type === 'bisheng'
    ? new BishengRestAdapter({ fetchFn: fetch, resolveCredential: () => password })
    : new GBrainMcpAdapter({ clientFactory: createMcpClient(fetch), resolveCredential: () => password });
  try {
    switch (operation as Operation) {
      case 'probe':
        return (await adapter.testConnection(source)).success ? success(true) : failed('connectionFailed');
      case 'bases':
        return success(listNodes(await adapter.listBases(source)));
      case 'browse': {
        const parentId = text(params?.parentId, 512);
        if (!parentId || source.type === 'bisheng' && !/^\d+$/u.test(parentId)) return failed('invalidRequest');
        return success(listNodes(await adapter.listChildren(source, parentId)));
      }
      case 'search': {
        const query = text(params?.query, 200);
        if (!query) return failed('invalidRequest');
        return success((await adapter.search(source, query, SEARCH_LIMIT)).map(({ nodeId, title, path, excerpt }) => ({
          source: slot, nodeId, title: title.slice(0, 240), path: path?.slice(0, 240), excerpt: excerpt?.slice(0, 240),
        })));
      }
      case 'read':
      case 'chunks': {
        const id = text(params?.nodeId, 512);
        if (!id) return failed('invalidRequest');
        const cursor = text(params?.cursor, 20);
        if (params?.cursor !== undefined && !cursor) return failed('invalidRequest');
        const page = await adapter.listChunks(source, id, cursor);
        const body = page.items.map(chunk => chunk.text).join('\n\n');
        if (operation === 'chunks') return success({ content: body.slice(0, PREVIEW_CHARS), nextCursor: page.nextCursor });
        const detail = await adapter.getDocDetail(source, id);
        const title = detail.title.slice(0, 240);
        return success({ source: slot, nodeId: id, title, citation: `[${source.name} · ${title}]`,
          content: body.slice(0, PREVIEW_CHARS), partial: Boolean(page.nextCursor) || body.length > PREVIEW_CHARS,
          nextCursor: page.nextCursor, status: detail.status, path: detail.path?.slice(0, 512),
          attrs: detail.attrs.slice(0, 24).map(attr => ({ label: attr.label.slice(0, 90), value: attr.value.slice(0, 350) })),
          tags: detail.tags.slice(0, 24).map(tag => tag.slice(0, 120)), contentRole: 'external_reference',
        });
      }
      case 'graph':
      case 'expand': {
        if (!(adapter instanceof GBrainMcpAdapter)) return failed('invalidRequest');
        const nodeId = text(params?.nodeId, 512);
        if (operation === 'expand' && !nodeId) return failed('invalidRequest');
        const graph = nodeId ? await adapter.expand(source, nodeId, 1, 50) : await adapter.getOverview(source);
        return success({
          nodes: graph.nodes.map(({ id, label, entityType }) => ({ id, label: label.slice(0, 240), entityType })),
          edges: graph.edges.slice(0, 250), truncated: graph.truncated || graph.edges.length > 250,
        });
      }
      case 'preview': {
        const id = text(params?.nodeId, 512);
        if (!id || !(adapter instanceof BishengRestAdapter)) return failed('invalidRequest');
        const locator = await adapter.getPreviewUrl(source, id);
        const url = locator && previewUrl(locator, source.baseUrl, local);
        return url ? success(url) : failed('operationFailed');
      }
      case 'createFinish': {
        if (!document) return failed('invalidRequest');
        const content = source.type === 'gbrain' ? await extractDocumentText(document.filename, document.bytes) : undefined;
        return success(await adapter.createDocument(source, { ...document, content }));
      }
    }
  } catch {
    return failed(operation === 'probe' ? 'connectionFailed' : 'operationFailed');
  } finally {
    if (document) committingDocument = false;
    if (adapter instanceof GBrainMcpAdapter) await adapter.dispose();
  }
  return failed('invalidRequest');
}

function previewUrl(locator: string, base: string, local: boolean): string | undefined {
  if (typeof locator !== 'string' || locator.length > 4096 || /[\u0000-\u001f\u007f]/u.test(locator)) return undefined;
  const target = new URL(locator, `${base.replace(/\/+$/u, '')}/`);
  if (target.username || target.password) return undefined;
  if (target.protocol === 'https:') return target.href;
  if (local && target.protocol === 'http:' && target.origin === new URL(base).origin) return target.href;
  return undefined;
}

function text(value: unknown, limit: number): string | undefined {
  if (typeof value !== 'string' || value.length > limit) return undefined;
  return value.trim() || undefined;
}

function connection(slot: string, raw: string | undefined) {
  if (!raw || raw.length > 4096) return undefined;
  try {
    const value = JSON.parse(raw);
    if (!value || ![1, 2].includes(value.version) || typeof value.revision !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(value.revision)) return undefined;
    const kind: KnowledgeSourceType | undefined = slot === 'bisheng' || slot === 'gbrain' ? slot : value.kind;
    if (kind !== 'bisheng' && kind !== 'gbrain' || value.version === 2 && value.kind !== kind
      || value.version === 1 && slot !== kind) return undefined;
    const local = value.version === 2 && typeof value.privateOrigin === 'string' && Boolean(value.privateOrigin);
    const endpoint = approvedEndpoint(value.url, local ? value.privateOrigin : undefined);
    const username = text(value.username, 200);
    const password = text(value.credential, 2048);
    if (!password || (kind === 'bisheng' && !username) || /[\u0000-\u001f\u007f]/u.test(password)) return undefined;
    const baseUrl = endpoint.href.replace(/\/+$/u, '').replace(kind === 'gbrain' ? /\/mcp$/u : /\/api\/v[12]$/u, '');
    const source: KnowledgeSource = {
      id: slot, name: text(value.name, 120) ?? names[kind], type: kind, baseUrl, username,
      authMode: kind === 'bisheng' ? 'jwt' : 'bearer', encryptedCredential: '', enabled: true,
      createdAt: '', updatedAt: '',
    };
    return { source, password, origin: endpoint.origin, local, generation: value.revision as string };
  } catch {
    return undefined;
  }
}
