import { randomUUID } from 'node:crypto';
import { documentActions, isDocumentAction } from '../document-actions.js';
import type { DocumentMutation, DocumentState, KnowledgeNode, KnowledgeSource, MutationResult } from './types.js';
import { readDocumentCursor, documentPage } from './document-page.js';

export interface DocumentManager {
  listWriteTargets?(source: KnowledgeSource): Promise<KnowledgeNode[]>;
  inspectDocument(source: KnowledgeSource, id: string, chunkId?: string): Promise<DocumentState>;
  mutateDocument(source: KnowledgeSource, input: DocumentMutation): Promise<MutationResult>;
}

type Fields = Record<string, unknown>;
const invalidChars = /[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u;
function field(value: unknown, max: number, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || invalidChars.test(value)) {
    throw new Error('invalidRequest');
  }
  return value;
}

function identity(params: Fields) {
  return { nodeId: field(params.nodeId, 512), chunkId: params.chunkId === undefined ? undefined : field(params.chunkId, 512) };
}

// 编辑必须取完整原文。跨帧传输期间上游发生变化时不可拼出混合版本。
export async function inspectDocument(adapter: DocumentManager, source: KnowledgeSource, params: Fields) {
  const { nodeId, chunkId } = identity(params);
  const cursor = readDocumentCursor(params.cursor);
  if (!cursor || cursor.upstream) throw new Error('invalidRequest');
  const state = await adapter.inspectDocument(source, nodeId, chunkId);
  if (params.cursor !== undefined && params.expectedVersion !== state.version) throw new Error('documentChanged');
  const { content, ...details } = state;
  if (content === undefined) return details;
  const page = documentPage({ items: [{ id: chunkId ?? nodeId, docId: nodeId, text: content, index: 0 }] }, cursor, 128 * 1024);
  if (!page) throw new Error('invalidRequest');
  return { ...details, ...page };
}

export function requestedChange(params: Fields): DocumentMutation {
  const { action } = params;
  if (!isDocumentAction(action)) throw new Error('invalidRequest');
  const input: DocumentMutation = { ...identity(params), action, expectedVersion: field(params.expectedVersion, 1024) };
  const part = action === 'editChunk' || action === 'deleteChunk';
  if (!['enable', 'disable', 'append', 'restore'].includes(action) && part !== Boolean(input.chunkId)) throw new Error('invalidRequest');
  if (action === 'rename' || action === 'move' && params.title) input.title = field(params.title, 500).trim();
  if (documentActions[action].input === 'destination') input.targetId = field(params.targetId, 1024, action === 'moveFolder');
  if (action === 'replace') {
    input.filename = field(params.filename, 255);
    if (/[\\/]/u.test(input.filename)) throw new Error('invalidRequest');
  }
  return input;
}

function label(value: string, limit: number) {
  const clean = value.replace(/[\u0000-\u001f\u007f\u2028-\u202e\u2066-\u2069]/gu, ' ').trim();
  if (clean.length <= limit) return clean;
  const side = Math.floor((limit - 1) / 2);
  return clean.slice(0, side) + '…' + clean.slice(-side);
}

export async function reviewChange(adapter: DocumentManager, source: KnowledgeSource, input: DocumentMutation,
    bytes: Buffer<ArrayBuffer>) {
  const { nodeId, action, chunkId } = input;
  const state = await adapter.inspectDocument(source, nodeId, chunkId);
  if (state.version !== input.expectedVersion) throw new Error('documentChanged');
  if (!state.actions.includes(action)) throw new Error('writeDenied');
  const spec = documentActions[action];
  if (spec.input === 'text' || spec.input === 'metadata') {
    const raw = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    if (!raw.trim()) throw new Error('invalidRequest');
    if (spec.input === 'text') input.content = raw;
    else {
      const data: Fields = JSON.parse(raw);
      for (const key of ['pageType', 'category', 'summary', 'metaFields', 'parser'] as const) {
        if (data[key] !== undefined) input[key] = field(data[key], raw.length, true);
      }
      for (const key of ['tags', 'sources'] as const) {
        const value = data[key];
        if (Array.isArray(value)) input[key] = value.map(item => field(item, raw.length));
      }
    }
  } else if (spec.input === 'file') input.bytes = bytes;
  else if (bytes.length) throw new Error('invalidRequest');

  const subject = label(state.title, 58);
  const lines = [spec.label + ' · ' + label(source.name, 32), '「' + subject + '」'];
  if (chunkId) lines.push('分块 ' + label(chunkId, 24) + '  ' + label(state.content ?? '', 32));
  else lines.push(label(state.path || nodeId, 45));
  if (input.filename) lines.push('替换为 ' + label(input.filename, 56));
  if (input.title) lines.push('新名称 ' + label(input.title, 46));
  if (input.targetId !== undefined) {
    let destination = input.targetId;
    if (action === 'restore') {
      const version = state.versions?.find(item => item.id === destination);
      if (!version) throw new Error('documentChanged');
      destination = version.title;
    } else if (action === 'addToLibrary' || action === 'move' && source.type === 'weknora') {
      const targets = await adapter.listWriteTargets?.(source);
      const target = targets?.find(item => item.id === destination && !item.noteTarget && !item.wikiTarget);
      if (!target) throw new Error('writeDenied');
      destination = label(target.title, 32) + ' · ' + label(target.id, 12);
    } else if (action === 'move' && source.type === 'llmwiki') {
      destination = destination === 'wiki' ? '根目录' : destination.replace(/^dir:/u, '');
    }
    lines.push('目标 ' + label(destination || '根目录', 48));
  }
  lines.push(spec.effect);
  if (state.warning) lines.push(label(state.warning, 56));
  // 宿主确认正文最多 300 字，保留动作、文档标识和后果。
  if (lines.join('\n').length > 300 && state.warning) lines.pop();
  return { challenge: randomUUID(), body: lines.join('\n'), confirmText: spec.label };
}
