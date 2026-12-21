import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createAnthropicCompatProxy, controlRequestSize, countInlineRequestImages, type OversizedRequestRecovery } from './index.js';
import { closeTestConnections, fetchOverTestConnections as fetch, listenOnAvailableLoopbackPort } from './test-loopback-server.js';

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
  await closeTestConnections();
  vi.unstubAllEnvs();
});

it('limits a GPT image batch before its first upstream request', async () => {
  const requests: number[] = [];
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(countInlineRequestImages(Buffer.concat(chunks), 'responses'));
    res.end('ok');
  });
  const port = await listenOnAvailableLoopbackPort(upstream);
  cleanup.push(() => new Promise(resolve => upstream.close(() => resolve())));
  const preserve = vi.fn(async () => '/tmp/kept.png');
  const controlImages: NonNullable<NonNullable<ReturnType<OversizedRequestRecovery>>['controlImages']> =
    (body, format, policy) => controlRequestSize(body, format, policy, preserve);
  const proxy = await createAnthropicCompatProxy({
    upstream: `http://127.0.0.1:${port}`,
    oversizedRequestRecovery: () => Object.assign(async () => null, { imageBudgetScope: 'scope', controlImages }),
  });
  cleanup.push(() => proxy.dispose());
  const response = await fetch(`${proxy.url}/v1/responses`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'gpt-test', input: [{ role: 'user',
      content: Array.from({ length: 51 }, () => ({
        type: 'input_image', image_url: `data:image/png;base64,${Buffer.alloc(64).toString('base64')}`,
      })),
    }] }),
  });
  expect(await response.text()).toBe('ok');
  expect(requests).toEqual([22]);
  expect(preserve).toHaveBeenCalledTimes(29);
});

it.each([
  { status: 413, native: false }, { status: 400, native: false }, { status: 422, native: false },
  { status: 413, native: true }, { status: 400, native: true }, { status: 422, native: true },
])('adapts to upstream size rejection $status only after a successful retry (explicit controller $native)', async ({ status, native }) => {
  const original = Buffer.alloc(2_000, 9);
  const raw = JSON.stringify({ model: 'deepseek-test', messages: [{ role: 'user',
    content: Array.from({ length: 12 }, () => ({
      type: 'image_url', image_url: { url: `data:image/png;base64,${original.toString('base64')}` },
    })),
  }] });
  const requests: number[] = [];
  const retainedImages = status === 413 ? 6 : 7;
  let accept = false;
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const images = countInlineRequestImages(Buffer.concat(chunks), 'chat');
    requests.push(images);
    if (accept && images <= retainedImages) {
      res.end('ok');
    } else {
      res.writeHead(status);
      res.end(status === 413 ? 'request size 20 kb' : 'image count 12 exceeds limit 7 per request');
    }
  });
  const port = await listenOnAvailableLoopbackPort(upstream);
  cleanup.push(() => new Promise(resolve => upstream.close(() => resolve())));
  const preserve = vi.fn(async (bytes: Buffer) => {
    expect(bytes).toEqual(original);
    return '/tmp/owner-image.png';
  });
  const controlImages: NonNullable<NonNullable<ReturnType<OversizedRequestRecovery>>['controlImages']> =
    (body, format, policy) => controlRequestSize(body, format, policy, preserve);
  const proxy = await createAnthropicCompatProxy({
    upstream: `http://127.0.0.1:${port}`,
    oversizedRequestRecovery: ctx => ctx.headers['x-test-owner'] ? Object.assign(async () => null, {
      imageBudgetScope: ctx.headers['x-test-owner'],
      controlImages: native ? undefined : controlImages,
    }) : null,
    requestSizeController: native ? {
      format: ctx => ctx.headers['x-test-owner'] ? 'chat' : null,
      control: controlImages,
    } : undefined,
  });
  cleanup.push(() => proxy.dispose());
  const send = async (owner?: string) => {
    const response = await fetch(`${proxy.url}/v1/chat/completions`, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(owner ? { 'x-test-owner': owner } : {}) }, body: raw,
    });
    await response.text();
    return response.status;
  };
  expect(await send('owner-one')).toBe(status);
  expect(requests.splice(0)).toEqual([12, retainedImages]);
  accept = true;
  expect(await send('owner-one')).toBe(200);
  expect(requests.splice(0)).toEqual([12, retainedImages]);
  expect(await send('owner-one')).toBe(200);
  expect(requests.splice(0)).toEqual([retainedImages]);
  expect(await send('owner-two')).toBe(200);
  expect(requests.splice(0)).toEqual([12, retainedImages]);
  expect(await send()).toBe(status);
  expect(requests).toEqual([12]);
  expect(preserve).toHaveBeenCalled();
});

