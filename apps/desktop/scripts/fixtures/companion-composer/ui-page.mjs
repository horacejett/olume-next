import assert from 'node:assert/strict';

async function clearDraft(editor) {
  await editor.fill('');
  for (let i = 0; i < 3 && await editor.locator('ol, ul').count(); i++) await editor.press('Backspace');
  assert.equal(await editor.locator('ol, ul').count(), 0, 'draft must start without a list');
}

async function assertReadableDraft(editor, label) {
  const problems = await editor.evaluate(root => {
    const bounds = root.getBoundingClientRect();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const range = document.createRange(), glyphs = [], found = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let i = 0; i < node.length; i++) {
        if (!node.data[i].trim()) continue;
        range.setStart(node, i); range.setEnd(node, i + 1);
        const { left, right, top, bottom, width } = range.getBoundingClientRect();
        if (width > 0) glyphs.push({ character: node.data[i], left, right, middle: (top + bottom) / 2 });
      }
    }
    for (const { character, left, right } of glyphs) {
      if (left < bounds.left - 0.5 || right > bounds.right + 0.5) found.push(`clipped ${character}`);
    }
    const maxGap = parseFloat(getComputedStyle(root).fontSize) * 2;
    glyphs.sort((a, b) => Math.abs(a.middle - b.middle) > 6 ? a.middle - b.middle : a.left - b.left);
    for (let i = 1; i < glyphs.length; i++) {
      const before = glyphs[i - 1], after = glyphs[i];
      if (Math.abs(before.middle - after.middle) > 6) continue;
      const gap = after.left - before.right;
      if (gap < -2) found.push(`overlap ${before.character}|${after.character} ${gap.toFixed(1)}`);
      if (gap > maxGap) found.push(`detached ${before.character}|${after.character} ${gap.toFixed(1)}`);
    }
    return found;
  });
  assert.deepEqual(problems, [], `${label}: markers must be visible beside their text`);
}

async function assertSentenceOrder(editor, sentence, rightToLeft) {
  const misplaced = await editor.evaluate((root, { sentence, rightToLeft }) => {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const characters = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      for (let i = 0; i < node.length; i++) characters.push({ node, i });
    }
    const text = characters.map(({ node, i }) => node.data[i]).join('');
    const left = index => {
      const { node, i } = characters[index];
      const range = document.createRange();
      range.setStart(node, i); range.setEnd(node, i + 1);
      return range.getBoundingClientRect().left;
    };
    const wrong = [];
    for (let start = text.indexOf(sentence); start >= 0; start = text.indexOf(sentence, start + 1)) {
      const first = left(start), end = left(start + sentence.length - 1);
      if (rightToLeft ? end >= first : end <= first) wrong.push({ first, end });
    }
    return wrong;
  }, { sentence, rightToLeft });
  assert.deepEqual(misplaced, [], `sentence must keep its own reading order: ${sentence}`);
}

