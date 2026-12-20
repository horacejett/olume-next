// 腾讯 WeKnora v0.9.1 内置 MCP 和 ima-skills 1.1.10 OpenAPI。
// 来源、接口契约与保留差异见 docs/upstream-parity/legacy-plugins-20261217/knowledge-tencent.md。
import { IMA_ORIGIN } from '../connection-state.js';
import { canExtractText, extractDocumentText, titledFilename } from './document-text.js';
import { createMcpClient, type McpClientLike } from './mcp.js';
import { collectPages, row, rows, type Row } from './provider-read.js';
import { providerFetch } from './transport.js';
import { fullIndex } from './tencent-management-retrieval.js';
import { baseActions, basePlan, createPlan, sourceActions } from './tencent-management.js';
import { noteActions, notePlan, searchNotes } from './tencent-ima-notes.js';
import { imaActions, imaPlan } from './tencent-management-ima.js';
import { batches, list as inputList, plan, selected, text as inputText, uploadFiles, type Scope } from './tencent-management-shared.js';
import { checkReceipt, segments, validId, versionOf, WeKnoraApi, type TencentDocument } from './tencent-weknora.js';
import { imaCosHostname, imaFileType, uploadImaFileToCos } from './tencent-ima-upload.js';
import type {
  DocumentMutation, DocumentState, MutationResult, KnowledgeDocumentCreateResult, KnowledgeDocumentWriteInput,
  KnowledgeChunkPage, KnowledgeDocDetail, KnowledgeNode, KnowledgeSearchAdapter, KnowledgeSearchResult,
  KnowledgeSource, KnowledgeTreeAdapter, KnowledgeTreePage, LibraryInput, LibraryManager, LibraryPlan, LibraryState,
} from './types.js';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function required(value: unknown): string {
  const result = text(value);
  if (!result) throw new Error('invalidResponse');
  return result;
}

// 服务返回的 ID 只作为协议参数传递，不参与地址、工具名或权限的构造。
function key(...parts: string[]) {
  return Buffer.from(JSON.stringify(parts)).toString('base64url');
}

function decode(id: string): string[] {
  const parts: unknown = JSON.parse(Buffer.from(id, 'base64url').toString());
  if (!Array.isArray(parts) || !parts.every(item => typeof item === 'string' && item.trim())
    || key(...parts) !== id) throw new Error('invalidRequest');
  return parts;
}

function item(source: KnowledgeSource, id: string, kind: KnowledgeNode['kind'], title: string, parentId?: string): KnowledgeNode {
  return { id, sourceId: source.id, title, parentId, kind, hasChildren: kind !== 'doc' };
}

function hit(source: KnowledgeSource, nodeId: string, title: string, excerpt: string): KnowledgeSearchResult {
  return { sourceId: source.id, sourceName: source.name, nodeId, title, excerpt, kind: 'doc' };
}

function singleChunk(docId: string, content: string): KnowledgeChunkPage {
  // 维基与 ima 合成的展示块没有可修改的上游分块 ID。
  return { items: [{ docId, id: docId, index: 0, text: required(content), excerpt: true }] };
}

function readOnly(title: string, version: string, reason: string): TencentDocument {
  return { state: { title, version, actions: [], reason }, submit: async () => { throw new Error('unsupportedAction'); } };
}