it('recovers a 413 status whose upstream body never ends', async () => {
  const upstreamCalls = vi.fn();
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    upstreamCalls();
    if (body.length < 1_000) {
      res.end('ok');
      return;
    }
    res.writeHead(413);
    res.flushHeaders();
  });
  const port = await listenOnAvailableLoopbackPort(upstream);
  cleanup.push(() => new Promise(resolve => upstream.close(() => resolve())));
  const controlImages: NonNullable<NonNullable<ReturnType<OversizedRequestRecovery>>['controlImages']> =
    (body, format, policy) => controlRequestSize(body, format, policy, async () => '/tmp/kept.png');
  const proxy = await createAnthropicCompatProxy({
    upstream: `http://127.0.0.1:${port}`,
    oversizedRequestRecovery: () => Object.assign(async () => null, { imageBudgetScope: 'scope', controlImages }),
  });
  cleanup.push(() => proxy.dispose());
  const response = await fetch(`${proxy.url}/v1/chat/completions`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(2_000),
    body: JSON.stringify({ messages: [{ role: 'user', content: [{
      type: 'image_url', image_url: { url: `data:image/png;base64,${Buffer.alloc(8_000).toString('base64')}` },
    }] }] }),
  });
  expect(await response.text()).toBe('ok');
  expect(response.status).toBe(200);
  expect(upstreamCalls).toHaveBeenCalledTimes(2);
});

it('保留历史分析文字和最新图片，能从被移出的媒体引用读取相同字节', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'olume-history-'));
  cleanup.push(() => rm(directory, { recursive: true, force: true }));
  const bytes = (index: number) => Buffer.alloc(1024, index);
  const image = (index: number) => ({ type: 'input_image', image_url: `data:image/png;base64,${bytes(index).toString('base64')}` });
  const history = { role: 'assistant', content: '前一次巡检发现水泵渗漏。' };
  const serialized = JSON.stringify({ model: 'gpt-test', input: [
    { role: 'user', content: Array.from({ length: 50 }, (_, i) => image(i)) },
    history,
    { role: 'user', content: [image(50)] },
  ] });
  const preserve = async (data: Buffer, _mimeType: string, index: number) => {
    const location = join(directory, `${index}.png`);
    await writeFile(location, data, { flag: 'wx' });
    return location;
  };
  const received: Buffer[] = [];
  const upstream = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push(Buffer.concat(chunks));
    res.end('ok');
  });
  const port = await listenOnAvailableLoopbackPort(upstream);
  cleanup.push(() => new Promise(resolve => upstream.close(() => resolve())));
  const controlImages: NonNullable<NonNullable<ReturnType<OversizedRequestRecovery>>['controlImages']> =
    (body, format, policy) => controlRequestSize(body, format, policy, preserve);
  const proxy = await createAnthropicCompatProxy({
    upstream: `http://127.0.0.1:${port}`,
    oversizedRequestRecovery: () => Object.assign(async () => null, { imageBudgetScope: 'session', controlImages }),
  });
  cleanup.push(() => proxy.dispose());
  const send = async () => {
    const res = await fetch(`${proxy.url}/v1/responses`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: serialized,
    });
    expect(await res.text()).toBe('ok');
  };
  await send();
  const { input } = JSON.parse(received[0].toString());
  expect(input[1]).toEqual(history);
  expect(input[2].content).toEqual([image(50)]);
  expect(countInlineRequestImages(received[0], 'responses')).toBe(22);
  for (let i = 0; i < 29; i++) {
    const location = join(directory, `${i}.png`);
    expect(input[0].content[i].text).toContain(JSON.stringify(location));
    expect(await readFile(location)).toEqual(bytes(i));
  }
  vi.stubEnv('OLUME_REQUEST_SIZE_CONTROL_DISABLE', '1');
  await send();
  expect(countInlineRequestImages(received[1], 'responses')).toBe(51);
});
