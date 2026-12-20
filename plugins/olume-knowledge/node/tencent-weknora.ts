// Tencent/WeKnora v0.9.1，见 internal/router/routes_knowledge.go 及 handler/{knowledge,chunk,wiki_page}.go。
// 使用官方同源 API，不复用 MCP 的 Bearer 身份，也不在提交失败后改走其它写入通道。
import { createHash } from 'node:crypto';
import { row, rows, type Row } from './provider-read.js';
import type { DocumentMutation, DocumentState, KnowledgeSource, MutationResult } from './types.js';

export function versionOf(...parts: unknown[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

export function checkReceipt(valid: unknown): asserts valid {
  if (!valid) throw new Error('writeUncertain');
}

export function validId(value: string) {
  if (!/^[a-zA-Z0-9_-]+$/u.test(value)) throw new Error('invalidRequest');
  return value;
}

export function segments(path: string) {
  const parts = path.split('/');
  if (parts.some(s => !s.trim() || s === '.' || s === '..' || /[\\\u0000-\u001f\u007f]/u.test(s))) {
    throw new Error('invalidRequest');
  }
  return parts;
}

function addRevisions(state: DocumentState, values: Row[], field: 'revision' | 'version', current: number) {
  const versions: NonNullable<DocumentState['versions']> = [];
  for (const value of values) {
    const n = value[field];
    if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < (field === 'revision' ? 0 : 1) || n >= current) continue;
    const label = String(value.title || value.edited_at || value.created_at || '').slice(0, 72);
    versions.push({ id: String(n), title: '版本 ' + n + (label ? ' · ' + label : '') });
  }
  if (!versions.length) return;
  state.actions.push('restore');
  state.versions = versions;
  state.version = versionOf(state.version, values.map(r => [r.id, r[field], r.edited_at]));
}

function targetRevision(state: DocumentState, input: DocumentMutation) {
  if (!state.versions?.some(version => version.id === input.targetId)) throw new Error('documentChanged');
  return Number(input.targetId);
}

export interface TencentDocument {
  state: DocumentState;
  submit(input: DocumentMutation): Promise<MutationResult>;
}

export class WeKnoraApi {
  private readonly base: string;
  private readonly apiKey: string;

  constructor(source: KnowledgeSource, private fetch: typeof globalThis.fetch) {
    const prefix = source.baseUrl.replace(/\/mcp\/[^/]+$/u, '');
    if (prefix === source.baseUrl || !source.uploadKey) throw new Error('writeDenied');
    this.base = prefix + '/api/v1/';
    this.apiKey = source.uploadKey;
  }

  async response(path: string, method = 'GET', payload?: Row | FormData, missing = 'documentChanged') {
    const isWiki = path.startsWith('knowledgebase/');
    const creating = method === 'POST' && (path.startsWith('knowledge-bases/') || isWiki && path.endsWith('/pages'));
    const headers = new Headers({ 'X-API-Key': this.apiKey });
    const body = payload instanceof FormData ? payload : JSON.stringify(payload);
    if (typeof body === 'string') headers.set('content-type', 'application/json');
    const response = await this.fetch(this.base + path, { method, headers, body, redirect: 'error' });
    if (response.status === 401 || response.status === 403) throw new Error('writeDenied');
    if (response.status === 409) throw new Error(creating ? 'documentExists' : 'documentChanged');
    if (response.status === 404 && !creating) throw new Error(missing);
    if (response.status === 413) throw new Error('uploadTooLarge');
    if (!response.ok) throw new Error(method !== 'GET' && response.status >= 500 ? 'writeUncertain' : 'requestFailed');
    return response;
  }

  async request(path: string, method = 'GET', payload?: Row | FormData, missing = 'documentChanged'): Promise<Row> {
    const response = await this.response(path, method, payload, missing);
    const isWiki = path.startsWith('knowledgebase/');
    if (isWiki && method === 'DELETE' && response.status === 204) return {};
    const result = row(await response.json());
    if (isWiki) return result;
    if (result.success !== true) throw new Error(method === 'GET' ? 'invalidResponse' : 'writeUncertain');
    if (path.startsWith('chunks/') && method === 'DELETE') return {};
    if (path.startsWith('chunks/') && path.endsWith('/revisions')) return { revisions: result.data ?? [] };
    return row(result.data);
  }

  async chunk(id: string, chunkId: string, title: string, version: string): Promise<TencentDocument> {
    const part = await this.request('chunks/by-id/' + validId(chunkId));
    if (part.id !== chunkId || part.knowledge_id !== id) throw new Error('writeDenied');
    const revision = part.content_revision;
    if (typeof part.content !== 'string' || typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) {
      throw new Error('invalidResponse');
    }
    const state: DocumentState = {
      title, content: part.content, actions: ['editChunk', 'deleteChunk'],
      version: versionOf(version, chunkId, revision, part.is_enabled, part.content),
    };
    if (typeof part.is_enabled === 'boolean') state.actions.push(part.is_enabled ? 'disable' : 'enable');
    const path = 'chunks/' + validId(id) + '/' + chunkId;
    if (revision > 0) {
      const history = await this.request(path + '/revisions');
      const versions = rows(history.revisions).filter(r => r.chunk_id === chunkId && r.knowledge_id === id);
      addRevisions(state, versions, 'revision', revision);
    }
    return { state, submit: async input => {
      if (input.action === 'restore') {
        const selected = targetRevision(state, input);
        const updated = await this.request(path + '/revert', 'POST', { revision: selected, expected_revision: revision });
        checkReceipt(updated.id === chunkId && updated.knowledge_id === id);
      } else if (input.action === 'deleteChunk' || input.action === 'editChunk' ||
          input.action === 'enable' || input.action === 'disable') {
        await this.mutateChunk(id, chunkId, revision, input.action, input.content);
      } else throw new Error('unsupportedAction');
      return { status: 'completed' };
    } };
  }

  async mutateChunk(id: string, chunkId: string, revision: number,
      action: 'deleteChunk' | 'editChunk' | 'enable' | 'disable', content?: string) {
    const path = 'chunks/' + validId(id) + '/' + validId(chunkId);
    if (action === 'deleteChunk') {
      await this.request(path, 'DELETE');
      return;
    }
    const body = action === 'editChunk' ? { content } : { is_enabled: action === 'enable' };
    const updated = await this.request(path, 'PUT', { ...body, expected_revision: revision });
    checkReceipt(updated.id === chunkId && updated.knowledge_id === id);
  }

  async move(id: string, kb: string, target: string): Promise<MutationResult> {
    if (target === kb) throw new Error('invalidRequest');
    const task = await this.request('knowledge/move', 'POST', {
      knowledge_ids: [id], source_kb_id: kb, target_kb_id: target, mode: 'reparse',
    });
    checkReceipt(task.task_id && task.source_kb_id === kb && task.target_kb_id === target && task.knowledge_count === 1);
    return { status: 'processing' };
  }

  async changeDocument(id: string, kb: string, draft: boolean, title: string, input: DocumentMutation): Promise<MutationResult> {
    const path = 'knowledge/' + validId(id);
    let data: Row;
    switch (input.action) {
      case 'moveFolder': {
        const folder = input.targetId;
        if (folder === undefined) throw new Error('invalidRequest');
        if (folder) segments(folder);
        data = await this.request('knowledge/folder', 'POST', { kb_id: kb, knowledge_ids: [id], folder_path: folder });
        checkReceipt(data.moved_count === 1 && data.folder_path === folder);
        return { status: 'completed' };
      }
      case 'delete':
        data = await this.request(path, 'DELETE');
        checkReceipt(data.task_id);
        return { status: 'processing' };
      case 'edit':
      case 'replace':
        data = await this.request('knowledge/manual/' + id, 'PUT', {
          title, content: input.content, status: draft ? 'draft' : 'publish',
        });
        break;
      case 'metadata': {
        if (input.summary === undefined && input.metaFields === undefined) throw new Error('invalidRequest');
        let custom: Row | undefined;
        if (input.metaFields !== undefined) {
          try { custom = row(JSON.parse(input.metaFields || '{}')); }
          catch { throw new Error('invalidRequest'); }
        }
        data = await this.request(path, 'PUT', { description: input.summary, custom_metadata: custom });
        break;
      }
      case 'rename':
        data = await this.request(path, 'PUT', { title: input.title });
        break;
      case 'reparse':
      case 'stop':
        data = await this.request(path + (input.action === 'stop' ? '/cancel-parse' : '/reparse'), 'POST');
        break;
      default: throw new Error('unsupportedAction');
    }
    checkReceipt(data.id === id && data.knowledge_base_id === kb);
    if (input.action === 'reparse' || input.action === 'replace' || input.action === 'edit') {
      if (data.parse_status === 'failed') throw new Error('indexingFailed');
      if (!['draft', 'completed'].includes(String(data.parse_status))) return { status: 'processing' };
    }
    return { status: 'completed' };
  }

  // 原生维基移动参数为目录 ID。逐层精确匹配公开目录名，避免把页面移入同名的其他目录。
  async folderId(base: string, path: string) {
    let id = '';
    if (!path) return id;
    for (const name of segments(path)) {
      const data = await this.request(base + 'folders' + (id ? '?parent_id=' + encodeURIComponent(id) : ''));
      const matches = rows(data.folders).filter(folder => folder.name === name && (folder.parent_id ?? '') === id);
      if (matches.length !== 1 || typeof matches[0].id !== 'string' || !matches[0].id) throw new Error('writeDenied');
      id = matches[0].id;
    }
    return id;
  }

  async createWiki(kb: string, slug: string, title: string, content: string) {
    const path = 'knowledgebase/' + validId(kb) + '/wiki/pages';
    try {
      await this.request(path + '/' + segments(slug).map(encodeURIComponent).join('/'), 'GET', undefined, 'missingPage');
      throw new Error('documentExists');
    } catch (error) {
      // 仅当该路径的 GET 明确返回 404 时允许创建。
      if (!(error instanceof Error) || error.message !== 'missingPage') throw error;
    }
    const page = await this.request(path, 'POST', { slug, title, content, page_type: 'concept', status: 'published' });
    checkReceipt(page.id && page.knowledge_base_id === kb && page.slug === slug);
  }

  async wiki(kb: string, slug: string): Promise<TencentDocument> {
    const base = 'knowledgebase/' + validId(kb) + '/wiki/';
    const encoded = segments(slug).map(encodeURIComponent).join('/');
    const path = base + 'pages/' + encoded;
    const page = await this.request(path);
    if (page.knowledge_base_id !== kb || page.slug !== slug) throw new Error('writeDenied');
    if (typeof page.id !== 'string' || !page.id || typeof page.title !== 'string' || typeof page.content !== 'string' ||
        typeof page.version !== 'number' || !Number.isSafeInteger(page.version) || page.version < 1) throw new Error('invalidResponse');
    const state: DocumentState = {
      title: page.title, path: slug, content: page.content, summary: String(page.summary ?? ''),
      version: versionOf(kb, slug, page.id, page.version, page.status, page.title, page.content, page.summary, page.folder_id),
      actions: ['edit', 'replace', 'rename', 'metadata', 'moveFolder', 'delete'],
    };
    if (typeof page.page_type === 'string') state.pageType = page.page_type;
    if (page.status === 'published') state.actions.push('archive');
    if (page.status === 'archived') state.actions.push('unarchive');
    const revisions = base + 'revisions/' + encoded;
    const matches = (r: Row) => r.page_id === page.id && r.slug === slug && r.knowledge_base_id === kb;
    if (page.version > 1) {
      const records: Row[] = [];
      const seen = new Set<unknown>();
      for (;;) {
        const history = await this.request(revisions + '?limit=200' + (records.length ? '&offset=' + records.length : ''));
        if (history.current_version !== page.version) throw new Error('documentChanged');
        const batch = rows(history.revisions ?? []);
        for (const r of batch) {
          if (seen.has(r.version)) throw new Error('directoryChanged');
          seen.add(r.version);
          records.push(r);
        }
        if (typeof history.total === 'number' ? records.length >= history.total : batch.length < 200) break;
        if (!batch.length) throw new Error('directoryChanged');
      }
      addRevisions(state, records.filter(matches), 'version', page.version);
    }
    return { state, submit: async input => {
      if (input.action === 'delete') {
        await this.request(path, 'DELETE');
        return { status: 'completed' };
      }
      const body: Row = { version: page.version };
      let updated: Row;
      if (input.action === 'restore') {
        const version = targetRevision(state, input);
        const history = await this.request(revisions + '?content_version=' + version);
        const [selected] = rows(history.revisions ?? []);
        if (history.current_version !== page.version || !selected || !matches(selected) || selected.version !== version) {
          throw new Error('documentChanged');
        }
        updated = await this.request(base + 'revert', 'POST', { slug, version });
      } else if (input.action === 'moveFolder') {
        if (input.targetId === undefined) throw new Error('invalidRequest');
        const folder = await this.folderId(base, input.targetId);
        updated = await this.request(base + 'move-page', 'PUT', { slug, folder_id: folder });
        checkReceipt((updated.folder_id ?? '') === folder);
      } else {
        switch (input.action) {
          case 'rename': body.title = input.title; break;
          case 'metadata':
            if (input.summary === undefined && !input.pageType) throw new Error('invalidRequest');
            body.summary = input.summary;
            body.page_type = input.pageType;
            break;
          case 'archive': body.status = 'archived'; break;
          case 'unarchive': body.status = 'published'; break;
          case 'edit':
          case 'replace': body.content = input.content; break;
          default: throw new Error('unsupportedAction');
        }
        updated = await this.request(path, 'PUT', body);
      }
      checkReceipt(updated.id === page.id && updated.knowledge_base_id === kb && updated.slug === slug);
      return { status: 'completed' };
    } };
  }
}
