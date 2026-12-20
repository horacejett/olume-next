import { it, expect } from 'vitest';
import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { readFile, mkdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { chromium, type Page } from 'playwright-core';
import { fixture, wav } from '../.tests/fixture';
import { createService } from '../node/service.cjs';

// 沿用旧候选隔离预览宿主及真实 Library，录音使用 Chromium 测试音源。
// 仅替换远端服务，Worker、旧版采集页、控制器、归档和回放经真实页面。
it('0.0.64 通用桥接下中文工作台可导入、转写、生成纪要、回放和操控浏览器录音', async () => {
  const f = await fixture();
  const send = f.host.send;
  let libraryReads = 0;
  let recordingUrl = '';
  const worker = createService({
    temp: f.root,
    launch: async (url: string) => { recordingUrl = url; },
    recognize: async () => ({ text: '演示转写', segments: [{ text: '演示转写',startMs:0,endMs:900,speaker:'甲' }] }),
  });
  f.host.send = async (request) => request.kind === 'oneshot_text'
    ? { ok: true, model: 'synthetic-oneshot', text: JSON.stringify({
        overview: '确认今日进度', actionItems: [{ text: '复核结果', assignee: '甲' }],
      }) }
    : send(request);
  const root = path.resolve('plugins/olume-meetings');
  const output = path.resolve('.codex-audit/meeting-port-20261217');
  await mkdir(output, { recursive: true });
  const errors: string[] = [];
  let config: Record<string, unknown> = { provider:'compatible', model:'offline', endpoint:'https://asr.invalid/v1',
    format:'verbose_json', recording: {saveAudio: true} };
  const locale = 'en';
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      if (url.pathname === '/favicon.ico') return res.writeHead(204).end();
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
      if (url.pathname === '/secrets') {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify([{ key: 'asr_api_key', saved: false }]));
        return;
      }
      if (url.pathname === '/kv') {
        if (req.method === 'PUT') {
          const bodies: Buffer[] = [];
          for await (const chunk of req) bodies.push(Buffer.from(chunk));
          config = JSON.parse(Buffer.concat(bodies).toString());
        }
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(config));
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
        if (!url.pathname.endsWith('/library') && !['release_media', 'deposit_media', 'oneshot_text'].includes(request.kind))
          throw new Error('不允许依赖专用宿主服务');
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
          window.cindy = {node:{ request: window.fixtureNodeRequest },library:request=>call('library',request),send:request=>call('send',request),onHostMessage:callback=>{window.notifyHost=callback;}};`);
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
      const local = path.resolve(root, '.' + url.pathname);
      if (!local.startsWith(root + path.sep) || url.pathname.includes('/.')) {
        res.writeHead(404).end();
        return;
      }
      let body: string | Buffer = await readFile(local);
      if (local.endsWith('.html')) {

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
  const browser = await chromium.launch({
    headless: true, executablePath: chromium.executablePath(),
    args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, locale: 'en-US' });
  const track = (page: Page) => {
    page.on('pageerror', (error) => errors.push(error.message));
    page.setDefaultTimeout(7_000);
  };
  const brain = await context.newPage();
  track(brain);
  const page = await context.newPage();
  track(page);
  const button = (name: string, target = page) => target.getByRole('button', {name, exact:true}).first();
  const shot = async (name: string, target = page) => {
    expect(await target.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
    await target.screenshot({ path:path.join(output, name + '.png') });
  };
  try {
    await brain.exposeFunction('fixtureNodeRequest', async ({method, params}: {method: string, params: object}) => ({
      ok: true, result: await worker.request(method, params, { asr_api_key: 'offline' }),
    }));
    await brain.goto(origin + '/__boot__');
    await page.goto(origin + '/main-view.html');
    await button('打开录音页').waitFor();
    await shot('01-light');
    await page.setViewportSize({width: 360, height: 760});
    await page.emulateMedia({colorScheme:'dark', reducedMotion:'reduce'});
    await page.waitForFunction(() => document.documentElement.classList.contains('dark'));
    expect(await page.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe('rgb(255, 255, 255)');
    await shot('02-dark-panel');
    await button('会议设置').click();
    await button('转写').click();
    await page.locator('input[name="model"]').waitFor();
    await shot('03-settings');
    await page.locator('select[name="provider"]').selectOption('doubao');
    await expect.poll(() => page.locator('select[name="resourceId"] option').count()).toBe(3);
    await page.locator('select[name="resourceId"]').selectOption('volc.seedasr.auc');
    await button('测试会议转写').waitFor();
    await button('录音').click();
    await page.getByRole('switch', {name:'保存会议录音'}).click();
    await button('继续保留').click();
    await page.locator('[role="alertdialog"]').waitFor({ state:'detached' });
    await page.getByRole('switch', {name:'保存会议录音'}).focus();
    await page.keyboard.press('Escape');
    await page.getByRole('dialog').waitFor({ state:'hidden' });
    await page.setViewportSize({width: 1280, height: 820});
    await page.emulateMedia({colorScheme:'light'});
    const [choice] = await Promise.all([page.waitForEvent('filechooser'), button('上传录音').click()]);
    await choice.setFiles({name:'隔离例会.wav', mimeType:'audio/wav', buffer:Buffer.from(wav(3))});
    await button('导入录音').click();
    await button('播放录音').click();
    await page.waitForFunction(() => (document.querySelector('audio')?.currentTime ?? 0) > 0);
    await button('转写').click();
    await page.getByText('演示转写', {exact:true}).waitFor();
    await button('生成总结').click();
    await page.getByText('确认今日进度').waitFor();
    await shot('04-detail');
    await button('录音').click();
    await page.locator('input[placeholder="会议名称（可选）"]').fill('麦克风验收');
    await button('打开录音页').click();
    await expect.poll(() => recordingUrl).toContain('127.0.0.1');
    const recorder = await context.newPage();
    track(recorder);
    await recorder.goto(recordingUrl);
    await button('开始录音', recorder).click();
    await button('暂停录音', recorder).waitFor();
    await button('暂停录音').waitFor();
    await button('历史会议').click();
    await page.getByRole('status', {name:'会议录音进行中'}).waitFor();
    await button('暂停录音').click();
    await button('继续录音', recorder).waitFor();
    await button('继续录音', recorder).click();
    await button('暂停录音', recorder).waitFor();
    await shot('05-recorder', recorder);
    await button('停止并保存录音', recorder).click();
    await recorder.getByText('录音已保存在本机', {exact:false}).waitFor();
    await page.getByText('麦克风验收', {exact:true}).click();
    await page.waitForFunction(() => document.querySelector('audio')?.src.includes('/library/'));
    await button('播放录音').click();
    await page.waitForFunction(() => (document.querySelector('audio')?.currentTime ?? 0) > 0);
    expect(libraryReads).toBeGreaterThan(0);
    await button('删除').click();
    await button('删除会议').click();
    await page.getByText('隔离例会', {exact:true}).waitFor();
    expect(errors).toEqual([]);
  } catch (error) {
    console.error(errors, await page.locator('body').innerText());
    await page.screenshot({ path:path.join(output, 'failure.png') });
    throw error;
  } finally {
    await browser.close();
    await worker.close();
    server.closeAllConnections();
    server.close();
    await f.close();
  }
});
