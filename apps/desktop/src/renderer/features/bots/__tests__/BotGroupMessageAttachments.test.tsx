// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Tooltip } from '@/components/ui/tooltip';
import { MarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import type { BotGroupAttachment } from '../../../../shared/botGroupChat';
import { BotGroupMessageAttachments, useBotGroupInlineAttachments } from '../BotGroupMessageAttachments';

vi.mock('react-i18next', async (original) => ({
  ...(await original<typeof import('react-i18next')>()),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));

const pending = (id: string, name: string, state: 'loading' | 'unavailable'): BotGroupAttachment =>
  ({ id, name, category: 'file', mimeType: '', size: 0, url: null, path: null, state });
const image = (id: string, name: string): BotGroupAttachment =>
  ({ id, name, category: 'image', mimeType: 'image/png', size: 1, url: `cindy-media://blobs/${id}.png`, path: null });
const file = (id: string, name: string): BotGroupAttachment =>
  ({ id, name, category: 'text', mimeType: 'text/plain', size: 1, url: null, path: `/tmp/${name}` });
const view = (attachments: BotGroupAttachment[]) => <Tooltip.Provider><BotGroupMessageAttachments attachments={attachments} align="start" /></Tooltip.Provider>;
/** The attachment names in the order they appear, read from whatever currently stands in for each. */
const sequence = (names: string[]) => names
  .map((name) => ({ name, node: screen.queryByAltText(name) ?? screen.getByText(name) }))
  .sort((a, b) => (a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1))
  .map(({ name }) => name);

afterEach(cleanup);

describe('BotGroupMessageAttachments order', () => {
  it('keeps two pictures in the sent order while the first is still arriving, then becomes ready or fails', () => {
    const { rerender } = render(view([pending('a', 'a.png', 'loading'), image('b', 'b.png')]));
    expect(sequence(['a.png', 'b.png'])).toEqual(['a.png', 'b.png']);
    const shown = screen.getByAltText('b.png');
    rerender(view([image('a', 'a.png'), image('b', 'b.png')]));
    expect(sequence(['a.png', 'b.png'])).toEqual(['a.png', 'b.png']);
    // Same key: the picture already on screen is not remounted when its neighbour arrives.
    expect(screen.getByAltText('b.png')).toBe(shown);
    rerender(view([pending('a', 'a.png', 'unavailable'), image('b', 'b.png')]));
    expect(sequence(['a.png', 'b.png'])).toEqual(['a.png', 'b.png']);
    expect(screen.getByAltText('b.png')).toBe(shown);
  });

  it('keeps several files in the sent order whatever order their downloads finish in', () => {
    const names = ['1.txt', '2.txt', '3.txt'];
    const arrivals: BotGroupAttachment[][] = [
      [pending('1', '1.txt', 'loading'), pending('2', '2.txt', 'loading'), file('3', '3.txt')],
      [pending('1', '1.txt', 'loading'), file('2', '2.txt'), file('3', '3.txt')],
      [pending('1', '1.txt', 'unavailable'), file('2', '2.txt'), file('3', '3.txt')],
      [file('1', '1.txt'), file('2', '2.txt'), file('3', '3.txt')],
    ];
    const { rerender } = render(view(arrivals[0]!));
    for (const attachments of arrivals) {
      rerender(view(attachments));
      expect(sequence(names)).toEqual(names);
    }
  });

  it('mixes pictures and file chips in the sent order', () => {
    render(view([file('f', 'f.txt'), pending('p', 'p.png', 'loading'), pending('g', 'g.md', 'unavailable'), image('q', 'q.png')]));
    expect(sequence(['f.txt', 'p.png', 'g.md', 'q.png'])).toEqual(['f.txt', 'p.png', 'g.md', 'q.png']);
  });

  it('opens matching inline attachment links, explains unavailable ones, and keeps unknown ids as plain text', async () => {
    const openFileInBrowser = vi.fn().mockResolvedValue({ success: true });
    vi.stubGlobal('electronAPI', { openFileInBrowser });
    const htmlFile = file('60000000-0000-4000-8000-000000000001', 'report.html');
    const failedFile = pending('60000000-0000-4000-8000-000000000002', 'shot.png', 'unavailable');
    const loadingFile = pending('60000000-0000-4000-8000-000000000003', 'log.txt', 'loading');

    function InlineHarness() {
      const inline = useBotGroupInlineAttachments({
        attachments: [htmlFile, failedFile, loadingFile],
      });
      const content = [
        '| 项 | 链接 |',
        '| --- | --- |',
        `| 报告 | [查看报告](olume-attachment://${htmlFile.id}) |`,
        `| 截图 | [重试截图](olume-attachment://${failedFile.id}) |`,
        `| 日志 | [加载日志](olume-attachment://${loadingFile.id}) |`,
        '| 自动链接 | <olume-attachment://'+htmlFile.id+'> |',
        '| 伪造 | [越界链接](olume-attachment://60000000-0000-4000-8000-999999999999) |',
      ].join('\n');
      return (
        <Tooltip.Provider>
          <MarkdownRenderer
            workingDir=""
            content={content}
            allowPrivilegedLinks={false}
            resolveInlineAttachment={inline.resolveInlineAttachment}
            onOpenInlineAttachment={inline.openInlineAttachment}
          />
          {inline.previewNode}
        </Tooltip.Provider>
      );
    }

    try {
      render(<InlineHarness />);
      const readyButton = screen.getByRole('button', { name: '查看报告' });
      expect(readyButton.getAttribute('data-attachment-id')).toBe(htmlFile.id);
      expect(screen.getByRole('button', { name: htmlFile.name })).toBeTruthy();
      expect(document.body.textContent).not.toContain('olume-attachment://');
      fireEvent.click(readyButton);
      await waitFor(() => expect(openFileInBrowser).toHaveBeenCalledWith('/tmp/report.html'));

      const unavailable = screen.getByText('重试截图').closest('[data-state="unavailable"]');
      expect(unavailable?.textContent).toContain('bots.groupChat.files.unavailable');
      expect(unavailable?.closest('button')).toBeNull();
      expect(screen.getByText('加载日志').closest('[role="status"]')).toBeTruthy();

      expect(screen.getByText('越界链接').closest('button')).toBeNull();
      expect(screen.getByText('越界链接').closest('a')).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('stops resolving a link when the file disappears, loses access or the id is ambiguous', () => {
    function InlineHarness({ attachments }: { attachments: BotGroupAttachment[] }) {
      const inline = useBotGroupInlineAttachments({ attachments });
      return <Tooltip.Provider><MarkdownRenderer workingDir="" allowPrivilegedLinks={false}
        content="[查看](olume-attachment://f)"
        resolveInlineAttachment={inline.resolveInlineAttachment}
        onOpenInlineAttachment={inline.openInlineAttachment} />{inline.previewNode}</Tooltip.Provider>;
    }
    const pdf = file('f', 'report.pdf');
    const { rerender } = render(<InlineHarness attachments={[pdf]} />);
    expect(screen.getByRole('button', { name: '查看' })).toBeTruthy();
    for (const attachments of [[], [{ ...pdf, state: 'unavailable' as const }], [pdf, file('f', 'second.pdf')]]) {
      rerender(<InlineHarness attachments={attachments} />);
      expect(screen.getByText('查看').closest('button, a')).toBeNull();
      expect(screen.getByTestId('markdown-inline-attachment').textContent).toContain('bots.groupChat.files.unavailable');
    }
    rerender(<InlineHarness attachments={[file('f', 'replacement.pdf')]} />);
    expect(screen.getByRole('button', { name: '查看' }).getAttribute('title')).toBe('replacement.pdf');
  });

  it('does not grant group attachment behavior to ordinary previews', () => {
    render(<Tooltip.Provider><MarkdownRenderer workingDir="" allowPrivilegedLinks={false}
      content="[普通预览](olume-attachment://file)" /></Tooltip.Provider>);
    const label = screen.getByText('普通预览');
    expect(label.closest('button, a')).toBeNull();
    expect(screen.queryByTestId('markdown-inline-attachment')).toBeNull();
  });
});
