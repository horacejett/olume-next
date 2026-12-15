/** 来源：makecindy/cindy@21acff9a35e687a93d02b7a228807e8199fbf7a2（Apache-2.0）。
 * packages/maker-shared/src/botGroupMessageEdit.ts，仅保留正文重建及依赖，引用常量使用云端同名模块。
 */
import { BOT_GROUP_QUOTE_NAMESPACE, BOT_GROUP_QUOTE_SCHEMA_REVISION } from './botGroupQuote.ts';

export const BOT_GROUP_EDIT_TEXT_MAX_CHARS = 8_000;
export const BOT_GROUP_MESSAGE_CONTENT_MAX_BYTES = 64 * 1024;

export interface BotGroupRawContentBlock {
  type: string;
  text?: string;
  language?: string;
  mediaId?: string;
  caption?: string;
  namespace?: string;
  schemaRevision?: number;
  fallback?: string;
  data?: Record<string, unknown>;
}

export type BotGroupEditBuildResult =
  | { ok: true; content: BotGroupRawContentBlock[]; unchanged: boolean }
  | { ok: false; errorCode: 'MESSAGE_NOT_EDITABLE' | 'EMPTY_MESSAGE' | 'MESSAGE_TOO_LONG' };

function isQuoteCardBlock(block: BotGroupRawContentBlock): boolean {
  return block.type === 'card'
    && block.namespace === BOT_GROUP_QUOTE_NAMESPACE
    && block.schemaRevision === BOT_GROUP_QUOTE_SCHEMA_REVISION;
}

function isLocalHistoryMetadataCardBlock(block: BotGroupRawContentBlock): boolean {
  if (block.type !== 'card' || block.namespace !== 'cindy.local-history' || block.schemaRevision !== 1) return false;
  const data = block.data;
  if (!data || typeof data !== 'object') return false;
  return data.kind === 'message'
    && data.authorKind === 'user'
    && data.activity !== true
    && !data.plan
    && !data.planId
    && !data.runtimeFailureCode;
}

export function hasEditableBotGroupContentBlocks(blocks: readonly BotGroupRawContentBlock[]): boolean {
  if (blocks.length === 0) return false;
  return blocks.every(block =>
    block.type === 'text'
    || (block.type === 'media' && typeof block.mediaId === 'string' && block.mediaId.length > 0)
    || isQuoteCardBlock(block)
    || isLocalHistoryMetadataCardBlock(block),
  );
}

function deepEqualJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, index) => deepEqualJson(item, b[index]));
  }
  if (typeof a === 'object') {
    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj).filter(key => aObj[key] !== undefined);
    const bKeys = Object.keys(bObj).filter(key => bObj[key] !== undefined);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(key => Object.prototype.hasOwnProperty.call(bObj, key) && deepEqualJson(aObj[key], bObj[key]));
  }
  return false;
}

export function buildEditedBotGroupContent(
  originalBlocks: readonly BotGroupRawContentBlock[],
  nextText: string,
): BotGroupEditBuildResult {
  if (!hasEditableBotGroupContentBlocks(originalBlocks)) {
    return { ok: false, errorCode: 'MESSAGE_NOT_EDITABLE' };
  }
  const trimmed = nextText.trim();
  if (trimmed.length > BOT_GROUP_EDIT_TEXT_MAX_CHARS) {
    return { ok: false, errorCode: 'MESSAGE_TOO_LONG' };
  }
  const quoteBlocks = originalBlocks.filter(isQuoteCardBlock);
  const mediaBlocks = originalBlocks.filter(block => block.type === 'media');
  const localHistoryBlocks = originalBlocks.filter(isLocalHistoryMetadataCardBlock);
  if (trimmed.length === 0 && mediaBlocks.length === 0) {
    return { ok: false, errorCode: 'EMPTY_MESSAGE' };
  }
  const nextBlocks: BotGroupRawContentBlock[] = [
    ...quoteBlocks,
    ...(trimmed.length > 0 ? [{ type: 'text', text: trimmed }] : []),
    ...mediaBlocks,
    ...localHistoryBlocks,
  ];
  if (nextBlocks.length === 0 || nextBlocks.length > 32) {
    return { ok: false, errorCode: 'MESSAGE_TOO_LONG' };
  }
  if (new TextEncoder().encode(JSON.stringify(nextBlocks)).byteLength > BOT_GROUP_MESSAGE_CONTENT_MAX_BYTES) {
    return { ok: false, errorCode: 'MESSAGE_TOO_LONG' };
  }
  const originalText = originalBlocks
    .filter(block => block.type === 'text')
    .map(block => block.text ?? '')
    .join('\n')
    .trim();
  const unchanged = originalText === trimmed
    && originalBlocks.length === nextBlocks.length
    && deepEqualJson(originalBlocks, nextBlocks);
  return { ok: true, content: nextBlocks, unchanged };
}
