// 来源同 botGroupMessageEdit.ts。保留上游正文组装与校验两项原测试。
import { describe, expect, it } from 'vitest';
import { buildBotGroupQuoteCard } from './botGroupQuote.ts';
import {
  BOT_GROUP_EDIT_TEXT_MAX_CHARS,
  buildEditedBotGroupContent,
  hasEditableBotGroupContentBlocks,
} from './botGroupMessageEdit.ts';

const quoteCard = buildBotGroupQuoteCard({
  messageId: '50000000-0000-4000-8000-000000000001',
  authorName: 'Alice',
  authorKind: 'user',
  excerpt: 'Original quote',
  attachmentCount: 0,
  attachmentName: null,
  sequence: 1,
});

describe('botGroupMessageEdit', () => {
  it('preserves quote card and media blocks while replacing text, and allows clearing caption when media exists', () => {
    const media = { type: 'media', mediaId: '60000000-0000-4000-8000-000000000001', caption: 'shot.png' };
    const original = [quoteCard, { type: 'text', text: 'old text' }, media];

    const updated = buildEditedBotGroupContent(original, '  new text  ');
    expect(updated).toEqual({
      ok: true,
      unchanged: false,
      content: [quoteCard, { type: 'text', text: 'new text' }, media],
    });

    const clearedCaption = buildEditedBotGroupContent(original, '   ');
    expect(clearedCaption).toEqual({
      ok: true,
      unchanged: false,
      content: [quoteCard, media],
    });

    const unchanged = buildEditedBotGroupContent(original, 'old text');
    expect(unchanged).toEqual({
      ok: true,
      unchanged: true,
      content: original,
    });

    const reorderedKeys = [quoteCard, { text: 'old text', type: 'text' }, media];
    const unchangedReordered = buildEditedBotGroupContent(reorderedKeys, 'old text');
    expect(unchangedReordered).toEqual({
      ok: true,
      unchanged: true,
      content: [quoteCard, { type: 'text', text: 'old text' }, media],
    });
  });

  it('rejects empty text-only edits, oversized text, and non-editable structured blocks', () => {
    expect(buildEditedBotGroupContent([{ type: 'text', text: 'hello' }], '   ')).toEqual({
      ok: false,
      errorCode: 'EMPTY_MESSAGE',
    });
    expect(buildEditedBotGroupContent([{ type: 'text', text: 'hello' }], 'a'.repeat(BOT_GROUP_EDIT_TEXT_MAX_CHARS + 1))).toEqual({
      ok: false,
      errorCode: 'MESSAGE_TOO_LONG',
    });
    const planBlocks = [{ type: 'card', namespace: 'cindy.plan', schemaRevision: 1, fallback: 'plan', data: { planId: 'p1' } }];
    expect(hasEditableBotGroupContentBlocks(planBlocks)).toBe(false);
    expect(buildEditedBotGroupContent(planBlocks, 'hijack')).toEqual({
      ok: false,
      errorCode: 'MESSAGE_NOT_EDITABLE',
    });
    expect(hasEditableBotGroupContentBlocks([{ type: 'code', text: 'const x = 1;' }])).toBe(false);

    const localHistoryUserMeta = {
      type: 'card',
      namespace: 'cindy.local-history',
      schemaRevision: 1,
      fallback: '历史消息',
      data: { kind: 'message', authorKind: 'user', authorName: 'Me', noticeCode: null, files: [], planId: null },
    };
    expect(hasEditableBotGroupContentBlocks([{ type: 'text', text: 'migrated' }, localHistoryUserMeta])).toBe(true);
    expect(buildEditedBotGroupContent([{ type: 'text', text: 'migrated' }, localHistoryUserMeta], 'edited migrated')).toEqual({
      ok: true,
      unchanged: false,
      content: [{ type: 'text', text: 'edited migrated' }, localHistoryUserMeta],
    });
    const localHistoryActivity = {
      type: 'card',
      namespace: 'cindy.local-history',
      schemaRevision: 1,
      fallback: '群活动',
      data: { kind: 'message', authorKind: 'user', activity: true },
    };
    expect(hasEditableBotGroupContentBlocks([{ type: 'text', text: 'activity' }, localHistoryActivity])).toBe(false);
  });
});
