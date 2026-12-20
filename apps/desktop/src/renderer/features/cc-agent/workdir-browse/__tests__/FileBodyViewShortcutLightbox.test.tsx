// @vitest-environment jsdom
import { EditorView } from '@codemirror/view';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { ChatSessionFileProvider } from '@/components/chat/ChatSessionFileContext';
import { Tooltip } from '@/components/ui/tooltip';
import { TextLightbox } from '@/components/chat/TextLightbox';
import { i18n } from '@/i18n';
import { getAppShortcutPlatform } from '@/lib/appShortcutStore';
import { FileBodyView } from '../FileBodyView';

// 仅挂载文本预览，避免 jsdom 加载需要原生 Canvas 的 PDF 渲染器。
vi.mock('@/features/cc-agent/workdir-browse/PdfPreview', () => ({ PdfPreview: () => null }));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps keyboard save from writing the editor under a foreground file preview', async () => {
  await i18n.changeLanguage('en');
  const workdir = '/file-preview-shortcuts';
  const readFile = vi.fn(async () => ({ success: true, data: 'Read-only preview B', size: 19 }));
  const writeFile = vi.fn().mockResolvedValue({ ok: true, size: 16, mtimeMs: 2 });
  vi.stubGlobal('electronAPI', {
    fileBrowser: {
      listDir: async () => [], startWatch: vi.fn(), stopWatch: vi.fn(), onEvent: () => () => {},
      writeFile,
    },
    readTextFilePreview: readFile,
    search: { onEvent: () => () => {} },
    setForegroundLightboxOpen: vi.fn(),
    onSelectionContextMenuAddToChat: () => () => {},
  });
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

  const content = { kind: 'text' as const, relPath: 'edited.txt', content: 'Draft A', size: 7, mtimeMs: 1, truncated: false };
  const scene = (preview: boolean) => (
    <ChatSessionFileProvider value={{ sessionId: 'preview-shortcut', workingDir: workdir, origin: { kind: 'local' } }}>
      <FileBodyView visible workdir={workdir} relPath={content.relPath} content={content} />
      {preview && <Tooltip.Provider><TextLightbox filePath={workdir + '/preview.txt'} onClose={() => {}} /></Tooltip.Provider>}
    </ChatSessionFileProvider>
  );
  const view = render(scene(false));
  const editor = EditorView.findFromDOM(view.container.querySelector<HTMLElement>('.cm-editor')!)!;
  act(() => { editor.dispatch({ changes: { from: editor.state.doc.length, insert: ' unsaved' } }); });
  expect(editor.state.doc.toString()).toBe('Draft A unsaved');
  expect(writeFile).not.toHaveBeenCalled();

  view.rerender(scene(true));
  await waitFor(() => expect(readFile).toHaveBeenCalledWith({ filePath: workdir + '/preview.txt' }));
  expect(document.querySelector('[data-text-lightbox-card]')).not.toBeNull();
  const metaKey = getAppShortcutPlatform() === 'darwin';
  const save = (target: Element) =>
    !fireEvent.keyDown(target, { key: 's', code: 'KeyS', metaKey, ctrlKey: !metaKey });
  await act(async () => { save(document.activeElement!); });
  expect(writeFile).not.toHaveBeenCalled();
  expect(editor.state.doc.toString()).toBe('Draft A unsaved');

  view.rerender(scene(false));
  expect(document.querySelector('[data-text-lightbox-card]')).toBeNull();
  editor.contentDOM.focus();
  await act(async () => { expect(save(editor.contentDOM)).toBe(true); });
  expect(writeFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    relPath: 'edited.txt', content: 'Draft A unsaved',
  }));
});

// #19105：保留后台编辑器时，原测试只挂一个可见文档，无法暴露快捷键先被后台消费。
it('saves only the visible document and releases shortcuts when both tabs are hidden', async () => {
  const writeFile = vi.fn().mockResolvedValue({ ok: true, size: 3, mtimeMs: 2 });
  vi.stubGlobal('electronAPI', { fileBrowser: { writeFile }, onSelectionContextMenuAddToChat: () => () => {} });
  const tabs = (active: number) => (
    <>
      {['first.txt', 'second.txt'].map((relPath, index) => (
        <FileBodyView key={relPath} visible={active === index} workdir="/tab-shortcuts" relPath={relPath}
          content={{ kind: 'text', relPath, content: 'A', size: 1, mtimeMs: 1, truncated: false }} />
      ))}
    </>
  );
  const view = render(tabs(0));
  const edit = (index: number) => {
    const editor = EditorView.findFromDOM(view.container.querySelectorAll<HTMLElement>('.cm-editor')[index])!;
    act(() => editor.dispatch({ changes: { from: 1, insert: ' ' + index } }));
  };
  const metaKey = getAppShortcutPlatform() === 'darwin';
  const save = () => !fireEvent.keyDown(window, { key: 's', code: 'KeyS', metaKey, ctrlKey: !metaKey });
  edit(0);
  view.rerender(tabs(1));
  edit(1);
  await act(async () => { expect(save()).toBe(true); });
  expect(writeFile).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    relPath: 'second.txt', content: 'A 1',
  }));
  view.rerender(tabs(-1));
  expect(save()).toBe(false);
  expect(fireEvent.keyDown(window, { key: 'f', code: 'KeyF', shiftKey: true, metaKey, ctrlKey: !metaKey })).toBe(true);
  expect(writeFile).toHaveBeenCalledTimes(1);
});