async function documentText(input: Pick<DocumentMutation, 'content' | 'bytes' | 'filename'>) {
  if (input.content?.trim()) return input.content;
  if (!input.bytes || !input.filename || !canExtractText(input.filename)) throw new Error('formatUnsupported');
  const { bytes } = input;
  return extractDocumentText(input.filename, Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
}

abstract class TencentSource implements KnowledgeTreeAdapter, KnowledgeSearchAdapter, LibraryManager {
  abstract libraryActions(source: KnowledgeSource, baseId?: string, selection?: LibraryInput): Promise<LibraryState>;
  abstract planLibrary(source: KnowledgeSource, input: LibraryInput): Promise<LibraryPlan>;
  protected abstract resolve(source: KnowledgeSource, id: string, chunkId?: string): Promise<TencentDocument>;

  async inspectDocument(source: KnowledgeSource, id: string, chunkId?: string) {
    return (await this.resolve(source, id, chunkId)).state;
  }

  async mutateDocument(source: KnowledgeSource, input: DocumentMutation): Promise<MutationResult> {
    // 本地文件先提取正文，再重取服务端版本，缩短校验和提交的间隔。
    if (input.action === 'replace') input = { ...input, content: await documentText({ ...input, content: undefined }) };
    const { state, submit } = await this.resolve(source, input.nodeId, input.chunkId);
    if (state.version !== input.expectedVersion) throw new Error('documentChanged');
    if (!state.actions.includes(input.action)) throw new Error('writeDenied');
    if (['edit', 'editChunk', 'append'].includes(input.action) && !input.content?.trim()) throw new Error('invalidRequest');
    if (input.action === 'rename' && !input.title?.trim()) throw new Error('invalidRequest');
    try {
      return await submit(input);
    } catch (error) {
      if (error instanceof Error && ['writeDenied', 'documentChanged', 'documentExists', 'invalidRequest', 'indexingFailed',
        'unsupportedAction', 'uploadTooLarge', 'requestFailed'].includes(error.message)) throw error;
      throw new Error('writeUncertain');
    }
  }

  abstract listWriteTargets(source: KnowledgeSource): Promise<KnowledgeNode[]>;
  abstract createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult>;
  abstract listTreePage(source: KnowledgeSource, parentId?: string, cursor?: string): Promise<KnowledgeTreePage>;
  abstract getDocDetail(source: KnowledgeSource, docId: string): Promise<KnowledgeDocDetail>;
  abstract listChunks(source: KnowledgeSource, docId: string, cursor?: string): Promise<KnowledgeChunkPage>;
  abstract search(source: KnowledgeSource, query: string, limit?: number): Promise<KnowledgeSearchResult[]>;
  dispose?(): Promise<void>;

  listBases(source: KnowledgeSource) {
    return this.listChildren(source);
  }

  listChildren(source: KnowledgeSource, parentId?: string) {
    return collectPages(cursor => this.listTreePage(source, parentId, cursor));
  }

  async testConnection(source: KnowledgeSource) {
    await this.listTreePage(source);
    return { success: true, message: '连接成功', timestamp: new Date().toISOString() };
  }
}

class WeKnora extends TencentSource {
  private session?: Promise<McpClientLike>;
  private tools?: Set<string>;
  private readonly pages = new Map<string, Promise<Row>>();

  constructor(private fetch: typeof globalThis.fetch, private token: string) { super(); }

  private client(source: KnowledgeSource) {
    return this.session ??= createMcpClient(this.fetch)(source.baseUrl, { Authorization: 'Bearer ' + this.token });
  }

  async dispose() {
    const client = await this.session?.catch(() => undefined);
    await client?.close();
  }

  private async call(source: KnowledgeSource, name: string, args: Row = {}): Promise<Row> {
    const client = await this.client(source);
    const result = await client.callTool({ name, arguments: args });
    if (result.isError) {
      const reason = result.content?.find(part => part.type === 'text')?.text ?? '';
      if (['add_document', 'update_document', 'delete_document'].includes(name) &&
          /not allowed|unauthorized|forbidden|permission|access denied|无权限/iu.test(reason)) {
        throw new Error('writeDenied');
      }
      throw new Error('toolFailed');
    }
    if (result.structuredContent) return row(result.structuredContent);
    const raw = result.content?.find(part => part.type === 'text')?.text;
    return row(JSON.parse(required(raw)));
  }

  // 工具可按端点单独关闭。仅在发现端点有相应权限时展示目录和检索。
  private async capabilities(source: KnowledgeSource) {
    if (!this.tools) {
      const client = await this.client(source);
      if (!client.listTools) throw new Error('capabilityUnavailable');
      const tools = new Set<string>();
      let cursor: string | undefined;
      const seen = new Set<string>();
      do {
        const page = await client.listTools({ cursor });
        for (const tool of page.tools) tools.add(tool.name);
        cursor = page.nextCursor;
        if (cursor && seen.has(cursor)) throw new Error('invalidCursor');
        if (cursor) seen.add(cursor);
      } while (cursor);
      this.tools = tools;
    }
    const tools = this.tools;
    const docs = tools.has('read_document') && tools.has('list_documents');
    const wiki = tools.has('wiki_read_page') && tools.has('wiki_index');
    const writable = tools.has('add_document') || Boolean(source.uploadKey);
    if (!tools.has('list_knowledge_bases') || !(docs || wiki || writable)) throw new Error('capabilityUnavailable');
    return { docs, wiki, writable, tools };
  }

  private async bases(source: KnowledgeSource, { docs, wiki, writable }: { docs: boolean; wiki: boolean; writable: boolean }) {
    const data = await this.call(source, 'list_knowledge_bases');
    return rows(data.knowledge_bases).map(kb => ({
      id: required(kb.id), name: required(kb.name),
      wiki: wiki && Array.isArray(kb.capabilities) && kb.capabilities.includes('wiki'),
      retrievable: !Array.isArray(kb.capabilities) || kb.capabilities.some(c => c === 'semantic' || c === 'keyword'),
    })).filter(kb => docs || kb.wiki || writable);
  }

  private async libraryScope(source: KnowledgeSource, baseId: string): Promise<Scope> {
    const api = new WeKnoraApi(source, this.fetch);
    const bases = await this.bases(source, await this.capabilities(source));
    const current = bases.find(kb => key(kb.wiki ? 'knowledge+wiki' : 'knowledge', kb.id) === baseId);
    if (!current) throw new Error('writeDenied');
    const base = 'knowledge-bases/' + validId(current.id);
    const info = await api.request(base);
    if (info.id !== current.id || info.name !== current.name) throw new Error('documentChanged');
    const wiki = current.wiki || info.type === 'wiki' || row(info.indexing_strategy ?? {}).wiki_enabled === true;
    return { api, kb: current.id, base, info, name: current.name, wiki,
      bases: bases.map(kb => ({ id: kb.id, title: kb.name })) };
  }

  async libraryActions(source: KnowledgeSource, baseId?: string, selection?: LibraryInput) {
    if (!source.uploadKey) return { title: source.name, actions: [], reason: '库管理需要另行配置同源 WeKnora 服务 API 密钥。' };
    if (!baseId) return sourceActions(new WeKnoraApi(source, this.fetch), source.name, selection);
    return baseActions(await this.libraryScope(source, baseId), selection);
  }

  async planLibrary(source: KnowledgeSource, input: LibraryInput): Promise<LibraryPlan> {
    if (!input.baseId) {
      const bases = await this.bases(source, await this.capabilities(source));
      return createPlan(new WeKnoraApi(source, this.fetch), bases.map(kb => ({ id: kb.id, title: kb.name })), input);
    }
    const scope = await this.libraryScope(source, input.baseId);
    if (input.action === 'batchUpload') {
      const targetId = input.baseId;
      const files = uploadFiles(input);
      return plan(input, [scope.kb, scope.info.updated_at], '上传 ' + files.length + ' 个文件到「' + scope.name + '」',
        files.map(file => file.filename), () => batches(files, 1, async ([file]) => {
          const result = await this.createDocument(source, { targetId, ...file });
          return { status: result.status, message: '已上传「' + file.filename + '」' };
        }), files.length);
    }
    return basePlan(scope, input, decode);
  }

  async listTreePage(source: KnowledgeSource, parentId?: string, cursor?: string): Promise<KnowledgeTreePage> {
    const access = await this.capabilities(source);
    const { docs, wiki } = access;
    if (!parentId) {
      return { items: (await this.bases(source, access)).map(kb =>
        item(source, key(kb.wiki ? 'knowledge+wiki' : 'knowledge', kb.id), 'base', kb.name)) };
    }
    const [kind, kb, extra] = decode(parentId);
    if (!kb || extra) throw new Error('invalidRequest');
    if (kind === 'wiki' && wiki) {
      const result = await this.call(source, 'wiki_index', { knowledge_base_id: kb, limit: 200 });
      const groups = rows(result.groups ?? []);
      const incomplete = groups.some(group => Boolean(group.next_cursor) || Number(group.total) > rows(group.items ?? []).length);
      if (incomplete && source.uploadKey) {
        try {
          const pages = await fullIndex(new WeKnoraApi(source, this.fetch), kb);
          return { items: pages.map(page => item(source, key('page', kb, required(page.slug)), 'doc',
            text(page.title) || required(page.slug), parentId)) };
        } catch (err) {
          // 只有 MCP 权限时仍展示已获得的目录，并保留不完整标记。
          if (!(err instanceof Error) || !['writeDenied', 'documentChanged'].includes(err.message)) throw err;
        }
      }
      return {
        items: groups.flatMap(group => rows(group.items ?? []).map(page =>
          item(source, key('page', kb, required(page.slug)), 'doc', text(page.title) || required(page.slug), parentId))),
        incomplete,
      };
    }
    if (kind !== 'knowledge' && kind !== 'knowledge+wiki') throw new Error('invalidRequest');
    const page = Number(cursor ?? 1);
    if (!Number.isSafeInteger(page) || page < 1) throw new Error('invalidCursor');
    const items: KnowledgeNode[] = [];
    if (wiki && kind === 'knowledge+wiki' && page === 1) items.push(item(source, key('wiki', kb), 'folder', '维基页面', parentId));
    if (!docs) return { items };
    const result = await this.call(source, 'list_documents', { knowledge_base_id: kb, page, page_size: 100 });
    const documents = rows(result.documents);
    for (const doc of documents) {
      items.push(item(source, key('doc', required(doc.id)), 'doc', text(doc.title) || text(doc.file_name) || '未命名文档', parentId));
    }
    const hasMore = documents.length > 0 && page * Number(result.page_size ?? 100) < Number(result.total);
    return { items, nextCursor: hasMore ? String(page + 1) : undefined };
  }

  async listWriteTargets(source: KnowledgeSource) {
    if (!(await this.capabilities(source)).writable) throw new Error('writeDenied');
    const bases = await this.listBases(source);
    if (!source.uploadKey) return bases;
    const pages: KnowledgeNode[] = [];
    for (const base of bases) {
      const [kind, kb] = decode(base.id);
      if (kind === 'knowledge+wiki') {
        pages.push({ ...item(source, key('wiki', kb), 'base', base.title + ' / 维基页面'), wikiTarget: true });
      }
    }
    return [...bases, ...pages];
  }

  // WeKnora 内置 MCP 接受 Markdown 和网址。原件上传用独立授权的同源 API，不转发 MCP 令牌。
  private async restCreate(source: KnowledgeSource, kb: string, input: KnowledgeDocumentWriteInput) {
    const api = new WeKnoraApi(source, this.fetch);
    const endpoint = 'knowledge-bases/' + validId(kb) + '/knowledge/';
    let body: FormData | Row;
    let action: string;
    if (input.url || input.content) {
      action = input.url ? 'url' : 'manual';
      body = input.url
        ? { url: input.url, title: input.title }
        : { content: input.content, title: input.title, status: 'publish' };
    } else {
      action = 'file';
      const filename = titledFilename(input.title, input.filename);
      if (/[\\/]/u.test(filename)) throw new Error('invalidRequest');
      body = new FormData();
      body.append('file', new Blob([input.bytes]), input.filename);
      body.append('fileName', filename);
    }
    const doc = await api.request(endpoint + action, 'POST', body);
    if (doc.knowledge_base_id && doc.knowledge_base_id !== kb) throw new Error('writeUncertain');
    return doc;
  }

  async createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult> {
    // 写入前重取服务端授权列表。目录 ID 可能过时，知识库名也可能与其他库的 ID 相同。
    const targets = await this.listWriteTargets(source);
    if (!targets.some(base => base.id === input.targetId)) throw new Error('writeDenied');
    const [kind, kb] = decode(input.targetId);
    if (kind === 'wiki') {
      if (input.url) throw new Error('formatUnsupported');
      // 对应上游 wiki_page.go 的 normalizeSlug。页面类型可在属性中继续修改。
      const slug = 'concept/' + input.title.trim().toLowerCase().replaceAll(' ', '-');
      const documentId = key('page', kb, slug);
      if (documentId.length > 512 || /[|\[\]]/u.test(slug)) throw new Error('invalidRequest');
      const api = new WeKnoraApi(source, this.fetch);
      await api.createWiki(kb, slug, input.title, await documentText(input));
      return { sourceId: source.id, targetId: input.targetId, documentId, title: input.title, status: 'completed' };
    }
    const file = !input.content && !input.url;
    let doc: Row;
    if (source.uploadKey && (file || !this.tools?.has('add_document'))) {
      doc = await this.restCreate(source, kb, input);
    } else {
      if (file && !canExtractText(input.filename)) throw new Error('textOnly');
      const args = input.url ? { url: input.url } : { content: await documentText(input), publish: true };
      const result = await this.call(source, 'add_document', { knowledge_base_id: kb, title: input.title, ...args });
      if (result.knowledge_base_id !== kb) throw new Error('writeUncertain');
      doc = row(result.document);
    }
    if (doc.parse_status === 'failed') throw new Error('indexingFailed');
    return {
      sourceId: source.id, targetId: input.targetId, documentId: key('doc', required(doc.id)), title: input.title,
      status: doc.parse_status === 'completed' ? 'completed' : 'processing',
    };
  }

  // 逐次查询 MCP 工具和库范围。提交时不复用浏览缓存，也不依据同名文档确认对象。
  protected async resolve(source: KnowledgeSource, nodeId: string, chunkId?: string): Promise<TencentDocument> {
    this.tools = undefined;
    this.pages.clear();
    const access = await this.capabilities(source);
    const bases = await this.bases(source, access);
    const [kind, id, slug, extra] = decode(nodeId);
    if (extra || !id) throw new Error('invalidRequest');
    const api = source.uploadKey ? new WeKnoraApi(source, this.fetch) : undefined;
    if (kind === 'page' && slug && !chunkId) {
      if (!bases.some(kb => kb.id === id && kb.wiki)) throw new Error('writeDenied');
      if (api) return api.wiki(id, slug);
      const doc = await this.read(source, nodeId);
      return readOnly(required(row(doc.document).title), versionOf(nodeId, doc.content),
        'WeKnora 的维基 MCP 仅供阅读。请在连接中配置有读写权限的服务 API 密钥。');
    }
    if (kind !== 'doc' || slug) throw new Error('invalidRequest');
    if (!access.docs) throw new Error('writeDenied');
    let doc: Row;
    let kb: string;
    let fragments: unknown;
    if (api) {
      doc = await api.request('knowledge/' + validId(id));
      kb = required(doc.knowledge_base_id);
    } else {
      const result = await this.read(source, nodeId);
      kb = required(row(result.knowledge_base).id);
      doc = row(result.document);
      fragments = result.chunks;
    }
    if (doc.id !== id || !bases.some(base => base.id === kb)) throw new Error('writeDenied');
    const title = text(doc.title) || text(doc.file_name) || '未命名文档';
    const manual = doc.type ? doc.type === 'manual' : doc.source === 'manual' || doc.file_type === 'manual';
    const meta = manual && doc.metadata ? row(doc.metadata) : {};
    const draft = doc.parse_status === 'draft' || meta.status === 'draft';
    const version = versionOf(nodeId, kb, title, doc.updated_at, doc.file_hash, doc.folder_path,
      doc.parse_status, doc.description, doc.custom_metadata, meta.version, meta.content, meta.status, fragments);
    if (chunkId) {
      if (api) return api.chunk(id, chunkId, title, version);
      return readOnly(title, version, '分块维护需要有读写权限的 WeKnora 服务 API 密钥。');
    }
    const state: DocumentState = { title, version, actions: [] };
    if (doc.parse_status === 'deleting') return readOnly(title, version, '文档正在删除。');
    if (manual && (api || access.tools.has('update_document'))) {
      state.actions.push('edit', 'replace');
      // MCP 只提供分块，重叠、过滤或截断的正文不可冒充完整原文。
      if (typeof meta.content === 'string') state.content = meta.content;
      else state.warning = 'MCP 未提供完整原文。编辑时请粘贴完整 Markdown，提交会覆盖整篇文档。';
    }
    if (api) {
      state.summary = text(doc.description);
      if (doc.custom_metadata) state.metaFields = JSON.stringify(row(doc.custom_metadata));
      state.path = [text(doc.folder_path), title].filter(Boolean).join('/');
      state.actions.push('rename', 'metadata', 'moveFolder');
      const running = ['pending', 'processing', 'finalizing'].includes(text(doc.parse_status));
      if (!draft) state.actions.push(running ? 'stop' : 'reparse');
      if (doc.parse_status === 'completed' && bases.some(base => base.id !== kb)) state.actions.push('move');
    } else {
      state.reason = '配置有读写权限的 WeKnora 服务 API 密钥后可维护目录、标题、摘要和分块。';
    }
    if (api || access.tools.has('delete_document')) state.actions.push('delete');
    return { state, submit: async input => {
      const args = { knowledge_id: id };
      if (input.action === 'delete' && access.tools.has('delete_document')) {
        const result = await this.call(source, 'delete_document', args);
        checkReceipt(result.knowledge_id === id && result.deleted === true);
        return { status: 'completed' };
      }
      if ((input.action === 'edit' || input.action === 'replace') && access.tools.has('update_document')) {
        const result = await this.call(source, 'update_document', { ...args, content: input.content, publish: !draft });
        const updated = row(result.document);
        checkReceipt(updated.id === id);
        if (updated.parse_status === 'failed') throw new Error('indexingFailed');
        return { status: draft || updated.parse_status === 'completed' ? 'completed' : 'processing' };
      }
      if (!api) throw new Error('writeDenied');
      if (input.action === 'move') {
        const target = bases.find(base => key(base.wiki ? 'knowledge+wiki' : 'knowledge', base.id) === input.targetId);
        if (!target) throw new Error('writeDenied');
        return api.move(id, kb, target.id);
      }
      return api.changeDocument(id, kb, draft, title, input);
    } };
  }

  private read(source: KnowledgeSource, docId: string, offset = 0) {
    const id = docId + ':' + offset;
    const cached = this.pages.get(id);
    if (cached) return cached;
    const [kind, value, slug, extra] = decode(docId);
    if (extra || !value || !Number.isSafeInteger(offset) || offset < 0) throw new Error('invalidRequest');
    let page: Promise<Row>;
    if (kind === 'doc' && !slug) {
      page = this.call(source, 'read_document', { knowledge_id: value, offset, limit: 20 });
    } else if (kind === 'page' && slug && !offset) {
      page = this.call(source, 'wiki_read_page', { knowledge_base_id: value, slug }).then(data => {
        const body = required(data.content);
        const link = wikiLink(body);
        if (link?.slug !== slug || link.kb !== value || !body.includes('<wiki_page>')) throw new Error('missingPage');
        const markdown = body.match(/<content>\s*([\s\S]*)<\/content>\s*<\/wiki_page>/u)?.[1];
        const sources = text(body.match(/<sources>([\s\S]*?)<\/sources>/u)?.[1]);
        const truncated = Array.isArray(data.truncated_slugs) && data.truncated_slugs.includes(slug);
        return {
          document: { title: link.title }, wiki: true, truncated, slug,
          content: required(markdown) + (sources ? '\n\n参考来源\n' + sources : '') +
            (truncated ? '\n\n（WeKnora 返回了节选，请在原页面查看全文。）' : ''),
        };
      });
    } else throw new Error('invalidRequest');
    this.pages.set(id, page);
    return page;
  }

  async getDocDetail(source: KnowledgeSource, id: string): Promise<KnowledgeDocDetail> {
    const data = await this.read(source, id);
    const doc = row(data.document);
    const title = text(doc.title) || text(doc.file_name) || '未命名文档';
    const status = new Map([
      ['completed', 'parsed'], ['success', 'parsed'], ['pending', 'parsing'], ['processing', 'parsing'], ['failed', 'failed'],
    ]).get(text(doc.parse_status));
    return {
      id, sourceId: source.id, title, status, path: text(data.slug) || undefined, tags: [], updatedAt: text(doc.updated_at) || undefined,
      attrs: [{ key: 'kind', label: '类型', value: data.wiki ? '维基页面' : '文档' },
        ...(text(doc.description) ? [{ key: 'summary', label: '摘要', value: text(doc.description) }] : [])],
    };
  }

  async listChunks(source: KnowledgeSource, docId: string, cursor?: string): Promise<KnowledgeChunkPage> {
    const offset = Number(cursor ?? 0);
    const data = await this.read(source, docId, offset);
    if (data.wiki) return singleChunk(docId, required(data.content));
    const items = rows(data.chunks).map((part, i) => ({
      id: required(part.chunk_id), docId, index: Number(part.chunk_index ?? offset + i), text: text(part.content),
      excerpt: !source.uploadKey,
    }));
    const next = Number(data.next_offset);
    return { items, nextCursor: Number.isSafeInteger(next) && next > offset ? String(next) : undefined };
  }

  private async wikiSearch(source: KnowledgeSource, query: string, limit: number, keys: string[]) {
    const data = await this.call(source, 'wiki_search', { query, regex: false, knowledge_base_ids: keys, limit: Math.min(limit, 50) });
    const hits: KnowledgeSearchResult[] = [];
    // found_kbs 还包含邻居页面，只有 <page> 才是检索命中。
    for (const part of text(data.content).matchAll(/<page>([\s\S]*?)<\/page>/gu)) {
      const page = wikiLink(part[1]);
      if (!page || !keys.includes(page.kb)) continue;
      const summary = text(part[1].match(/<summary>([\s\S]*?)<\/summary>/u)?.[1]);
      hits.push(hit(source, key('page', page.kb, page.slug), page.title, summary));
    }
    return hits;
  }

  private async documentSearch(source: KnowledgeSource, query: string, limit: number) {
    const data = await this.call(source, 'search_knowledge', { query, mode: 'hybrid', limit: Math.min(limit, 30) });
    const results = new Map<string, KnowledgeSearchResult>();
    for (const doc of rows(data.results)) {
      if (!text(doc.knowledge_id)) continue;
      const id = key('doc', required(doc.knowledge_id));
      const title = text(doc.knowledge_title) || text(doc.knowledge_filename) || '未命名文档';
      if (!results.has(id)) results.set(id, hit(source, id, title, text(doc.match_snippet) || text(doc.content)));
    }
    return Array.from(results.values());
  }

  async search(source: KnowledgeSource, query: string, limit = 20) {
    const access = await this.capabilities(source);
    const bases = await this.bases(source, access);
    const wikiKBs = bases.filter(kb => kb.wiki).map(kb => kb.id);
    const docs = access.docs && access.tools.has('search_knowledge') && bases.some(kb => kb.retrievable);
    const wiki = wikiKBs.length && access.tools.has('wiki_search');
    const [docResult, wikiResult] = await Promise.allSettled([
      docs ? this.documentSearch(source, query, limit) : [],
      wiki ? this.wikiSearch(source, query, limit, wikiKBs) : [],
    ]);
    const documents = docResult.status === 'fulfilled' ? docResult.value : [];
    const pages = wikiResult.status === 'fulfilled' ? wikiResult.value : [];
    if (!documents.length && !pages.length && (docResult.status === 'rejected' || wikiResult.status === 'rejected')) {
      throw new Error('toolFailed');
    }
    // 保证分块命中很多时仍能展示维基命中。
    const splitAt = Math.max(1, limit - Math.min(pages.length, Math.floor(limit / 2)));
    documents.splice(splitAt, 0, ...pages);
    return documents.slice(0, limit);
  }
}

// 上游 wiki_tools.go 的 Markdown 允许未转义的 XML 字符，只取固定外层标签。
function wikiLink(raw: string) {
  const match = raw.match(/<knowledge_base_id>([^<]+)<\/knowledge_base_id>\s*<link>\[\[([^|\n]+)\|([^\n]*)\]\]<\/link>/u);
  if (match) return { kb: match[1], slug: match[2], title: match[3] || match[2] };
}

const mediaExtensions: Record<number, string> = {
  1: 'pdf', 3: 'docx', 4: 'pptx', 5: 'xlsx', 7: 'md', 13: 'txt', 20: 'html',
};

function imaCursor(data: Row, current?: string) {
  if (data.is_end === true || (data.is_end !== false && !data.next_cursor)) return undefined;
  const next = required(data.next_cursor);
  if (next === current) throw new Error('invalidCursor');
  return next;
}

function imaFolder(doc: Row) {
  // 腾讯 WeKnora #3216。目录递归必须保留完整 media_id，文件所属目录不能当成文件本身。
  if (Number(doc.media_type) === 99 || doc.is_folder === true) return required(doc.media_id);
  return text(doc.media_id) ? undefined : text(doc.folder_id);
}

function mediaKey(kb: string, doc: Row, folder?: string) {
  return key('media', kb, required(doc.media_id), text(doc.parent_folder_id) || folder || kb);
}

// 仅使用 ima 返回的 HTTPS 文件地址。跨域下载单独固定 DNS，禁止透传账号凭据或自定义请求头。
async function imaDownload(data: Row, title: string, fetch: typeof globalThis.fetch) {
  const extension = mediaExtensions[Number(data.media_type)];
  const info = row(data.url_info);
  const url = new URL(required(info.url));
  const cos = imaCosHostname.test(url.hostname);
  if (!extension || url.protocol !== 'https:' || url.username || url.password || url.port || url.hash ||
      (url.origin !== IMA_ORIGIN && !cos) || Object.keys(row(info.headers ?? {})).length) throw new Error('imaOriginalUnavailable');
  const download = cos ? providerFetch(url.origin, { readAttachment: true }) : fetch;
  const response = await download(url, { method: 'GET', redirect: 'error' });
  if (!response.ok || (response.headers.get('content-type')?.includes('text/html') && extension !== 'html')) {
    throw new Error('imaOriginalUnavailable');
  }
  const filename = /\.(?:doc|docx|pptx|xlsx|pdf|csv|txt|md|html)$/iu.test(title) ? title : 'ima.' + extension;
  return extractDocumentText(filename, Buffer.from(await response.arrayBuffer()));
}

class Ima extends TencentSource {
  private readonly documents = new Map<string, Promise<KnowledgeNode>>();

  constructor(
    private fetch: typeof globalThis.fetch, private token: string, private clientId?: string,
    private fetchForOrigin = providerFetch,
  ) { super(); }

  private async request(source: KnowledgeSource, path: string, body: Row) {
    if (source.baseUrl !== IMA_ORIGIN || !this.clientId || !this.token) throw new Error('invalidConnection');
    const response = await this.fetch(IMA_ORIGIN + '/openapi/' + path, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json', 'ima-openapi-clientid': this.clientId, 'ima-openapi-apikey': this.token },
      body: JSON.stringify(body),
    });
    if (response.status === 401 || response.status === 403) throw new Error('writeDenied');
    if (!response.ok) throw new Error('requestFailed');
    const result = row(await response.json());
    const status = result.code ?? result.retcode;
    for (const code of [result.code, result.retcode]) {
      if (code === 110030 || code === 210005 || code === 210011 || code === 210034) throw new Error('writeDenied');
      if (code === 210006 || code === 210008 || code === 210035) throw new Error('documentChanged');
      if (code === 210009) throw new Error('uploadTooLarge');
    }
    if (status !== 0 || (result.retcode ?? 0) !== 0) throw new Error('requestFailed');
    return row(result.data);
  }

  private async noteOptions(source: KnowledgeSource, action?: string) {
    if (action !== 'noteJson' && action !== 'noteAppend') return [];
    const items = await this.listChildren(source, key('all-notes'));
    return items.map(note => {
      const id = decode(note.id)[1];
      return { id, title: note.title + ' · ' + id, updatedAt: note.updatedAt };
    });
  }

  async libraryActions(source: KnowledgeSource, baseId?: string, selection?: LibraryInput) {
    if (!baseId || baseId === key('notes')) return { title: '我的笔记',
      actions: noteActions(await this.noteOptions(source, selection?.action)) };
    const current = (await this.listBases(source)).find(base => base.id === baseId);
    if (!current) throw new Error('writeDenied');
    let writable = false;
    try { writable = (await this.libraries(source)).some(base => base.id === baseId); }
    catch (error) {
      if (!(error instanceof Error) || error.message !== 'writeDenied') throw error;
    }
    const notes = writable && selection?.action === 'addNotes' ? await this.listChildren(source, key('all-notes')) : [];
    return imaActions(current.title, writable, notes.map(({ id, title }) => ({ id, title })));
  }

  private async addNote(source: KnowledgeSource, noteId: string, title: string, kb: string, folder?: string) {
    const result = await this.request(source, 'wiki/v1/add_knowledge', {
      media_type: 11, note_info: { content_id: noteId }, title, knowledge_base_id: kb, folder_id: folder,
    });
    checkReceipt(text(result.media_id));
    return key('media', kb, required(result.media_id), folder ?? kb);
  }

  async planLibrary(source: KnowledgeSource, input: LibraryInput): Promise<LibraryPlan> {
    if (!input.baseId || input.baseId === key('notes')) {
      return notePlan(input, (path, data) => this.request(source, path, data),
        await this.noteOptions(source, input.action), this.fetchForOrigin);
    }
    const [kind, kb, extra] = decode(input.baseId);
    if (kind !== 'library' || !kb || extra) throw new Error('invalidRequest');
    const visible = input.action === 'baseInfo' ? await this.listBases(source) : await this.libraries(source);
    if (!visible.some(base => base.id === input.baseId)) throw new Error('writeDenied');
    let parent = input.baseId;
    let folder: string | undefined;
    const path = inputText(input, 'folder', true);
    if (path) for (const part of segments(path)) {
      const matches = (await this.listChildren(source, parent)).filter(child => child.kind === 'folder' && child.title === part);
      if (matches.length !== 1) throw new Error('documentChanged');
      parent = matches[0].id;
      folder = decode(parent)[2];
    }
    if (input.action === 'addNotes') {
      const options = await this.listChildren(source, key('all-notes'));
      const notes: { noteId: string; title: string; version: string; updatedAt?: string }[] = [];
      for (const id of inputList(input, 'notes')) {
        const { title, updatedAt } = selected(options, id);
        const noteId = decode(id)[1];
        const version = versionOf(await this.noteContent(source, noteId));
        notes.push({ noteId, title, version, updatedAt });
      }
      return plan(input, [kb, folder, notes], '向「' + (path || '根目录') + '」添加 ' + notes.length + ' 篇个人笔记',
        notes.map(note => note.title + ' · ' + note.noteId), () => batches(notes, 1, async ([note]) => {
          if (versionOf(await this.noteContent(source, note.noteId)) !== note.version) throw new Error('documentChanged');
          await this.addNote(source, note.noteId, note.title, kb, folder);
          return { status: 'processing', message: '已提交「' + note.title + '」' };
        }), notes.length);
    }
    return imaPlan(input, kb, folder, (path, data) => this.request(source, path, data), file => this.upload(source, kb, folder, file));
  }

  // 复用 ima-skills/notes 与 OpenConnector 的 list_notebook、list_note 分页约定。
  private async notebooks(source: KnowledgeSource, cursor = '0'): Promise<KnowledgeTreePage> {
    const data = await this.request(source, 'note/v1/list_notebook', { cursor: cursor || '0', limit: 20 });
    const items: KnowledgeNode[] = [];
    const parent = key('notes');
    if (!cursor || cursor === '0') items.push(item(source, key('all-notes'), 'folder', '全部笔记', parent));
    for (const book of rows(data.note_folder_infos ?? [])) {
      if (Number(book.folder_type) === 1) continue;
      const id = required(book.folder_id);
      const name = text(book.name) || (Number(book.folder_type) === 2 ? '未分类' : '未命名笔记本');
      items.push(item(source, key('notebook', id), 'folder', name, parent));
    }
    return { items, nextCursor: imaCursor(data, cursor || '0') };
  }

  private async notes(source: KnowledgeSource, parentId: string, folder?: string, cursor = '') {
    const data = await this.request(source, 'note/v1/list_note', { folder_id: folder, sort_type: 0, cursor, limit: 20 });
    const items = rows(data.note_book_list ?? []).map(note => {
      const id = key('note', required(note.note_id), ...(folder ? [folder] : []));
      return { ...item(source, id, 'doc', text(note.title) || '未命名笔记', parentId), updatedAt: String(note.modify_time ?? '') };
    });
    return { items, nextCursor: imaCursor(data, cursor) };
  }

  private async noteContent(source: KnowledgeSource, noteId: string) {
    const note = await this.request(source, 'note/v1/get_doc_content', { note_id: noteId, target_content_format: 0 });
    if (typeof note.content !== 'string') throw new Error('invalidResponse');
    return note.content;
  }

  private async noteTargets(source: KnowledgeSource) {
    const books = await collectPages(cursor => this.notebooks(source, cursor));
    return books.map(book => {
      const all = book.id === key('all-notes');
      const target = item(source, all ? key('notes') : book.id, 'base', all ? '我的笔记' : '我的笔记 / ' + book.title);
      return { ...target, noteTarget: true };
    });
  }

  private async createNote(source: KnowledgeSource, input: KnowledgeDocumentWriteInput, folder?: string) {
    if (input.url) throw new Error('formatUnsupported');
    const targets = await this.noteTargets(source);
    if (!targets.some(book => book.id === input.targetId)) throw new Error('writeDenied');
    const body = await documentText(input);
    const heading = '# ' + input.title;
    const content = body.split(/\r?\n/u, 1)[0] === heading ? body : heading + '\n\n' + body;
    const note = await this.request(source, 'note/v1/import_doc', { content_format: 1, content, folder_id: folder });
    checkReceipt(text(note.note_id));
    return key('note', required(note.note_id), ...(folder ? [folder] : []));
  }

  protected async resolve(source: KnowledgeSource, id: string, chunkId?: string): Promise<TencentDocument> {
    if (chunkId) throw new Error('unsupportedAction');
    const [kind, ref, media] = decode(id);
    const { title, updatedAt } = await this.lookup(source, id);
    const reason = '腾讯 ima 公开接口未提供覆盖、改名、移动或删除，请在 ima 客户端处理。';
    let noteId = ref;
    if (kind === 'media') {
      const info = await this.request(source, 'wiki/v1/get_media_info', { media_id: media });
      if (Number(info.media_type) !== 11) return readOnly(title, versionOf(id, title), reason);
      noteId = required(row(info.notebook_ext_info).notebook_id);
    }
    let content: string;
    try {
      content = await this.noteContent(source, noteId);
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'writeDenied') throw error;
      return readOnly(title, versionOf(id, title), '仅笔记作者可以追加内容。' + reason);
    }
    const state: DocumentState = {
      title, version: versionOf(id, noteId, title, updatedAt, content), actions: ['append', 'addToLibrary'], reason,
    };
    return { state, submit: async input => {
      if (input.action === 'addToLibrary') {
        const target = (await this.libraries(source)).find(base => base.id === input.targetId);
        if (!target) throw new Error('writeDenied');
        const kb = decode(target.id)[1];
        return { status: 'processing', documentId: await this.addNote(source, noteId, title, kb) };
      }
      const result = await this.request(source, 'note/v1/append_doc', {
        note_id: noteId, content_format: 1, content: input.content,
      });
      checkReceipt(result.note_id === noteId);
      return { status: 'completed', documentId: id };
    } };
  }

  async listTreePage(source: KnowledgeSource, parentId?: string, cursor = ''): Promise<KnowledgeTreePage> {
    if (!parentId) {
      // 优先查询所有可见库，含只读订阅。部分账号空查询不返回自有库，沿用腾讯连接器的第二个枚举入口。
      const alternate = cursor.startsWith('a:');
      const current = alternate || cursor.startsWith('s:') ? cursor.slice(2) : cursor;
      const list = async (addable: boolean) => {
        const data = addable
          ? await this.request(source, 'wiki/v1/get_addable_knowledge_base_list', { cursor: current, limit: 50 })
          : await this.request(source, 'wiki/v1/search_knowledge_base', { query: '', cursor: current, limit: 20 });
        const values = addable ? data.addable_knowledge_base_list : data.info_list;
        const items = rows(values ?? []).map(kb => item(source, key('library', required(kb.id)), 'base', required(kb.name)));
        const next = imaCursor(data, current);
        return { items, nextCursor: next && (addable ? 'a:' : 's:') + next };
      };
      let result = await list(alternate);
      if (!cursor && !result.items.length && !result.nextCursor) result = await list(true);
      // 笔记本按需展开，笔记权限不影响知识库正常列举。
      if (!cursor) result.items.push(item(source, key('notes'), 'base', '我的笔记'));
      return result;
    }
    const [kind, kb, folder, extra] = decode(parentId);
    if (kind === 'notes' && !kb) return this.notebooks(source, cursor);
    if ((kind === 'all-notes' && !kb) || (kind === 'notebook' && kb && !folder)) {
      return this.notes(source, parentId, kb, cursor);
    }
    if (extra || !kb || kind !== (folder ? 'folder' : 'library')) throw new Error('invalidRequest');
    const data = await this.request(source, 'wiki/v1/get_knowledge_list', {
      knowledge_base_id: kb, folder_id: folder, cursor, limit: 50,
    });
    const items = rows(data.knowledge_list ?? []).map(doc => {
      const sub = imaFolder(doc);
      return sub
        ? item(source, key('folder', kb, sub), 'folder', text(doc.name) || text(doc.title) || '未命名文件夹', parentId)
        : item(source, mediaKey(kb, doc, folder), 'doc', text(doc.title) || '未命名文档', parentId);
    });
    return { items, nextCursor: imaCursor(data, cursor) };
  }

  // 可添加列表和搜索列表范围不同。始终使用腾讯提供的可添加列表，含多页结果。
  async listWriteTargets(source: KnowledgeSource) {
    const [bases, books] = await Promise.allSettled([this.libraries(source), this.noteTargets(source)]);
    if (bases.status === 'rejected' && books.status === 'rejected') throw bases.reason;
    return [...(bases.status === 'fulfilled' ? bases.value : []), ...(books.status === 'fulfilled' ? books.value : [])];
  }

  private libraries(source: KnowledgeSource) {
    return collectPages(cursor => this.listTreePage(source, undefined, cursor ?? 'a:'));
  }

  private async upload(source: KnowledgeSource, kb: string, folder: string | undefined, input: KnowledgeDocumentWriteInput) {
    const { filename, bytes } = input;
    const { fileExt, contentType, mediaType } = imaFileType(filename, bytes);
    const target = { knowledge_base_id: kb, folder_id: folder };
    const checks = await this.request(source, 'wiki/v1/check_repeated_names', {
      ...target, params: [{ name: filename, media_type: mediaType }],
    });
    const [check] = rows(checks.results);
    if (check?.name !== filename) throw new Error('invalidResponse');
    if (check.is_repeated === true) throw new Error('documentExists');
    if (check.is_repeated !== false) throw new Error('invalidResponse');

    const file = { file_name: filename, file_size: bytes.byteLength };
    const media = await this.request(source, 'wiki/v1/create_media', {
      ...file, knowledge_base_id: kb, file_ext: fileExt, content_type: contentType,
    });
    const mediaId = required(media.media_id);
    const cosKey = await uploadImaFileToCos(bytes, contentType, row(media.cos_credential), this.fetchForOrigin);
    const result = await this.request(source, 'wiki/v1/add_knowledge', {
      ...target, title: filename, media_type: mediaType, media_id: mediaId, file_info: { ...file, cos_key: cosKey },
    });
    return required(result.media_id);
  }

  private async importUrl(source: KnowledgeSource, kb: string, folder: string | undefined, url: string) {
    const data = await this.request(source, 'wiki/v1/import_urls', {
      knowledge_base_id: kb, folder_id: folder ?? kb, urls: [url],
    });
    const result = row(row(data.results)[url]);
    if (result.ret_code === 110030) throw new Error('writeDenied');
    if (result.ret_code !== 0) throw new Error('writeUncertain');
    return required(result.media_id);
  }

  async createDocument(source: KnowledgeSource, input: KnowledgeDocumentWriteInput): Promise<KnowledgeDocumentCreateResult> {
    const [kind, kb, folder, extra] = decode(input.targetId);
    if ((kind === 'notes' && !kb) || (kind === 'notebook' && kb && !folder)) {
      const documentId = await this.createNote(source, input, kb);
      return { sourceId: source.id, targetId: input.targetId, title: input.title, documentId, status: 'completed' };
    }
    if (extra || !kb || kind !== (folder ? 'folder' : 'library')) throw new Error('invalidRequest');
    const bases = await this.libraries(source);
    const baseId = key('library', kb);
    if (!bases.some(base => base.id === baseId)) throw new Error('writeDenied');
    const media = input.url
      ? await this.importUrl(source, kb, folder, input.url)
      : await this.upload(source, kb, folder, input);
    return {
      sourceId: source.id, targetId: input.targetId, title: input.url ? input.title : input.filename,
      documentId: key('media', kb, media, folder ?? kb), status: 'processing',
    };
  }

  // get_media_info 不提供文档标题。按原目录核对引用，禁止用手工拼装的 ID 跳过知识库范围。
  private async lookup(source: KnowledgeSource, id: string) {
    const [kind, kb, media, folder, extra] = decode(id);
    let parentId: string;
    if (kind === 'note' && kb && !folder) parentId = media ? key('notebook', media) : key('all-notes');
    else if (kind === 'media' && kb && media && folder && !extra) {
      parentId = folder === kb ? key('library', kb) : key('folder', kb, folder);
    } else throw new Error('invalidRequest');
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await this.listTreePage(source, parentId, cursor);
      const doc = page.items.find(node => node.id === id);
      if (doc) return doc;
      cursor = page.nextCursor;
      if (cursor && seen.has(cursor)) throw new Error('invalidCursor');
      if (cursor) seen.add(cursor);
    } while (cursor);
    throw new Error('imaOriginalUnavailable');
  }

  async getDocDetail(source: KnowledgeSource, id: string): Promise<KnowledgeDocDetail> {
    const document = this.documents.get(id) ?? this.lookup(source, id);
    this.documents.set(id, document);
    const { title } = await document;
    return { id, sourceId: source.id, title, attrs: [], tags: [] };
  }

  async listChunks(source: KnowledgeSource, id: string, cursor?: string) {
    if (cursor) throw new Error('invalidCursor');
    const { title } = await this.getDocDetail(source, id);
    try {
      const [kind, ref, media] = decode(id);
      if (kind === 'note') return singleChunk(id, await this.noteContent(source, ref));
      const data = await this.request(source, 'wiki/v1/get_media_info', { media_id: media });
      if (Number(data.media_type) === 11) {
        return singleChunk(id, await this.noteContent(source, required(row(data.notebook_ext_info).notebook_id)));
      }
      return singleChunk(id, await imaDownload(data, title, this.fetch));
    } catch {
      // 无原文权限时，仍保留目录、搜索摘要和属性，不能把提示语充当正文引用。
      throw new Error('imaOriginalUnavailable');
    }
  }

  private async searchBase(source: KnowledgeSource, base: KnowledgeNode, query: string, limit: number) {
    const hits = new Map<string, KnowledgeSearchResult>();
    if (base.id === key('notes')) {
      const notes = await searchNotes((path, data) => this.request(source, path, data), query, 'content', '0', limit);
      return notes.map(note => {
        const id = key('note', required(note.note_id));
        return { ...hit(source, id, text(note.title) || '未命名笔记', text(note.summary)), path: base.title };
      });
    }
    const kb = decode(base.id)[1];
    const seen = new Set<string>();
    let cursor = '';
    do {
      if (seen.has(cursor)) throw new Error('invalidCursor');
      seen.add(cursor);
      const data = await this.request(source, 'wiki/v1/search_knowledge', { query, knowledge_base_id: kb, cursor });
      for (const doc of rows(data.info_list ?? [])) {
        if (imaFolder(doc)) continue;
        const id = mediaKey(kb, doc);
        const result = hit(source, id, text(doc.title) || '未命名文档', text(doc.highlight_content));
        hits.set(id, { ...result, path: base.title });
        if (hits.size >= limit) return Array.from(hits.values());
      }
      cursor = imaCursor(data, cursor) ?? '';
    } while (cursor);
    return Array.from(hits.values());
  }

  async search(source: KnowledgeSource, query: string, limit = 20) {
    const bases = await this.listBases(source);
    const hits: KnowledgeSearchResult[] = [];
    let failed = false;
    // 与工作台跨源搜索保持相同的并发度。单个订阅库临时不可读时保留其他库的命中。
    for (let i = 0; i < bases.length && hits.length < limit; i += 3) {
      const group = await Promise.allSettled(bases.slice(i, i + 3).map(base => this.searchBase(source, base, query, limit)));
      for (const result of group) {
        if (result.status === 'fulfilled') hits.push(...result.value);
        else failed = true;
      }
    }
    if (!hits.length && failed) throw new Error('requestFailed');
    return hits.slice(0, limit);
  }
}

export function createTencentAdapter(
  kind: 'weknora' | 'ima', fetch: typeof globalThis.fetch, token: string, username?: string,
  fetchForOrigin = providerFetch,
): TencentSource {
  return kind === 'weknora' ? new WeKnora(fetch, token) : new Ima(fetch, token, username, fetchForOrigin);
}
