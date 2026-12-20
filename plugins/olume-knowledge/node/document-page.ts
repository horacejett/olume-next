import type { KnowledgeChunkPage } from './types.js';

const PREVIEW_CHARS = 16_000;
const upstreamCursorPattern = /^\d{1,20}$/u;
const continuationPattern = /^text:(\d{0,20}):([1-9]\d{0,8})$/u;

type DocumentCursor = { upstream?: string; offset: number };

export function readDocumentCursor(value: unknown): DocumentCursor | undefined {
  if (value === undefined) return { offset: 0 };
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (upstreamCursorPattern.test(text)) return { upstream: text, offset: 0 };
  const continuation = continuationPattern.exec(text);
  if (!continuation) return undefined;
  return { upstream: continuation[1] || undefined, offset: Number(continuation[2]) };
}

export function documentPage(page: KnowledgeChunkPage, cursor: DocumentCursor, pageSize = PREVIEW_CHARS) {
  const body = page.items.map(chunk => chunk.text).join('\n\n');
  if (cursor.offset > 0 && cursor.offset >= body.length) return undefined;
  let end = Math.min(cursor.offset + pageSize, body.length);
  // UTF-16 包长不能切断一个代理对，保证每次显示的文字都完整。
  if (end < body.length && body.charCodeAt(end - 1) >= 0xd800 && body.charCodeAt(end - 1) <= 0xdbff
      && body.charCodeAt(end) >= 0xdc00 && body.charCodeAt(end) <= 0xdfff) end--;
  return {
    content: body.slice(cursor.offset, end),
    nextCursor: end < body.length ? `text:${cursor.upstream ?? ''}:${end}` : page.nextCursor,
    ...(cursor.offset ? { continuesPage: true } : {}),
  };
}
