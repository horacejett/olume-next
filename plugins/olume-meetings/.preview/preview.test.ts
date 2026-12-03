import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import sharp from 'sharp';
import { fixture, gate, wav } from '../.tests/fixture';
import { translations } from '../locale.js';
import '../../../apps/desktop/src/renderer/themes/colors';
import { colorRegistry } from '../../../apps/desktop/src/renderer/themes/color-registry';

// 真实插件页面、逻辑页和 BroadcastChannel；仅替换宿主桥、媒体仓与协议。
// 运行临时 Chromium，不启动 OLUME/Electron，不读取真实用户文件或录音。
it('真实面板导入、播放、恢复、取消、删除；五语 × 双主题 × 双尺寸', async () => {
  const f = await fixture();
  const root = path.resolve('plugins/olume-meetings');
  const output = path.resolve('.codex-audit/meeting-library');
  await mkdir(output, { recursive: true });
  let locale = 'en';
  let theme: 'light' | 'dark' = 'light';
  const errors: string[] = [];
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      if (url.pathname === '/app-context' || url.pathname === '/wake') {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify(
            url.pathname === '/wake'
              ? { state: 'running' }
              : { ok: true, context: { locale, region: 'global' } },
          ),
        );
        return;
      }
      if (url.pathname.startsWith('/__test/')) {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk));
        const request = JSON.parse(Buffer.concat(chunks).toString());
        const result = url.pathname.endsWith('/library')
          ? await f.host.library(request)
          : await f.host.send(request);
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(result));
        return;
      }
      if (url.pathname.startsWith('/media/')) {
        const ref = path.basename(url.pathname);
        if (!f.owned.has(ref.slice(0, 64))) {
          res.writeHead(404).end();
          return;
        }
        const bytes = await f.readMedia(ref);
        res.setHeader('content-type', 'audio/wav');
        res.setHeader('accept-ranges', 'bytes');
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
        if (range) {
          const start = Number(range[1]);
          const end = Math.min(Number(range[2] || bytes.length - 1), bytes.length - 1);
          res.writeHead(206, { 'content-range': `bytes ${start}-${end}/${bytes.length}` });
          res.end(bytes.subarray(start, end + 1));
        } else res.end(bytes);
        return;
      }
      if (url.pathname === '/__host.js') {
        res.setHeader('content-type', 'text/javascript');
        res.end(`const call = (name, request) => fetch('/__test/' + name, {method:'POST',body:JSON.stringify(request)}).then(r => r.json());
          window.cindy = {library:request=>call('library',request),send:request=>call('send',request),onHostMessage:callback=>{window.notifyHost=callback;}};`);
        return;
      }
      if (url.pathname === '/__boot__') {
        res.setHeader('content-type', 'text/html');
        res.setHeader(
          'content-security-policy',
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' https:",
        );
        res.end(
          '<!doctype html><script src="/__host.js"></script><script src="/main.js"></script>',
        );
        return;
      }
      if (url.pathname === '/__theme.css') {
        const css = colorRegistry
          .getColors()
          .map((color) => `--${color.id}:${color.defaults[theme]}`)
          .join(';');
        res.setHeader('content-type', 'text/css');
        res.end(`:root{color-scheme:${theme};${css}}`);
        return;
      }
      const local = path.resolve(root, '.' + url.pathname);
      if (!local.startsWith(root + path.sep) || url.pathname.includes('/.')) {
        res.writeHead(404).end();
        return;
      }
      let body: string | Buffer = await readFile(local);
      if (local.endsWith('.html')) {
        body = body
          .toString()
          .replace('</head>', '<link rel="stylesheet" href="/__theme.css"></head>');
        res.setHeader(
          'content-security-policy',
          "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' data: blob:",
        );
      }
      res.setHeader(
        'content-type',
        local.endsWith('.js')
          ? 'text/javascript'
          : local.endsWith('.css')
            ? 'text/css'
            : 'text/html',
      );
      res.end(body);
    } catch (error) {
      errors.push(String(error));
      res.writeHead(500).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Preview server unavailable');
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const track = (page: Page) => page.on('pageerror', (error) => errors.push(error.message));
  let brain = await context.newPage();
  track(brain);
  const page = await context.newPage();
  track(page);
  const input = { name: 'Weekly planning.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav()) };
  const waitIdle = () =>
    page.waitForFunction(() => !(document.querySelector('#choose') as HTMLButtonElement).disabled);
  try {
    await brain.goto(origin + '/__boot__');
    await page.goto(origin + '/main-view.html');
    await page.locator('#empty').waitFor({ state: 'visible' });
    const chooser = page.waitForEvent('filechooser');
    await page.locator('#choose').click();
    await (await chooser).setFiles(input);
    await page.locator('#detail').waitFor({ state: 'visible' });
    await waitIdle();
    expect(await page.locator('.record').count()).toBe(1);
    await page.waitForFunction(
      () => (document.querySelector('audio') as HTMLAudioElement).readyState >= 1,
    );
    expect(await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.duration)).toBe(
      1,
    );
    await page.locator('audio').evaluate(async (audio: HTMLAudioElement) => {
      await audio.play();
    });
    expect(await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.paused)).toBe(
      false,
    );
    await page.locator('audio').evaluate((audio: HTMLAudioElement) => {
      audio.pause();
      audio.currentTime = 0.5;
    });
    expect(
      await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime),
    ).toBe(0.5);

    await page.locator('#rename').click();
    await page.locator('#meeting-title').fill('Product review');
    await page.locator('#rename-dialog button[value=save]').click();
    await page.getByText('Title updated.', { exact: true }).waitFor();
    expect(await page.locator('#detail-title').textContent()).toBe('Product review');
    expect(
      await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime),
    ).toBe(0.5);

    await page.locator('#file').setInputFiles(input);
    await waitIdle();
    await page.waitForFunction(
      () => document.querySelector('#notice')?.textContent === 'This audio is already archived.',
    );
    expect(await page.locator('.record').count()).toBe(1);
    expect(f.control.deposits).toBe(1);
    await brain.close();
    await f.slot.disposeAll();
    brain = await context.newPage();
    track(brain);
    await brain.goto(origin + '/__boot__');
    await page.reload();
    await page.locator('.record').click();
    expect(await page.locator('#detail-title').textContent()).toBe('Product review');
    await page.waitForFunction(
      () => (document.querySelector('audio') as HTMLAudioElement).duration === 1,
    );

    const shots: string[] = [];
    for (const nextLocale of Object.keys(translations)) {
      locale = nextLocale;
      for (const nextTheme of ['light', 'dark'] as const) {
        theme = nextTheme;
        for (const width of [1280, 520]) {
          await page.setViewportSize({ width, height: 820 });
          await page.reload();
          await page.locator('.record').click();
          await page.waitForFunction(
            () => (document.querySelector('audio') as HTMLAudioElement).readyState >= 1,
          );
          expect(await page.locator('h1').textContent()).toBe(
            translations[nextLocale as keyof typeof translations].title,
          );
          expect(
            await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
          ).toBe(true);
          const screenshot = path.join(output, `${locale}-${theme}-${width}.png`);
          await page.screenshot({ path: screenshot, fullPage: true });
          if (width === 1280) shots.push(screenshot);
        }
      }
    }
    const tiles = await Promise.all(
      shots.map(async (file, i) => ({
        input: await sharp(file).resize(512, 328, { fit: 'contain' }).toBuffer(),
        left: (i % 2) * 512,
        top: Math.floor(i / 2) * 328,
      })),
    );
    await sharp({ create: { width: 1024, height: 1640, channels: 3, background: '#ffffff' } })
      .composite(tiles)
      .png()
      .toFile(path.join(output, 'overview.png'));

    locale = 'en';
    theme = 'light';
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.reload();
    await page.locator('.record').click();
    f.control.unavailable = true;
    await page.locator('#refresh').click();
    await page.waitForFunction(() =>
      document.querySelector('#notice')?.textContent?.includes('Storage is unavailable'),
    );
    expect(await page.locator('.record').count()).toBe(1);
    expect(await page.locator('#empty').isVisible()).toBe(false);
    f.control.unavailable = false;
    await page.locator('#refresh').click();
    await waitIdle();
    const recoveryInput = { ...input, name: 'Recovery.wav', buffer: Buffer.from(wav(3)) };
    f.control.failWrite = (request) => String(request.sql).startsWith('UPDATE meetings SET ext');
    await page.locator('#file').setInputFiles(recoveryInput);
    await page.waitForFunction(() => document.querySelectorAll('.record').length === 2);
    await waitIdle();
    await page.locator('.record').filter({ hasText: 'Recovery' }).click();
    expect(await page.locator('#record-state').textContent()).toContain('Import interrupted');
    await page.screenshot({ path: path.join(output, 'interrupted-import.png'), fullPage: true });
    f.control.failWrite = () => false;
    await page.locator('#file').setInputFiles(recoveryInput);
    await page.waitForFunction(
      () => document.querySelector('#record-state')?.textContent === 'Ready to play',
    );
    await waitIdle();
    await page.locator('#delete').click();
    await page.locator('button[value="delete"]').click();
    await page.waitForFunction(() => document.querySelectorAll('.record').length === 1);
    await waitIdle();
    await page.locator('.record').click();
    await page
      .locator('#file')
      .setInputFiles({ name: 'damaged.wav', mimeType: 'audio/wav', buffer: Buffer.from('broken') });
    await page.waitForFunction(() =>
      document.querySelector('#notice')?.textContent?.includes('damaged'),
    );
    expect(await page.locator('.record').count()).toBe(1);
    const held = gate();
    f.control.beforeDeposit = held.block;
    await brain.evaluate(() => {
      const observer = new BroadcastChannel('olume-meetings-v1');
      let cancelId = '';
      observer.onmessage = ({ data }) => {
        if (data.type === 'request' && data.op === 'cancel') cancelId = data.id;
        if (data.type === 'result' && data.id === cancelId) {
          document.body.dataset.cancelAck = 'true';
          observer.close();
        }
      };
    });
    await page
      .locator('#file')
      .setInputFiles({ ...input, name: 'Cancelled.wav', buffer: Buffer.from(wav(2)) });
    await held.entered;
    await page.locator('#cancel').click();
    // 等真正的取消请求送达逻辑页，再让在途寄存完成，避免用时间猜测。
    await brain.waitForFunction(() => document.body.dataset.cancelAck === 'true');
    held.release();
    await page.waitForFunction(
      () => document.querySelector('#notice')?.textContent === 'Import cancelled.',
    );
    await waitIdle();
    expect(await page.locator('.record').count()).toBe(1);
    expect(f.owned.size).toBe(1);
    await page.locator('#delete').click();
    await page.locator('#confirmation button[value="cancel"]').click();
    expect(await page.locator('.record').count()).toBe(1);
    await page.locator('#delete').click();
    await page.locator('button[value="delete"]').click();
    await page.locator('#empty').waitFor({ state: 'visible' });
    expect(f.owned.size).toBe(0);
    expect(errors).toEqual([]);
    await writeFile(
      path.join(output, 'summary.json'),
      JSON.stringify(
        {
          passed: true,
          scenarios: [
            'import',
            'duplicate',
            'play',
            'seek',
            'restart',
            'corrupt',
            'unavailable-library',
            'interrupted-import-recovery',
            'cancel',
            'delete-confirmation',
            'delete',
          ],
          screenshots: 21,
          locales: Object.keys(translations),
          themes: ['light', 'dark'],
          widths: [1280, 520],
          notCovered: [
            'Electron integration',
            'host zh-TW context (mapped to en)',
            'actual media ledger',
            'Windows/Linux runtime',
            'non-WAV codecs',
          ],
          browser: browser.version(),
          platform: process.platform,
        },
        null,
        2,
      ),
    );
  } finally {
    await browser.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await f.close();
  }
});
