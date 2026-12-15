import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { readFile, mkdir, writeFile, stat, truncate } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import sharp from 'sharp';
import { gate, wav } from '../.tests/fixture';
import { asrFixture, asrConfig, fakeToken } from '../.tests/asr-fixture';
import { translations } from '../locale.js';
import { MAX_BYTES } from '../audio.js';
import { createPcmWavHeader } from '../../../apps/desktop/src/main/meeting-recording/wav';
import '../../../apps/desktop/src/renderer/themes/colors';
import { colorRegistry } from '../../../apps/desktop/src/renderer/themes/color-registry';

// 真实插件页面、逻辑页和 BroadcastChannel；仅替换宿主桥、媒体仓与协议。
// 运行临时 Chromium，不启动 OLUME/Electron，不读取真实用户文件或录音。
it('真实面板导入、播放、恢复、取消、删除；五语 × 双主题 × 双尺寸', async () => {
  const f = await asrFixture();
  const send = f.host.send;
  let libraryReads = 0;
  let recordedAudio: string | undefined;
  let captureStatus: 'idle' | 'waiting' | 'ready' | undefined;
  let legacyHost = true;
  f.host.send = async (request) => {
    if (request.kind === 'oneshot_text') {
      return { ok: true, model: 'synthetic-oneshot', text: JSON.stringify({
        overview: 'A：确认今日进度', actionItems: [{ text: '复核结果', assignee: 'A' }],
      }) };
    }
    if (request.kind === 'meeting_recording') {
      if (legacyHost) return { ok: false, message: '未知的代办类型' };
      if (captureStatus === undefined) return { ok: false, errorCode: 'PERMISSION_DENIED' };
      if (request.action === 'open' && captureStatus === 'idle') captureStatus = 'waiting';
      if (request.action === 'ack') captureStatus = 'idle';
      return {
        ok: true, kind: 'meeting_recording', id: 'synthetic-recording', state: captureStatus,
        ...(request.action === 'take' ? { data: recordedAudio, name: 'Synthetic meeting.webm', duration: 1 } : {}),
      };
    }
    return send(request);
  };
  const root = path.resolve('plugins/olume-meetings');
  const output = path.resolve('.codex-audit/meeting-asr-candidate');
  await mkdir(output, { recursive: true });
  let locale = 'en';
  let theme: 'light' | 'dark' = 'light';
  const errors: string[] = [];
  let config: Record<string, unknown> = { ...asrConfig, model: 'initial-model' };
  let connected = false;
  let settingsGate: ReturnType<typeof gate> | undefined;
  let initialKv: ReturnType<typeof gate> | undefined = gate();
  let disconnectGate: ReturnType<typeof gate> | undefined;
  const settingsWrites = { save: 0, disconnect: 0, kv: 0 };
  f.asr.token = false;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      if (/^\/library\/meeting-audio\/[0-9a-f]{8}\/[0-9a-f]{56}\.wav$/.test(url.pathname)) {
        const file = path.join(f.libraryRoot, url.pathname.slice('/library/'.length));
        const { size } = await stat(file);
        const match = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        const start = Number(match?.[1] ?? 0);
        const end = Math.min(size - 1, match?.[2] ? Number(match[2]) : size - 1);
        libraryReads++;
        res.writeHead(match ? 206 : 200, {
          'Content-Type': 'audio/wav', 'Accept-Ranges': 'bytes', 'Content-Length': end - start + 1,
          ...(match ? { 'Content-Range': `bytes ${start}-${end}/${size}` } : {}),
        });
        createReadStream(file, { start, end }).pipe(res);
        return;
      }
      if (url.pathname === '/secrets' || url.pathname === '/secrets/volc_api_key') {
        if (req.method === 'PUT' && url.pathname.endsWith('/volc_api_key')) {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const submitted = JSON.parse(Buffer.concat(chunks).toString());
          f.volcSecrets.set('volc_api_key', submitted.value);
          res.writeHead(204).end();
        } else {
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify([{ key: 'volc_api_key', saved: f.volcSecrets.has('volc_api_key') }]));
        }
        return;
      }
      if (url.pathname === '/kv' || url.pathname.startsWith('/connections')) {
        res.setHeader('content-type', 'application/json');
        if (req.method === 'PUT' || req.method === 'POST') {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const value = JSON.parse(Buffer.concat(chunks).toString());
          if (url.pathname === '/kv') {
            settingsWrites.kv++;
            expect(JSON.stringify(value)).not.toContain(fakeToken);
            config = value;
          } else {
            settingsWrites.save++;
            expect(value).toMatchObject({ host: 'asr.example.invalid', token: fakeToken });
            await settingsGate?.block();
            connected = true;
            f.asr.token = true;
          }
          res.end(JSON.stringify({ ok: true }));
        } else if (req.method === 'DELETE') {
          settingsWrites.disconnect++;
          await disconnectGate?.block();
          connected = false;
          f.asr.token = false;
          res.writeHead(204).end();
        } else {
          if (url.pathname === '/kv') await initialKv?.block();
          res.end(
            JSON.stringify(
              url.pathname === '/kv'
                ? config
                : [
                    {
                      key: 'asr',
                      connections: connected
                        ? [{ id: 'synthetic', host: 'asr.example.invalid' }]
                        : [],
                    },
                  ],
            ),
          );
        }
        return;
      }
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
  const browser = await chromium.launch({ headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 } });
  const track = (page: Page) => page.on('pageerror', (error) => errors.push(error.message));
  let brain = await context.newPage();
  track(brain);
  const page = await context.newPage();
  track(page);
  page.setDefaultTimeout(10_000);
  const input = { name: 'Weekly planning.wav', mimeType: 'audio/wav', buffer: Buffer.from(wav()) };
  const waitIdle = () =>
    page.waitForFunction(() => !(document.querySelector('#choose') as HTMLButtonElement).disabled);
  try {
    await brain.goto(origin + '/__boot__');
    locale = 'zh-CN';
    await page.goto(origin + '/main-view.html');
    await page.locator('#notice').filter({ hasText: translations['zh-CN'].desktopUpdateRequired }).waitFor();
    expect(await page.locator('#empty').isVisible()).toBe(false);
    legacyHost = false;
    locale = 'en';
    await page.locator('#refresh').click();
    await page.locator('#empty').waitFor({ state: 'visible' });
    expect(await page.locator('#notice').isVisible()).toBe(false);
    await initialKv.entered;
    expect(await page.locator('input[name="model"]').isDisabled()).toBe(true);
    await page.evaluate(async () => {
      const form = document.querySelector('form.asr-settings') as HTMLFormElement;
      await form.onsubmit?.(new SubmitEvent('submit', { cancelable: true }));
    });
    locale = 'zh-CN';
    await page.locator('#refresh').click();
    await waitIdle();
    expect(await page.locator('input[name="model"]').isDisabled()).toBe(true);
    expect(settingsWrites).toEqual({ save: 0, disconnect: 0, kv: 0 });
    initialKv.release();
    initialKv = undefined;
    await page.waitForFunction(
      () => !document.querySelector<HTMLInputElement>('input[name="model"]')?.disabled,
    );
    expect(await page.locator('input[name="model"]').inputValue()).toBe('initial-model');
    await page.locator('.configuration summary').click();
    await page.locator('input[name="model"]').fill('user-draft');
    locale = 'en';
    await page.locator('#refresh').click();
    await waitIdle();
    expect(await page.locator('input[name="model"]').inputValue()).toBe('user-draft');
    await page.locator('.configuration summary').click();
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
    await page.getByRole('heading', { name: 'Product review', exact: true }).waitFor();
    await page.waitForFunction(
      () => (document.querySelector('audio') as HTMLAudioElement).duration === 1,
    );

    await page.locator('.configuration summary').click();
    await page.locator('input[name="endpoint"]').fill(asrConfig.endpoint);
    await page.locator('input[name="model"]').fill(asrConfig.model);
    await page.locator('input[name="token"]').fill(fakeToken);
    await page.locator('.asr-settings button[type="submit"]').click();
    await page.waitForFunction(
      () => document.querySelector('.settings-status')?.textContent === 'Settings saved.',
    );
    expect(await page.locator('input[name="token"]').inputValue()).toBe('');
    expect(f.fetchImpl).not.toHaveBeenCalled();
    settingsGate = gate();
    await page.locator('input[name="token"]').fill(fakeToken);
    await page.locator('.asr-settings button[type="submit"]').click();
    await settingsGate.entered;
    expect(await page.locator('.disconnect').isDisabled()).toBe(true);
    expect(await page.locator('.asr-settings button[type="submit"]').isDisabled()).toBe(true);
    const beforeBlockedSave = { ...settingsWrites };
    locale = 'zh-CN';
    await page.locator('#refresh').click();
    await waitIdle();
    expect(await page.locator('.disconnect').isDisabled()).toBe(true);
    expect(await page.locator('.settings-status').textContent()).toBe(translations['zh-CN'].asrSaving);
    await page.evaluate(async () => {
      const button = document.querySelector('.disconnect') as HTMLButtonElement;
      const form = document.querySelector('form.asr-settings') as HTMLFormElement;
      await button.onclick?.(new MouseEvent('click'));
      await form.onsubmit?.(new SubmitEvent('submit', { cancelable: true }));
    });
    expect(settingsWrites).toEqual(beforeBlockedSave);
    settingsGate.release();
    await page.waitForFunction(
      (expected) => document.querySelector('.settings-status')?.textContent === expected,
      translations['zh-CN'].asrConfigSaved,
    );
    settingsGate = undefined;
    disconnectGate = gate();
    await page.locator('.disconnect').click();
    await disconnectGate.entered;
    const beforeBlockedDisconnect = { ...settingsWrites };
    locale = 'en';
    await page.locator('#refresh').click();
    await waitIdle();
    expect(await page.locator('.asr-settings button[type="submit"]').isDisabled()).toBe(true);
    await page.evaluate(async () => {
      const button = document.querySelector('.disconnect') as HTMLButtonElement;
      const form = document.querySelector('form.asr-settings') as HTMLFormElement;
      await form.onsubmit?.(new SubmitEvent('submit', { cancelable: true }));
      await button.onclick?.(new MouseEvent('click'));
    });
    expect(settingsWrites).toEqual(beforeBlockedDisconnect);
    disconnectGate.release();
    disconnectGate = undefined;
    await page.waitForFunction(
      (expected) => document.querySelector('.settings-status')?.textContent === expected,
      translations.en.asrNotConnected,
    );
    expect(connected).toBe(false);
    expect(await page.locator('.disconnect').isDisabled()).toBe(true);
    await page.locator('input[name="token"]').fill(fakeToken);
    await page.locator('.asr-settings button[type="submit"]').click();
    await page.waitForFunction(
      (expected) => document.querySelector('.settings-status')?.textContent === expected,
      translations.en.asrConfigSaved,
    );
    await page.screenshot({ path: path.join(output, 'settings.png'), fullPage: true });
    // 国内系统在插件宿主暂未返回语言时保持中文。独立设置也使用同一份文案。
    const chinese = await browser.newContext({ locale: 'zh-CN' });
    try {
      const settingsPage = await chinese.newPage();
      settingsPage.setDefaultTimeout(6000);
      track(settingsPage);
      await settingsPage.route('**/app-context', (route) => route.fulfill({ status: 503 }));
      await settingsPage.goto(origin + '/settings.html');
      expect(await settingsPage.locator('[data-text=asrProvider]').textContent()).toBe('转写服务');
      await settingsPage.locator('select[name=provider]').selectOption('doubao');
      await settingsPage.locator('select[name=authMode]').selectOption('legacy');
      expect(await settingsPage.title()).toBe('转写设置');
      expect(await settingsPage.getByLabel('应用 ID', { exact: true }).isVisible()).toBe(true);
      expect(await settingsPage.getByLabel('访问令牌', { exact: true }).isVisible()).toBe(true);
      const providerControl = settingsPage.locator('select[name=provider]');
      const credentialsControl = settingsPage.getByLabel('应用 ID', { exact: true });
      expect((await providerControl.boundingBox())?.height).toBe((await credentialsControl.boundingBox())?.height);
      const autoTranscribeBox = await settingsPage.getByRole('checkbox', { name: '录音结束后自动转写' }).boundingBox();
      expect(autoTranscribeBox?.height).toBeLessThan(32);

      await settingsPage.screenshot({ path: path.join(output, 'settings-zh-CN.png'), fullPage: true });
      await settingsPage.unroute('**/app-context');
      await settingsPage.reload();
      await settingsPage.getByText('Provider', { exact: true }).waitFor();
      expect(await settingsPage.title()).toBe('Transcription settings');
    } finally {
      await chinese.close();
    }

    const settingsPage = await context.newPage();
    track(settingsPage);
    await settingsPage.goto(origin + '/settings.html');
    await settingsPage.getByText('Provider', { exact: true }).waitFor();
    const modelDraft = settingsPage.locator('input[name="model"]');
    await modelDraft.fill('unsaved-model');
    locale = 'zh-CN';
    await brain.evaluate(() => {
      const host = window as Window & { notifyHost: (event: { type: string }) => void };
      host.notifyHost({ type: 'host-context-changed' });
    });
    await settingsPage.getByText('转写服务', { exact: true }).waitFor();
    expect(await settingsPage.title()).toBe('转写设置');
    expect(await modelDraft.inputValue()).toBe('unsaved-model');
    locale = 'en';
    await settingsPage.evaluate(() => window.dispatchEvent(new Event('focus')));
    await settingsPage.getByText('Provider', { exact: true }).waitFor();
    expect(await modelDraft.inputValue()).toBe('unsaved-model');
    await settingsPage.close();
    await page.locator('#refresh').click();
    await waitIdle();

    await page.locator('.configuration summary').click();
    await page.locator('#transcribe').click();
    await page.locator('.transcript-segment button').first().waitFor();
    await page.locator('.transcript-segment button').first().click();
    expect(
      await page.locator('audio').evaluate((audio: HTMLAudioElement) => audio.currentTime),
    ).toBeCloseTo(0.125, 3);
    expect(await page.locator('#transcript-content').textContent()).toContain('合成转写结果');
    await page.locator('#generate-summary').click();
    await page.getByText('A：确认今日进度', { exact: true }).waitFor();
    await page.locator('.transcript-segment').getByRole('button', { name: 'A', exact: true }).click();
    await page.locator('#speaker-name').fill('周文');
    await page.locator('#speaker-dialog button[value="save"]').click();
    await page.getByText('周文：确认今日进度', { exact: true }).waitFor();
    await page.locator('#summary-content input[type="checkbox"]').check();
    await waitIdle();
    await page.locator('#refresh').click();
    await waitIdle();
    expect(await page.locator('#summary-content input[type="checkbox"]').isChecked()).toBe(true);
    f.asr.hold = true;
    await page.locator('#transcribe').click();
    await page.locator('#cancel-transcription').waitFor({ state: 'visible' });
    await page.waitForFunction(
      () => !document.querySelector<HTMLButtonElement>('#cancel-transcription')?.disabled,
    );
    await page.locator('#cancel-transcription').click();
    await page.waitForFunction(() =>
      document.querySelector('#transcription-state')?.textContent?.includes('Request stopped.'),
    );
    expect(f.asr.aborted).toBe(1);
    expect(await page.locator('#transcript-content').textContent()).toContain('合成转写结果');
    await page.screenshot({ path: path.join(output, 'cancelled.png'), fullPage: true });
    f.asr.hold = false;
    f.asr.status = 401;
    await page.locator('#transcribe').click();
    await page.waitForFunction(
      (expected) => document.querySelector('#transcription-error')?.textContent === expected,
      translations.en.asrAuthRejected,
    );
    await page.screenshot({ path: path.join(output, 'auth-error.png'), fullPage: true });
    f.asr.status = 200;
    f.asr.body = { text: 'Plain transcript without invented timestamps.' };
    await page.locator('#transcribe').click();
    await page.waitForFunction(() =>
      document.querySelector('#transcript-content')?.textContent?.includes('Plain transcript'),
    );
    expect(await page.locator('.transcript-segment').count()).toBe(0);
    await page.screenshot({ path: path.join(output, 'plain-text.png'), fullPage: true });
    f.asr.body = {
      text: '合成转写结果',
      segments: [{ start: 0.125, end: 0.875, text: '合成转写结果', speaker: 'A' }],
    };
    await page.locator('#transcribe').click();
    await page.locator('.transcript-segment button').first().waitFor();
    const asrCalls = f.fetchImpl.mock.calls.length;
    await brain.close();
    await f.slot.disposeAll();
    brain = await context.newPage();
    track(brain);
    await brain.goto(origin + '/__boot__');
    await page.reload();
    await page.locator('.record').click();
    await page.locator('.transcript-segment button').first().waitFor();
    expect(f.fetchImpl).toHaveBeenCalledTimes(asrCalls);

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
    await page.waitForFunction(() =>
      document.querySelector('#record-state')?.textContent?.includes('Import interrupted'),
    );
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
    await waitIdle();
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
    await Promise.race([
      held.entered,
      wait(8_000, undefined, { ref: false }).then(async () => {
        throw new Error(`Expected the cancellable import to reach the deposit. Notice: ${await page.locator('#notice').textContent()}`);
      }),
    ]);
    await page.locator('#cancel').click();
    // 等真正的取消请求送达逻辑页，再让在途寄存完成，避免用时间猜测。
    await brain.waitForFunction(() => document.body.dataset.cancelAck === 'true', undefined, { timeout: 8000 });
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

    // A real Chromium MediaRecorder records a generated tone without opening a microphone.
    captureStatus = 'idle';
    await page.reload();
    await page.locator('details.configuration > summary').click();
    await page.locator('input[name="auto-transcribe"]').check();
    await page.locator('input[name="auto-notes"]').check();
    await page.locator('#asr-settings button[type="submit"]').click();
    await page.waitForFunction(() => !(document.querySelector('input[name="auto-notes"]') as HTMLInputElement).disabled);
    expect(config.meetingDelivery).toMatchObject({
      autoTranscribe: true, summary: { autoGenerate: true },
    });
    await page.locator('details.configuration > summary').click();
    const fileAsrBeforeRecording = f.fetchImpl.mock.calls.length;
    await page.locator('#record').click();
    await page.locator('#recording-status').waitFor();
    expect(captureStatus).toBe('waiting');
    recordedAudio = await page.evaluate(async () => {
      const context = new AudioContext();
      const out = context.createMediaStreamDestination();
      const oscillator = context.createOscillator();
      oscillator.connect(out);
      oscillator.start();
      await context.resume();
      const recorder = new MediaRecorder(out.stream, { mimeType: 'audio/webm;codecs=opus' });
      const blob = await new Promise<Blob>((resolve) => {
        recorder.ondataavailable = (event) => resolve(event.data);
        recorder.start();
        window.setTimeout(() => recorder.stop(), 1_000);
      });
      oscillator.stop();
      await context.close();
      return btoa(String.fromCharCode(...new Uint8Array(await blob.arrayBuffer())));
    });
    captureStatus = 'ready';
    f.asr.ext = '.webm';
    f.asr.mime = 'video/webm';
    f.asr.body = { text: '录音转写', segments: [{ text: '录音转写', start: 0.2, end: 0.9, speaker: 'A' }] };
    f.control.beforeDeposit = async () => {};
    await page.locator('.record').filter({ hasText: 'Synthetic meeting' }).waitFor();
    await waitIdle();
    await page.waitForFunction(() => (document.querySelector('audio') as HTMLAudioElement).readyState >= 1);
    expect(captureStatus).toBe('idle');
    await page.getByText('复核结果').waitFor();
    expect(f.fetchImpl.mock.calls.length).toBe(fileAsrBeforeRecording + 1);
    await page.locator('.transcript-segment button').first().click();
    await page.waitForFunction(() => {
      const audio = document.querySelector('audio') as HTMLAudioElement;
      return !audio.seeking && Math.abs(audio.currentTime - 0.2) < 0.06;
    });
    await page.screenshot({ path: path.join(output, 'recorded-meeting.png'), fullPage: true });
    const old = path.join(f.root, 'selected-meetings');
    await mkdir(path.join(old, 'with-notes'), { recursive: true });
    await mkdir(path.join(old, 'with-audio'));
    await mkdir(path.join(old, 'with-large-audio'));
    await writeFile(path.join(old, 'index.json'), JSON.stringify({
      version: 1, meetings: [{ id: 'with-notes' }, { id: 'with-audio' }, { id: 'with-large-audio' }],
    }));
    for (const id of ['with-notes', 'with-audio', 'with-large-audio']) {
      await writeFile(path.join(old, id, 'meeting.json'), JSON.stringify({
        id, title: id === 'with-notes' ? '旧版纪要' : id === 'with-large-audio' ? '旧版长录音' : '旧版录音',
        createdAt: 1720000000000, durationMs: 3000,
        transcript: [{ text: '保留的历史记录', startMs: 0, speakerId: 'E' }],
        speakerNames: { E: '王工' },
        ...(id === 'with-notes' ? {} : { recordingFileName: 'recording.wav' }),
      }));
    }
    await writeFile(path.join(old, 'with-audio', 'recording.wav'), Buffer.from(wav(3)));
    const largeOld = path.join(old, 'with-large-audio', 'recording.wav');
    await writeFile(largeOld, createPcmWavHeader(MAX_BYTES + 1024 - 44));
    await truncate(largeOld, MAX_BYTES + 1024);
    await page.locator('#legacy-folder').setInputFiles(old);
    await page.locator('#notice').filter({ hasText: 'Imported 3' }).waitFor();
    expect(f.fetchImpl.mock.calls.length).toBe(fileAsrBeforeRecording + 1);
    await page.locator('.record').filter({ hasText: '旧版长录音' }).click();
    await page.waitForFunction(() => {
      const audio = document.querySelector('audio') as HTMLAudioElement;
      return audio.src.includes('/library/') && audio.readyState >= 1;
    });
    await page.getByText('保留的历史记录').waitFor();
    await page.locator('.record').filter({ hasText: '旧版纪要' }).click();
    await page.getByText('保留的历史记录').waitFor();
    await page.locator('#audio').waitFor({ state: 'hidden' });
    await context.grantPermissions(['clipboard-write'], { origin });
    await page.bringToFront();
    await page.locator('#copy-transcript').click();
    await page.locator('#notice').filter({ hasText: 'Transcript copied.' }).waitFor();
    await page.evaluate(() => {
      Object.defineProperty(navigator.clipboard, 'writeText', {
        value: async () => { throw new DOMException('Denied by host', 'NotAllowedError'); },
      });
    });
    await page.locator('#copy-transcript').click();
    await page.locator('#transcript-copy-dialog').waitFor();
    expect(await page.locator('#transcript-copy-text').inputValue()).toBe('[00:00] 王工: 保留的历史记录');
    await page.locator('#transcript-copy-dialog button').click();
    await page.waitForFunction(() =>
      (document.querySelector('#transcript-copy-text') as HTMLTextAreaElement).value === '',
    );
    await page.locator('#search').fill('旧版纪要');
    await page.waitForFunction(() => document.querySelectorAll('.record').length === 1);
    expect(await page.locator('.record').textContent()).toContain('旧版纪要');
    await page.locator('#search').clear();
    await page.waitForFunction(() => document.querySelectorAll('.record').length === 4);
    await page.locator('.record').filter({ hasText: '旧版录音' }).click();
    await page.waitForFunction(() => (document.querySelector('audio') as HTMLAudioElement).readyState >= 1);
    const savedAudio = path.join(f.root, 'exported-meeting.wav');
    f.control.saveTo = savedAudio;
    await page.locator('#save-recording').click();
    await page.locator('#notice').filter({ hasText: 'Recording saved.' }).waitFor();
    expect(await readFile(savedAudio)).toEqual(await readFile(path.join(old, 'with-audio', 'recording.wav')));
    expect((await f.host.library({ op: 'list' })).entries).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ path: expect.stringMatching(/^export-/) })]),
    );
    await page.locator('#legacy-folder').setInputFiles(old);
    await page.locator('#notice').filter({ hasText: 'Already imported 3' }).waitFor();
    expect(await page.locator('.record').count()).toBe(4);
    await page.locator('.record').filter({ hasText: '旧版录音' }).click();
    await page.locator('.configuration summary').click();
    await page.locator('select[name="provider"]').selectOption('doubao');
    const providerKey = 'synthetic-volatile-volc-credential';
    await page.locator('input[name="volc_api_key"]').fill(providerKey);
    await page.locator('input[name="hotwords"]').fill('巡检');
    await page.locator('input[name="diarization"]').check();
    await page.locator('.asr-settings button[type="submit"]').click();
    await page.locator('.settings-status').filter({ hasText: translations.en.asrConfigSaved }).waitFor();
    expect(JSON.stringify(config)).not.toContain(providerKey);
    expect(await page.locator('input[name="volc_api_key"]').inputValue()).toBe('');
    const compatibleCalls = f.fetchImpl.mock.calls.length;
    f.asr.ext = '.wav';
    f.asr.mime = 'audio/wav';
    await page.locator('#transcribe').click();
    await page.getByText('合成火山转写结果', { exact: true }).waitFor();
    expect(f.fetchImpl).toHaveBeenCalledTimes(compatibleCalls);
    expect(f.volcFetch).toHaveBeenCalledTimes(1);
    await page.screenshot({ path: path.join(output, 'volcengine-transcript.png'), fullPage: true });
    const largeFile = path.join(f.root, 'Long recording.wav');
    const bytes = MAX_BYTES + 1024;
    await writeFile(largeFile, createPcmWavHeader(bytes - 44));
    await truncate(largeFile, bytes);
    await page.locator('#file').setInputFiles(largeFile);
    await page.locator('.record').filter({ hasText: 'Long recording' }).waitFor();
    await page.waitForFunction(() => {
      const audio = document.querySelector('audio') as HTMLAudioElement;
      return audio.src.includes('/library/') && audio.readyState >= 1;
    });
    expect(libraryReads).toBeGreaterThan(0);
    expect(await page.locator('#transcribe').isEnabled()).toBe(true);
    await page.locator('#transcribe').click();
    await page.getByText('合成火山转写结果', { exact: true }).waitFor();
    expect(await page.locator('#transcription-state').textContent()).toBe(translations.en.asrCompleted);
    expect(f.volcFetch).toHaveBeenCalledTimes(2);
    await page.locator('audio').evaluate((audio: HTMLAudioElement) => { audio.currentTime = 1000; });
    await page.waitForFunction(() => {
      const audio = document.querySelector('audio') as HTMLAudioElement;
      return !audio.seeking && audio.currentTime === 1000;
    });
    const savedLarge = path.join(f.root, 'export-long.wav');
    f.control.saveTo = savedLarge;
    f.control.clockOffset = 3_100; // Cross the host dialog cooldown without a wall-clock wait.
    await waitIdle();
    await page.locator('#save-recording').click();
    await page.locator('#notice').filter({ hasText: 'Recording saved.' }).waitFor();
    expect((await stat(savedLarge)).size).toBe(bytes);
    await page.waitForFunction(() => {
      const audio = document.querySelector('audio') as HTMLAudioElement;
      return audio.src.includes('/library/') && audio.readyState >= 1;
    });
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
            'media-recorder-webm-archive-transcribe-seek-summary',
            'legacy-folder-import-sound-and-text-only',
            'search-title-copy-transcript-save-original',
            'volcengine-vault-settings-and-transcript',
            '51MiB-file-picker-library-play-and-seek',
          ],
          screenshots: 27,
          transcription: [
            'settings-save-no-ASR',
            'timestamp-seek',
            'abort-HTTP',
            '401-keeps-old-transcript',
            'plain-text-no-timeline',
            'restart-no-resubmit',
          ],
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
          engine: 'chromium',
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
