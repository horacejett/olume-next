import { sourceVault } from './source-vault.js';
import { SOURCE_NAMES, IMA_ORIGIN, LEGACY_SOURCES, isSourceType, supportsWebImport, supportsCustomHttps } from '../connection-state.js';
import { createRagAdapter } from './rag-apis.js';
import { createTencentAdapter } from './tencent.js';
import { createWikiAdapter, isWikiPath } from './llmwiki.js';
import { randomUUID } from 'node:crypto';
import { documentPage, readDocumentCursor } from './document-page.js';
import { canExtractText, extractDocumentText } from './document-text.js';
import { BishengRestAdapter } from './bisheng.js';
import { createMcpClient } from './mcp.js';
import { GBrainMcpAdapter } from './gbrain.js';
import { approvedEndpoint, MAX_DOCUMENT_BYTES, providerFetch, webImportUrl } from './transport.js';
import { directoryScope, legacyDirectory, pageDirectory, readDirectoryCursor } from './directory-page.js';
import { libraryCatalog, libraryPage, manageLibrary, stageLibrary } from './library-management.js';
import type { LibraryStage } from './library-management.js';
import { inspectDocument, requestedChange, reviewChange } from './document-mutation.js';
import type { DocumentMutation, KnowledgeSource, KnowledgeSourceType } from './types.js';

const SEARCH_LIMIT = 20;
export const MAX_UPLOAD_CHUNK = 128 * 1024;
const UPLOAD_TTL_MS = 5 * 60_000;
const methods = ['probe', 'bases', 'browse', 'search', 'read', 'chunks', 'preview', 'graph', 'expand',
  'createBegin', 'createChunk', 'createFinish', 'createCancel', 'inspectDocument', 'mutateDocument'] as const;
type Operation = typeof methods[number];
const writeErrors = ['documentChanged', 'unsupportedAction', 'writeDenied', 'writeUncertain', 'documentExists', 'indexingFailed', 'wikiPageTooLong',
  'uploadTooLarge', 'textOnly', 'invalidWebUrl', 'formatUnsupported', 'invalidRequest', 'invalidWikiDirectory'] as const;
type ErrorCode = typeof writeErrors[number] | 'credentialUnavailable' | 'notConfigured' | 'connectionFailed'
  | 'cancelled' | 'operationFailed' | 'uploadBusy' | 'directoryChanged' | 'imaOriginalUnavailable';
type Reply = { ok: true; value: unknown } | { ok: false; error: ErrorCode };
type Params = Record<string, unknown>;
interface Request {
  method?: unknown;
  params?: Params;
  cindy?: { secrets?: Record<string, string> };
}

interface PendingDocument {
  change?: DocumentMutation | LibraryStage;
  challenge?: string;
  reviewing?: boolean;
  keepPreview?: boolean;
  id: string;
  sourceId: string;
  epoch?: string;
  generation: string;
  targetId: string;
  title: string;
  filename: string;
  mode: 'file' | 'text' | 'url';
  bytes: Buffer<ArrayBuffer>;
  received: number;
  timer: ReturnType<typeof setTimeout>;
}

// 所有上传仍共用一个分片缓冲区。完成预演后让出上传通道，每个知识源仅保留最近一次待确认操作。
let pendingDocument: PendingDocument | undefined;
const previews = new Map<string, PendingDocument>();
let committingDocument = false;

function success(value: unknown): Reply { return { ok: true, value }; }
function failed(error: ErrorCode): Reply { return { ok: false, error }; }

function releaseDocument(document: PendingDocument) {
  clearTimeout(document.timer);
  if (pendingDocument === document) pendingDocument = undefined;
  if (previews.get(document.sourceId) === document) previews.delete(document.sourceId);
}

