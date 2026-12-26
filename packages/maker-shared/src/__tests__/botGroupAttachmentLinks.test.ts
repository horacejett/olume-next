import { describe, expect, it } from 'vitest';
import {
  buildBotGroupAttachmentLinkHref,
  parseBotGroupAttachmentLinkHref,
  stripBotGroupAttachmentLinks,
  stripDanglingBotGroupAttachmentLinkTail,
} from '../botGroupAttachmentLinks';

describe('botGroupAttachmentLinks', () => {
  it('builds and parses strict attachment link hrefs', () => {
    const id = '60000000-0000-4000-8000-000000000001';
    const href = buildBotGroupAttachmentLinkHref(id);
    expect(href).toBe(`olume-attachment://${id}`);
    expect(parseBotGroupAttachmentLinkHref(href)).toBe(id);
    expect(parseBotGroupAttachmentLinkHref(`OLUME-ATTACHMENT://${id}`)).toBe(id);
    expect(parseBotGroupAttachmentLinkHref('olume-attachment://../../etc/passwd')).toBeNull();
    expect(parseBotGroupAttachmentLinkHref('olume-attachment://a/b')).toBeNull();
    expect(parseBotGroupAttachmentLinkHref('olume-attachment://a?x=1')).toBeNull();
    expect(parseBotGroupAttachmentLinkHref('file:///tmp/a.png')).toBeNull();
    expect(buildBotGroupAttachmentLinkHref('../escape')).toBeNull();
  });

  it('strips inline attachment links to labels while leaving code and external links intact', () => {
    const id = '60000000-0000-4000-8000-000000000001';
    const input = [
      `| 项 | 截图 | 链接 |`,
      `| --- | --- | --- |`,
      `| 首页 | [查看](olume-attachment://${id}) | [文档](https://example.com) |`,
      `[完整验收记录](<olume-attachment://${id}>) · [\`a[0].json\`](olume-attachment://${id})`,
      '示例：`[保留](olume-attachment://60000000-0000-4000-8000-000000000001)`',
      '```md',
      `[代码块保留](olume-attachment://${id})`,
      '```',
    ].join('\n');
    expect(stripBotGroupAttachmentLinks(input)).toBe([
      `| 项 | 截图 | 链接 |`,
      `| --- | --- | --- |`,
      `| 首页 | 查看 | [文档](https://example.com) |`,
      '完整验收记录 · `a[0].json`',
      '示例：`[保留](olume-attachment://60000000-0000-4000-8000-000000000001)`',
      '```md',
      `[代码块保留](olume-attachment://${id})`,
      '```',
    ].join('\n'));
  });

  it('cleans truncated attachment link tails after length clipping', () => {
    expect(stripDanglingBotGroupAttachmentLinkTail('结果 [查看](olume-attachment://60000000-00'))
      .toBe('结果 查看');
    expect(stripDanglingBotGroupAttachmentLinkTail('普通文本 [保留](https://example.com'))
      .toBe('普通文本 [保留](https://example.com');
  });
});
