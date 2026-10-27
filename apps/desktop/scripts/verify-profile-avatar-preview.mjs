import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { transform } from 'esbuild';
import { chromium } from 'playwright-core';
import { buildPage } from './ui-page/build.mjs';
import { loadPages } from './ui-page/registry.mjs';
import { origin, pageResponse } from './ui-page/run.mjs';

// 通用预览器有独立的离线 CSP；此检查加载生产策略函数，验证真实资料组件的 loopback 图片。
// 只替换日志 I/O，策略代码、组件和图片均来自源码。所有 HTTP 请求由内存路由接管。
const source = await readFile(new URL('../src/main/security/csp.ts', import.meta.url), 'utf8');
const { code } = await transform(
  source.replace(
    "import { createLogger } from '../logger.js';",
    'const createLogger = () => ({ warn() {} });',
  ),
  { loader: 'ts', format: 'esm' },
);
const { buildContentSecurityPolicy } = await import(
  `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`
);
const policy = buildContentSecurityPolicy({ isDev: false, devServerOrigin: null });
const definition = (await loadPages())['cloud-service-availability'];
const bundle = await buildPage(definition);
const imageUrl = 'http://127.0.0.1:49157/assets/avatars/notionists-aria.png';
const png = await readFile(
  new URL('../resources/olume-avatars/notionists-aria.png', import.meta.url),
);
const output = new URL('../../../.codex-audit/avatar-loopback-preview/', import.meta.url);
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true });
try {
  for (const theme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: definition.viewport });
    const unexpected = [];
    let imageRequests = 0;
    const state = {
      page: definition.name,
      case: 'profile-loopback',
      theme,
      locale: 'zh-CN',
      platform: 'darwin',
      viewport: definition.viewport,
      data: {},
    };
    await context.route('**/*', async (route) => {
      const url = route.request().url();
      if (url === imageUrl) {
        imageRequests++;
        return route.fulfill({ contentType: 'image/png', body: png });
      }
      const response = pageResponse(url, bundle, state);
      if (response) {
        if (response.contentType === 'text/html')
          response.headers = { 'Content-Security-Policy': policy };
        return route.fulfill(response);
      }
      unexpected.push(url);
      await route.abort();
    });
    const page = await context.newPage();
    const violations = [];
    page.on('console', (message) => {
      if (message.type() === 'error' && message.text().includes('Content Security Policy'))
        violations.push(message.text());
    });
    await page.goto(origin);
    await page.waitForFunction(() => window.__uiPage?.ready);
    await page.getByRole('button', { name: 'Open profile' }).click();
    await page.waitForFunction(
      () => document.querySelector('img[alt="Fixture"]')?.naturalWidth === 256,
    );
    assert.equal(await page.getByRole('img', { name: 'Fixture' }).getAttribute('src'), imageUrl);
    assert.equal(imageRequests, 1);
    assert.deepEqual(unexpected, []);
    assert.deepEqual(violations, []);
    await page.evaluate(async () => {
      await Promise.all(
        document
          .getAnimations()
          .filter((animation) => animation.effect?.getComputedTiming().iterations !== Infinity)
          .map((animation) => animation.finished.catch(() => {})),
      );
    });
    await page.screenshot({ path: fileURLToPath(new URL(`${theme}.png`, output)) });
    await context.close();
    console.log(`${theme}: 生产 CSP 下的 HTTP loopback 头像加载通过（内存 PNG 响应）`);
  }
} finally {
  await browser.close();
}