function beginDocument(source: KnowledgeSource, generation: string, params?: Params, change?: DocumentMutation | LibraryStage): Reply {
  if (pendingDocument || committingDocument) return failed('uploadBusy');
  const targetId = change?.nodeId ?? text(params?.targetId, 512);
  const title = change?.action ?? text(params?.title, 200);
  const filename = change ? ('filename' in change && change.filename || 'document.md') : text(params?.filename, 255);
  const size = params?.size;
  const legacy = source.type === 'bisheng' || source.type === 'gbrain';
  // 管理表单的大小已包含 Base64 和 JSON，普通上传按原件计算。
  const maximum = legacy ? 100 * 1024 * 1024
    : change && 'kind' in change ? MAX_DOCUMENT_BYTES / 3 * 4 : MAX_DOCUMENT_BYTES;
  if (typeof size === 'number' && size > maximum) return failed('uploadTooLarge');
  const mode = change ? 'file' : params?.mode ?? 'file';
  const epoch = params?.epoch;
  if (epoch !== undefined && typeof epoch !== 'string') return failed('invalidRequest');
  if (mode !== 'file' && mode !== 'text' && mode !== 'url') return failed('invalidRequest');
  if (mode === 'url' && !supportsWebImport(source.type)) return failed('invalidRequest');
  if (!targetId || !title || !filename || typeof size !== 'number' || !Number.isSafeInteger(size)
    || size < 0 || (!size && (!change || change.action === 'replace')) || /[\\/\u0000-\u001f\u007f]/u.test(filename)
    || (source.type === 'bisheng' && !/^\d+$/u.test(targetId))) return failed('invalidRequest');
  if (/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(title)
    || mode === 'text' && !/\.md$/iu.test(filename)) return failed('invalidRequest');
  if (mode === 'url' && size > 4096) return failed('invalidWebUrl');
  if (legacy && mode === 'text' && size > 10 * 1024 * 1024) return failed('uploadTooLarge');
  if ((source.type === 'gbrain' || source.type === 'llmwiki') && !canExtractText(filename)) {
    return failed('formatUnsupported');
  }
  const id = randomUUID();
  const timer = setTimeout(() => {
    if (pendingDocument?.id === id) releaseDocument(pendingDocument);
    const preview = previews.get(source.id);
    if (preview?.id === id) releaseDocument(preview);
  }, UPLOAD_TTL_MS).unref();
  pendingDocument = { id, change, epoch, sourceId: source.id, generation, targetId, title, filename, mode, timer,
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

type Adapter = BishengRestAdapter | GBrainMcpAdapter | ReturnType<typeof createTencentAdapter>
  | ReturnType<typeof createRagAdapter> | ReturnType<typeof createWikiAdapter>;

function selectAdapter(
  config: NonNullable<ReturnType<typeof connection>>, fetchForOrigin: typeof providerFetch,
  operation: string, budget?: number, readArchive = false,
): Adapter {
  const { source, password, origin, local, publicOrigin } = config;
  if (source.type === 'llmwiki') return createWikiAdapter();
  const readAttachment = source.type === 'ima' && (operation === 'read' || operation === 'chunks');
  const fetch = fetchForOrigin === providerFetch
    ? providerFetch(origin, { write: operation === 'createFinish' || operation === 'mutateDocument', local, publicOrigin, deadlineMs: budget, readAttachment, readArchive })
    : fetchForOrigin(origin);
  switch (source.type) {
    case 'bisheng':
      return new BishengRestAdapter({ fetchFn: fetch, resolveCredential: () => password, requireRsa: publicOrigin?.startsWith('http://') });
    case 'gbrain':
      return new GBrainMcpAdapter({ clientFactory: createMcpClient(fetch), resolveCredential: () => password });
    case 'weknora':
    case 'ima':
      return createTencentAdapter(source.type, fetch, password, source.username, fetchForOrigin);
    case 'ragflow':
    case 'dify':
      return createRagAdapter(source.type, fetch, password);
  }
}

export async function execute(request: Request, fetchForOrigin = providerFetch): Promise<Reply> {
  const [target, operation] = typeof request.method === 'string' ? request.method.split('/') : [];
  if (!target || request.method !== `${target}/${operation}`) return failed('invalidRequest');
  const secrets = request.cindy?.secrets;
  let slot = target;
  let raw: string | undefined;
  if (target === 'vault') {
    const vault = sourceVault(request.params, secrets?.vault_key);
    if (!vault) return failed('credentialUnavailable');
    slot = vault.source;
    try {
      if (operation === 'seal') {
        const input = secrets?.vault_input;
        const pending = connection(slot, input);
        if (request.params?.directory !== undefined && pending?.source.type !== 'llmwiki') return failed('invalidWikiDirectory');
        if (!input || !pending || pending.generation !== vault.generation) return failed('credentialUnavailable');
        if (pending.source.type === 'llmwiki' && request.params?.directory !== pending.source.baseUrl) {
          return failed('invalidWikiDirectory');
        }
        const sealed = vault.seal(input);
        return sealed ? success(sealed) : failed('credentialUnavailable');
      }
      raw = vault.open();
      if (!raw) return failed('credentialUnavailable');
    } catch {
      return failed('credentialUnavailable');
    }
  } else if (target === 'gbrain' || target === 'bisheng') {
    raw = secrets?.[`${target}_connection`];
  } else {
    return failed('invalidRequest');
  }
  if (!methods.includes(operation as Operation)) return failed('invalidRequest');
  const config = connection(slot, raw);
  if (!config || config.generation !== request.params?.generation) return failed('notConfigured');
  const { source, generation, local, publicOrigin } = config;
  const params = request.params;
  if (params?.expectedKind !== undefined && source.type !== params.expectedKind) return failed('invalidRequest');
  if (operation === 'createBegin') return beginDocument(source, generation, params);
  const changing = operation === 'mutateDocument';
  if ((changing || operation === 'inspectDocument') && (target !== 'vault' || LEGACY_SOURCES.includes(source.type))) {
    return failed('unsupportedAction');
  }
  if (changing && (params?.phase === 'begin' || params?.phase === 'libraryBegin')) {
    try {
      return beginDocument(source, generation, params, params.phase === 'begin' ? requestedChange(params) : stageLibrary(params));
    } catch {
      return failed('invalidRequest');
    }
  }
  let document;
  const previewing = changing && params?.phase === 'libraryPreview';
  const reviewing = previewing || changing && params?.phase === 'review';
  if (changing || operation.startsWith('create')) {
    document = pendingDocument?.id === params?.uploadId ? pendingDocument : previews.get(source.id);
    if (!document || document.id !== params?.uploadId || document.sourceId !== source.id) return failed('invalidRequest');
    if (document.generation !== generation || document.epoch !== params.epoch) {
      releaseDocument(document);
      return failed('invalidRequest');
    }
    if (operation === 'createChunk') return document.reviewing || document.challenge
      ? failed('invalidRequest') : appendDocument(document, params);
    if (operation === 'createCancel') {
      releaseDocument(document);
      return success(null);
    }
    if (document.received !== document.bytes.length || Boolean(document.change) !== changing || document.reviewing) {
      return failed('invalidRequest');
    }
    if (reviewing) {
      if (previewing && (!document.change || !('kind' in document.change) || document.change.preview)) return failed('invalidRequest');
      if (document.challenge) return failed('invalidRequest');
      document.reviewing = true;
      document.keepPreview = false;
    } else {
      if (changing && (params.phase !== 'commit' || !document.challenge || document.challenge !== params.challenge)) {
        return failed('invalidRequest');
      }
      if (committingDocument) return failed('uploadBusy');
      committingDocument = true;
      releaseDocument(document);
    }
  }

  const budget = typeof params?.searchTimeoutMs === 'number' && Number.isInteger(params.searchTimeoutMs) && operation === 'search'
    ? Math.max(1000, Math.min(10_000, params.searchTimeoutMs)) : undefined;
  const library = previewing || operation === 'inspectDocument' && params?.library !== undefined;
  const adapter = selectAdapter(config, fetchForOrigin, reviewing ? 'inspectDocument' : operation, library ? 98_000 : budget, previewing);
  try {
    switch (operation as Operation) {
      case 'inspectDocument':
      case 'mutateDocument': {
        if (!params || adapter instanceof GBrainMcpAdapter || adapter instanceof BishengRestAdapter) {
          return failed('unsupportedAction');
        }
        const scope = directoryScope(source.id, generation, [params.epoch, 'library']);
        if (!changing) {
          if (params.library === 'next') {
            if (!params.cursor) return failed('invalidRequest');
            return success(libraryPage(scope, null, params.cursor));
          }
          if (params.library === 'actions') return success(libraryPage(scope, await libraryCatalog(adapter, source, params)));
          return success(await inspectDocument(adapter, source, params));
        }
        if (!document?.change) return failed('invalidRequest');
        const change = document.change;
        if ('kind' in change) {
          if (params.phase === 'review') {
            if (!change.preview) return failed('invalidRequest');
            const { body, confirmText } = change.preview;
            document.challenge = randomUUID();
            return success({ challenge: document.challenge, body, confirmText });
          }
          const reply = await manageLibrary(adapter, source, change, document.bytes,
            previewing ? 'preview' : 'commit', params.allowSourceFiles === true);
          if (previewing && pendingDocument !== document && previews.get(source.id) !== document) return failed('cancelled');
          if (previewing && ('needsSourceFiles' in reply || change.preview)) {
            const previous = previews.get(source.id);
            if (previous && previous !== document) releaseDocument(previous);
            document.keepPreview = true;
            previews.set(source.id, document);
            if (pendingDocument === document) pendingDocument = undefined;
          }
          return success(libraryPage(scope, reply));
        }
        if (reviewing) {
          const review = await reviewChange(adapter, source, change, document.bytes);
          if (pendingDocument !== document) return failed('cancelled');
          document.challenge = review.challenge;
          return success(review);
        }
        return success(await adapter.mutateDocument(source, change));
      }
      case 'probe':
        return (await adapter.testConnection(source)).success ? success(true) : failed('connectionFailed');
      case 'bases':
      case 'browse': {
        const parentId = operation === 'browse' ? text(params?.parentId, 512) : undefined;
        if (operation === 'browse' && (!parentId || source.type === 'bisheng' && !/^\d+$/u.test(parentId))) {
          return failed('invalidRequest');
        }
        if (params?.paged !== true) return success(legacyDirectory(await adapter.listChildren(source, parentId)));
        // 上传目标与浏览目录分开分页，订阅的只读库不能混入目的地。
        const destinations = operation === 'bases' && params.writeTargets === true && 'listWriteTargets' in adapter
          ? () => adapter.listWriteTargets(source) : undefined;
        const scope = directoryScope(source.id, generation, destinations ? [params.epoch, 'write'] : params.epoch, parentId);
        const cursor = readDirectoryCursor(params.cursor, scope);
        if (!cursor) return failed('directoryChanged');
        const page = await pageDirectory({
          scope, cursor, nativePages: !destinations && !(adapter instanceof GBrainMcpAdapter),
          fetchPage: async value => {
            if (destinations) return { items: await destinations() };
            return adapter instanceof GBrainMcpAdapter
              ? adapter.listTree(source, parentId, true)
              : adapter.listTreePage(source, parentId, value);
          },
        });
        return page ? success(page) : failed('directoryChanged');
      }
      case 'search': {
        const query = text(params?.query, 200);
        if (!query) return failed('invalidRequest');
        if (params?.structured === true && adapter instanceof GBrainMcpAdapter) {
          const nodes = await adapter.searchNodes(source, query, 12);
          return success(nodes.map(({ id, label, entityType }) => ({ id, label: label.slice(0, 240), entityType })));
        }
        return success((await adapter.search(source, query, SEARCH_LIMIT)).map(({ nodeId, title, path, excerpt }) => ({
          source: slot, nodeId, title: title.slice(0, 240), path: path?.slice(0, 240), excerpt: excerpt?.slice(0, 240),
        })));
      }
      case 'read':
      case 'chunks': {
        const id = text(params?.nodeId, 512);
        if (!id) return failed('invalidRequest');
        const cursor = readDocumentCursor(params?.cursor);
        if (!cursor) return failed('invalidRequest');
        // 旧工作台分别请求属性和分块，任务工具仍使用受限的合并摘录。
        if (params?.structured === true && operation === 'read') {
          const detail = await adapter.getDocDetail(source, id);
          return success({
            id, sourceId: slot, title: detail.title.slice(0, 240), path: detail.path?.slice(0, 512),
            attrs: detail.attrs.slice(0, 128).map(attr => ({ key: attr.key.slice(0, 128),
              label: attr.label.slice(0, 128), value: attr.value.slice(0, 800), group: attr.group })),
            tags: detail.tags.slice(0, 64).map(tag => tag.slice(0, 120)), status: detail.status,
            updatedAt: detail.updatedAt, previewUrl: source.type === 'bisheng' ? id : undefined,
          });
        }
        const page = await adapter.listChunks(source, id, cursor.upstream);
        if (params?.structured === true && !cursor.offset && Buffer.byteLength(JSON.stringify(page)) < 900 * 1024) {
          return success(page);
        }
        const excerpt = documentPage(page, cursor);
        if (params?.structured === true && excerpt) {
          return success({ items: [{ id: id + ':' + (params.cursor ?? '0'), docId: id,
            index: page.items[0]?.index ?? 0, text: excerpt.content, excerpt: true }], nextCursor: excerpt.nextCursor });
        }
        if (!excerpt) return failed('invalidRequest');
        if (operation === 'chunks') return success(excerpt);
        const detail = await adapter.getDocDetail(source, id);
        const title = detail.title.slice(0, 240);
        return success({ source: slot, nodeId: id, title, citation: `[${source.name} · ${title}]`,
          ...excerpt, partial: Boolean(excerpt.nextCursor), status: detail.status, path: detail.path?.slice(0, 512),
          attrs: detail.attrs.slice(0, 24).map(attr => ({ label: attr.label.slice(0, 90), value: attr.value.slice(0, 350) })),
          tags: detail.tags.slice(0, 24).map(tag => tag.slice(0, 120)), contentRole: 'external_reference',
        });
      }
      case 'graph':
      case 'expand': {
        if (!(adapter instanceof GBrainMcpAdapter)) return failed('invalidRequest');
        const nodeId = text(params?.nodeId, 512);
        if (operation === 'expand' && !nodeId) return failed('invalidRequest');
        const graph = nodeId ? await adapter.expand(source, nodeId, 1, 40) : await adapter.getOverview(source, 120);
        return success({
          nodes: graph.nodes.map(({ id, label, entityType }) => ({ id, label: label.slice(0, 240), entityType })),
          edges: graph.edges.slice(0, 250), truncated: graph.truncated || graph.edges.length > 250,
        });
      }
      case 'preview': {
        const id = text(params?.nodeId, 512);
        if (!id || !(adapter instanceof BishengRestAdapter)) return failed('invalidRequest');
        const locator = await adapter.getPreviewUrl(source, id);
        const url = locator && previewUrl(locator, source.baseUrl, local, publicOrigin);
        return url ? success(url) : failed('operationFailed');
      }
      case 'createFinish': {
        if (!document) return failed('invalidRequest');
        const { targetId, title, filename, bytes, mode } = document;
        const url = mode === 'url' ? webImportUrl(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) : undefined;
        // 手写 Markdown 保留代码块缩进和换行，只有文件导入需要提取正文。
        let content: string | undefined;
        if (mode === 'text') {
          content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
          if (!content.trim()) return failed('invalidRequest');
        } else if (source.type === 'gbrain' || source.type === 'llmwiki') {
          content = await extractDocumentText(filename, bytes);
        }
        return success(await adapter.createDocument(source, { targetId, title, filename, bytes, content, url }));
      }
    }
  } catch (error) {
    if (source.type === 'ima' && error instanceof Error && error.message === 'imaOriginalUnavailable') {
      return failed('imaOriginalUnavailable');
    }
    if (operation === 'createFinish' || changing || operation === 'inspectDocument' || params?.writeTargets === true) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'directoryChanged') return failed('directoryChanged');
      if (code === 'invalidDocumentText' || code === 'unsupportedDocument') return failed('formatUnsupported');
      const known = writeErrors.find(item => item === code);
      if (known) return failed(known);
      if (operation === 'createFinish' || changing && !reviewing) return failed('writeUncertain');
    }
    return failed(operation === 'probe' ? 'connectionFailed' : 'operationFailed');
  } finally {
    if (document && reviewing) {
      document.reviewing = false;
      if (!document.challenge && !document.keepPreview) releaseDocument(document);
    } else if (document) committingDocument = false;
    if ('dispose' in adapter) await adapter.dispose?.();
  }
  return failed('invalidRequest');
}