export default {
  name: 'companion-composer',
  entry: './companion-composer-fixture.tsx',
  viewport: { width: 760, height: 360 },
  real: 'ChatInput、Tiptap、中文组词、列表、粘贴和发送回调',
  notCovered: '外部模型、语音服务、真实附件和系统输入法。使用合成数据与离线宿主。',
  stubs: {
    'src/renderer/components/chat/GhostToolCard': 'export const GhostToolCard = () => null; export const MailCardEditor = () => null; export const CARD_EXPAND_TOGGLE_EVENT = "xdt-card-expand-toggle";',
    'src/renderer/voice-input/workletUrl': 'export const getVoiceInputWorkletUrl = () => "";',
    'src/renderer/hooks/useProviders': `const providers = [{ id: 'openai', name: 'OpenAI', source: 'builtin', connected: true, agents: ['codex'], auth: { method: 'oauth' }, routing: { codex: { upstream: 'https://example.test', authStrategy: 'oauth-passthrough' } }, models: { codex: [{ id: 'fixture-chat', name: 'Fixture', contextWindow: 200000, efforts: [], defaultEffort: null }] } }]; export const useProviders = () => ({ providers, loading: false });`,
    'src/renderer/hooks/useDeviceProviders': {
      partial: `export const useDeviceProviders = () => ({ providers: [], loading: false, unsupported: false });`,
    },
    'src/renderer/hooks/useConnectedSource': `export const useConnectedSource = () => ({ hasConnectedSource: true, loading: false });`,
    'src/renderer/hooks/useAvailableAgents': {
      partial: `export const useAvailableAgents = () => ({ agents: [], loading: false });`,
    },
    'src/renderer/hooks/useAgentCapabilities': {
      partial: `export const useAgentCapabilities = () => ({ capabilities: null, loading: false });`,
    },
    'src/renderer/components/new-chat/ExtraDirsButton': `export const ExtraDirsButton = () => null;`,
    'src/renderer/components/new-chat/PermissionSelector': `export const PermissionSelector = () => null;`,
    'src/renderer/components/new-chat/NewGoalDialog': `export const NewGoalDialog = () => null;`,
    'src/renderer/components/new-chat/AtMentionPanel': `export const AtMentionPanel = () => null;`,
    'src/renderer/components/new-chat/SlashCommandPalette': `export const SlashCommandPalette = () => null;`,
    'src/renderer/voice-input/useVoiceInput': `import { useState, useRef } from 'react'; export function useVoiceInput(editor) { const [state, setState] = useState('idle'); const current = useRef(state); const update = value => { current.current = value; setState(value); }; return { state, getState: () => current.current, isListening: state === 'listening', isBusy: state !== 'idle', speakerFiltered: state === 'listening' && window.__uiPage.ctx.case === 'voice-speaker-filtered', draftText: '', start: () => { update('listening'); return true; }, stop: async () => { update('idle'); editor?.commands.setContent('<p>Dictated message</p>'); }, cancel: async () => update('idle') }; }`,
  },
  cases: {
    default: { about: '中文输入并回车发送' },
    'list-monospace': { about: 'ordered-list numbers stay fully visible in the composer with a monospace UI font' },
    'plain-markers': { about: 'plain-text list prefixes stay visible in right-to-left and left-to-right drafts' },
    'wide-prefix-paste': {
      about: 'Pasted quote and list prefixes leave room for the body in a narrow composer',
      viewport: { width: 360, height: 480 },
    },
    'quote-comment': {
      about:
        'A `> ` quote stays put and left-aligned with the comment typed under it during IME composition; Tab nests a list item',
    },
  },
  async ready(page) {
    await page.locator('[contenteditable="true"]').waitFor();
  },
  async check(page, ui) {
    const rtl = 'سلام، فایل index.html با API 123 آماده است.';
    const english = 'English paragraph: API 123 and https://example.com/docs.';
    if (ui.case === 'list-monospace') {
      const editor = page.locator('.ProseMirror');
      await editor.evaluate(e => { e.style.fontFamily = 'Menlo, Consolas, "DejaVu Sans Mono", monospace'; });
      for (const start of [100000, 10, 1]) {
        await clearDraft(editor);
        await editor.pressSequentially(`${start}. `);
        await page.keyboard.insertText(english);
        const layout = await editor.locator('ol > li').evaluate((e, ordinal) => {
          const style = getComputedStyle(e, '::marker');
          const canvas = document.createElement('canvas').getContext('2d');
          canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
          return { space: e.getBoundingClientRect().left - e.closest('.ProseMirror').getBoundingClientRect().left,
            markerWidth: canvas.measureText(`${ordinal}. `).width };
        }, start);
        assert.ok(layout.space >= layout.markerWidth - 0.1,
          `monospace marker must not be clipped: ${JSON.stringify({ start, ...layout })}`);
      }
      await ui.capture('monospace');
      return;
    }
    if (ui.case === 'plain-markers') {
      const editor = page.locator('.ProseMirror');
      const failures = [];
      for (const [name, className, lines] of [
        ['rtl-block', 'composer-list-block-indent', [`2、${rtl}`]],
        ['ltr-block', 'composer-list-block-indent', [`2、${english}`]],
        ['rtl-lines', 'composer-list-line-indent', [`> ${rtl}`, `> ${rtl}`]],
        ['ltr-lines', 'composer-list-line-indent', [`> ${english}`, `> ${english}`]],
        ['rtl-long-run', 'composer-list-long-run-marker', [`> ${rtl}`, '> abcdefghijklmnop']],
        ['ltr-long-run', 'composer-list-long-run-marker', ['2、abcdefghijklmnop']],
        ['rtl-fallback', 'composer-list-fallback-prefix', [rtl, `2、${rtl}`, `13、${rtl}`]],
        ['ltr-fallback', 'composer-list-fallback-prefix', [english, `2、${english}`, `13、${english}`]],
        ['rtl-fallback-long-run', 'composer-list-fallback-long-run-body', [rtl, `2、${rtl}`, '3、abcdefghijklmnop']],
        ['rtl-mixed', 'composer-list-fallback-prefix', [rtl, `2、${english}`]],
        ['ltr-mixed', 'composer-list-fallback-prefix', [english, `2、${rtl}`]],
      ]) {
        await clearDraft(editor);
        await editor.evaluate((e, lines) => {
          const data = new DataTransfer();
          data.setData('text/plain', lines.join('\n'));
          data.setData('text/html', lines.map(line => `<div>${line.replaceAll('>', '&gt;')}</div>`).join(''));
          e.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
        }, lines);
        assert.ok(await editor.locator(`.${className}`).count() > 0, `${name}: expected ${className}`);
        assert.equal(await editor.locator('p').first().evaluate(e => getComputedStyle(e).direction), name.slice(0, 3));
        await ui.capture(name);
        await assertReadableDraft(editor, name).catch(error => failures.push(error.message));
        for (const sentence of [rtl, english]) {
          await assertSentenceOrder(editor, sentence, sentence === rtl).catch(error => failures.push(`${name}: ${error.message}`));
        }
      }
      assert.deepEqual(failures, [], failures.join('\n'));
      return;
    }
    if (ui.case === 'wide-prefix-paste') {
      const editor = page.locator('.ProseMirror');
      const prefix = '>' + ' '.repeat(110);
      for (const [name, text, body] of [
        ['quote', prefix + 'Visible sentence', 'Visible sentence'],
        ['rtl', prefix + 'مرحبا بالعالم', 'مرحبا بالعالم'],
        ['token', prefix + 'abcdefghijklmno'.repeat(4), 'abcdefghijklmno'],
        ['tabs', '>' + '\t'.repeat(8) + 'Visible text\nnext', 'Visible text'],
        ['mixed', prefix + 'Visible words\n1、中文，标点\nplain', 'Visible words'],
      ]) {
        await editor.focus();
        await editor.evaluate((root, text) => {
          const data = new DataTransfer();
          data.setData('text/plain', text);
          if (text.includes('\n')) data.setData('text/html', '<p>Formatted source</p>');
          root.dispatchEvent(new ClipboardEvent('paste', {
            bubbles: true, cancelable: true, clipboardData: data,
          }));
        }, text);
        const bounds = await editor.evaluate((root, body) => {
          const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          while (walker.nextNode()) {
            const node = walker.currentNode;
            const start = node.data.indexOf(body);
            if (start < 0) continue;
            const range = document.createRange();
            range.setStart(node, start);
            range.setEnd(node, start + body.length);
            const box = root.getBoundingClientRect();
            const rect = range.getBoundingClientRect();
            return {
              overflow: root.scrollWidth - root.clientWidth,
              left: rect.left - box.left,
              right: box.left + root.clientWidth - rect.right,
              lines: range.getClientRects().length,
            };
          }
          throw new Error('Missing pasted body');
        }, body);
        assert.ok(
          bounds.overflow <= 1 && bounds.left >= -1 && bounds.right >= -1 && bounds.lines > 0 && bounds.lines <= 2,
          `${name}: ${JSON.stringify(bounds)}`,
        );
        await ui.capture(name);
        await editor.press('ControlOrMeta+A');
        const copied = await editor.evaluate(root => {
          const data = new DataTransfer();
          root.dispatchEvent(new ClipboardEvent('copy', {
            bubbles: true, cancelable: true, clipboardData: data,
          }));
          return data.getData('text/plain');
        });
        assert.equal(copied, text);
        await editor.press('ArrowRight');
        await editor.press('Enter');
        await page.waitForFunction(expected => document.querySelector('[data-testid="sent"]').textContent === expected, text);
      }
      return;
    }
    if (ui.case === 'quote-comment') {
      const editor = page.locator('.ProseMirror');
      await editor.click();
      await editor.pressSequentially('> ');
      await page.keyboard.insertText('这是一个引用块，引用 agent 上一轮的回复。');
      await editor.press('Shift+Enter');
      await editor.press('Backspace');
      const firstGlyphLeft = (index) => editor.evaluate((root, paragraphIndex) => {
        const paragraph = root.querySelectorAll(':scope > p')[paragraphIndex];
        const text = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT).nextNode();
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        return range.getBoundingClientRect().left;
      }, index);
      const quoteLeft = await firstGlyphLeft(0);

      const cdp = await page.context().newCDPSession(page);
      await cdp.send('Input.imeSetComposition', { text: 'wo', selectionStart: 2, selectionEnd: 2 });
      assert.equal(await editor.evaluate((node) => node.editor.view.composing), true);
      assert.ok(Math.abs((await firstGlyphLeft(0)) - quoteLeft) < 0.5, 'quote moved while composing');
      await ui.capture('composing');
      await cdp.send('Input.insertText', { text: '我想针对这个引用块说几句话' });
      await page.waitForFunction(() => !document.querySelector('.ProseMirror').editor.view.composing);
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 0)));
      assert.ok(Math.abs((await firstGlyphLeft(0)) - quoteLeft) < 0.5, 'quote moved after composing');
      assert.ok(Math.abs((await firstGlyphLeft(1)) - quoteLeft) < 1, 'quote and comment are misaligned');
      await ui.capture('quote-comment');

      await editor.press('Shift+Enter');
      await editor.pressSequentially('> abcdefghijklmn');
      const longRunQuoteLeft = await editor.evaluate((root) => {
        const paragraph = root.querySelectorAll(':scope > p')[1];
        const walker = document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT);
        let text;
        while ((text = walker.nextNode()) && !text.textContent.startsWith('>'));
        const range = document.createRange();
        range.setStart(text, 0);
        range.setEnd(text, 1);
        return range.getBoundingClientRect().left;
      });
      assert.ok(Math.abs(longRunQuoteLeft - quoteLeft) < 1, 'long-run quote jumped');
      await ui.capture('long-run-quote');
      await editor.press('Shift+Enter');
      await editor.press('Backspace');

      await editor.pressSequentially('- ');
      await page.keyboard.insertText('第一项');
      await editor.press('Shift+Enter');
      await page.keyboard.insertText('第二项');
      await editor.press('Tab');
      assert.equal(await editor.locator('ul ul > li').count(), 1);
      await ui.capture('nested-list');
      await editor.press('Shift+Tab');
      assert.equal(await editor.locator('ul ul > li').count(), 0);
      return;
    }
    const editor = page.locator('.ProseMirror');
    await editor.fill('中文消息');
    await editor.press('Enter');
    await page.waitForFunction(() => document.querySelector('[data-testid="sent"]').textContent === '中文消息');
  },
};