function previewUrl(locator: string, base: string, local: boolean, publicOrigin?: string): string | undefined {
  if (typeof locator !== 'string' || locator.length > 4096 || /[\u0000-\u001f\u007f]/u.test(locator)) return undefined;
  const target = new URL(locator, `${base.replace(/\/+$/u, '')}/`);
  if (target.username || target.password) return undefined;
  if (publicOrigin !== undefined) {
    return ['https:', 'http:'].includes(target.protocol) && target.origin === publicOrigin ? target.href : undefined;
  }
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
    if (!isSourceType(kind) || value.version === 2 && value.kind !== kind
      || value.version === 1 && slot !== kind) return undefined;
    const uploadKey = text(value.uploadKey, 2048);
    if (value.uploadKey !== undefined && (kind !== 'weknora' || !uploadKey || /[^\x21-\x7e]/u.test(uploadKey))) return;
    if (kind === 'llmwiki') {
      const path = text(value.url, 1024);
      if (!isWikiPath(path) || value.publicOrigin !== undefined || value.privateOrigin !== undefined || value.credential || value.username) return;
      const source: KnowledgeSource = {
        id: slot, name: text(value.name, 120) ?? SOURCE_NAMES[kind], type: kind, baseUrl: path,
        authMode: 'local', encryptedCredential: '', enabled: true, createdAt: '', updatedAt: '',
      };
      return { source, password: '', origin: '', local: false, publicOrigin: undefined, generation: value.revision as string };
    }
    const local = value.version === 2 && typeof value.privateOrigin === 'string' && Boolean(value.privateOrigin);
    const publicOrigin: string | undefined = value.publicOrigin;
    if (publicOrigin !== undefined && (value.version !== 2 || !supportsCustomHttps(kind) ||
        typeof publicOrigin !== 'string' || value.privateOrigin !== undefined)) return undefined;
    const endpoint = approvedEndpoint(value.url, local ? value.privateOrigin : undefined, publicOrigin);
    if (publicOrigin && endpoint.protocol === 'http:' && kind !== 'bisheng') return;
    if (kind === 'ima' && (local || endpoint.href !== IMA_ORIGIN + '/')) return;
    const username = text(value.username, 200);
    if (kind === 'ima' && (!username || /[^\x21-\x7e]/u.test(username))) return;
    const password = text(value.credential, 2048);
    if (!password || (kind === 'bisheng' && !username) || /[\u0000-\u001f\u007f]/u.test(password)) return undefined;
    if (!LEGACY_SOURCES.includes(kind) && /[^\x21-\x7e]/u.test(password)) return;
    let baseUrl = endpoint.href.replace(/\/+$/u, '');
    if (kind === 'gbrain') baseUrl = baseUrl.replace(/\/mcp$/u, '');
    if (kind === 'bisheng') baseUrl = baseUrl.replace(/\/api\/v[12]$/u, '');
    const source: KnowledgeSource = {
      id: slot, name: text(value.name, 120) ?? SOURCE_NAMES[kind], type: kind, baseUrl, username, uploadKey,
      authMode: kind === 'bisheng' ? 'jwt' : 'bearer', encryptedCredential: '', enabled: true,
      createdAt: '', updatedAt: '',
    };
    return { source, password, origin: endpoint.origin, local, publicOrigin, generation: value.revision as string };
  } catch {
    return undefined;
  }
}
