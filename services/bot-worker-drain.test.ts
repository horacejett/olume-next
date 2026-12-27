import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { copyFileSync, realpathSync, renameSync } from 'node:fs';
import { connect } from 'node:net';
import path from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createBotWorker } from './bot-worker.ts';
import { key, mockAccountBridge } from './companion-cloud/authorizationTestHarness.ts';
import { readBotWorkCounts } from './companion-cloud/execution-preflight.ts';
import { BOT_SQLITE_FILENAME, migrateBotStorage } from './companion-cloud/storage-migration.ts';
import { cleanups, harness, setup } from './companion-cloud/testHarness.ts';

afterEach(() => vi.useRealTimers());

async function fixture() {
  const bridge = mockAccountBridge();
  const publicBaseUrl = 'http://127.0.0.1:8793';
  const initial = await harness(undefined, {
    ...bridge.options, objects: { publicBaseUrl, allowLoopback: true },
  });
  const { bot, room } = await setup(initial);
  const directory = realpathSync(initial.root);
  await initial.close();
  migrateBotStorage('import', directory);
  const route = '/v1/conversations/' + room;
  const executorId = 'synthetic';
  const claimBody = { operationId: 'claim', executorId, directRoomVersion: 1 };
  const open = async () => {
    const worker = await createBotWorker({
      publicBaseUrl, port: 0, region: 'cn', dataDirectory: directory,
      storageEngine: 'sqlite', isolatedDrain: true, authorization: bridge.options,
    });
    cleanups.push(worker.close);
    const address = worker.server.address();
    if (!address || typeof address === 'string' || !worker.drain) throw Error('演练入口未启动');
    const { control } = worker.drain;
    const status = () => control({ action: 'status' });
    const command = async (action: string, generation?: string) =>
      control({ action, generation: generation ?? (await status()).generation });
    const url = 'http://127.0.0.1:' + address.port;
    const call = async (endpoint: string, body?: object, actor?: string, expected = 200, signal?: AbortSignal) => {
      const response = await fetch(url + endpoint, {
        method: body ? 'POST' : 'GET',
        headers: {
          Connection: 'close', Authorization: 'Bearer one:a', 'Content-Type': 'application/json',
          ...(actor && { 'X-Chat-Actor': actor }),
        },
        body: JSON.stringify(body), signal,
      });
      expect(response.status).toBe(expected);
      return response.json() as Promise<{ execution: { id: string; status: string; epoch: number }; status: string }>;
    };
    const send = () => call(route + '/messages', {
      operationId: randomUUID(), content: [{ type: 'text', text: '隔离演练' }],
    });
    const claim = (expected = 200, signal?: AbortSignal) =>
      call('/v1/executions/claim', claimBody, bot, expected, signal);
    return { control, command, status, worker, call, send, claim, address, url };
  };
  const h = await open();
  expect((await h.command('activate')).status).toBe('serving');
  return { ...h, open, bridge, route, bot, directory, executorId };
}

test('领取等待授权时暂停，晚到的消息只排队。忙时恢复领取，同一操作重试不丢回执', async () => {
  const h = await fixture();
  let paused: string | undefined;
  h.bridge.beforeNextReply(async () => {
    expect(Object.values(readBotWorkCounts(h.directory)).every(n => n === 0)).toBe(true);
    paused = (await h.command('pause')).generation;
    await h.send();
  });
  expect((await h.claim()).execution).toBeNull();
  expect(paused).toBeDefined();
  expect(readBotWorkCounts(h.directory)).toMatchObject({ queued: 1, running: 0 });
  h.bridge.disabled.add(key('one'));
  await h.claim(401);
  h.bridge.disabled.clear();
  expect(await h.command('commit', paused)).toEqual({ status: 'busy', reason: 'work' });
  expect((await h.status()).status).toBe('serving');
  const { execution } = await h.claim();
  expect(execution.status).toBe('running');
  expect((await h.command('pause')).status).toBe('paused');
  expect(await h.claim()).toEqual({ execution });
  const route = h.route + '/executions/' + execution.id;
  const report = (action: string) => h.call(route, {
    operationId: randomUUID(), action, executorId: h.executorId, epoch: execution.epoch,
  }, h.bot);
  expect((await report('heartbeat')).status).toBe('running');
  expect(await h.command('commit')).toEqual({ status: 'busy', reason: 'work' });
  await h.command('pause');
  expect((await report('complete')).status).toBe('succeeded');
  expect((await h.command('commit')).status).toBe('closed');
  expect(h.worker.server.listening).toBe(false);
  migrateBotStorage('check', h.directory);
  const next = await h.open();
  expect((await next.command('commit', paused)).status).toBe('rejected');
  await next.call('/readyz', undefined, undefined, 503);
  await next.call('/v1/me', undefined, undefined, 503);
  expect((await next.command('activate')).status).toBe('serving');
  await next.call('/v1/me');
});

test('未完成请求头、已升级连接和仍有效的对象票据都拒绝提交，不强制断开', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const h = await fixture();
  const blocked = async () => {
    expect((await h.command('pause')).status).toBe('paused');
    expect(await h.command('commit')).toEqual({ status: 'busy', reason: 'traffic' });
  };
  // 客户端 connect 可能早于服务端 accept。明确复现服务端已经收到半个请求头的情形。
  const accepted = once(h.worker.server, 'connection');
  const socket = connect(h.address.port, '127.0.0.1');
  cleanups.push(async () => { socket.destroy(); });
  const [, [serverSocket]] = await Promise.all([once(socket, 'connect'), accepted]);
  const receiving = once(serverSocket, 'data');
  socket.write('GET /v1/me HTTP/1.1\r\n');
  await receiving;
  await blocked();
  expect(socket.destroyed).toBe(false);
  socket.destroy();
  const ws = new WebSocket(h.url.replace('http:', 'ws:') + '/v1/ws');
  cleanups.push(async () => ws.terminate());
  await once(ws, 'open');
  const frame = once(ws, 'message');
  ws.send(JSON.stringify({ type: 'auth', token: 'one:a' }));
  expect(JSON.parse(String((await frame)[0])).heartbeatSeconds).toBe(20);
  await blocked();
  const pong = once(ws, 'pong');
  ws.ping();
  await pong;
  const closed = once(ws, 'close');
  ws.close();
  await closed;
  await h.call(h.route + '/media', {
    operationId: randomUUID(), name: '合成.txt', type: 'text/plain', size: 5,
  });
  await blocked();
  vi.setSystemTime(Date.now() + 301_000);
  await h.command('pause');
  expect((await h.command('commit')).status).toBe('closed');
});

test('请求中途断开但授权桥仍在等待时不可提交，父进程离线或暂停超时均自动恢复', async () => {
  const h = await fixture();
  const controller = new AbortController();
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const waiting = new Promise<void>(resolve => h.bridge.beforeNextReply(() => {
    resolve();
    return blocked;
  }));
  const request = h.claim(200, controller.signal).catch(error => error.name);
  await waiting;
  controller.abort();
  expect(await request).toBe('AbortError');
  await h.command('pause');
  expect(await h.command('commit')).toEqual({ status: 'busy', reason: 'traffic' });
  release();
  const first = await h.command('pause');
  expect(h.worker.drain?.disconnect()).toBe(false);
  expect((await h.status()).status).toBe('serving');
  expect((await h.command('commit', first.generation)).status).toBe('rejected');
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  const second = await h.command('pause');
  vi.advanceTimersByTime(30_000);
  expect((await h.command('commit', second.generation)).status).toBe('rejected');
  expect((await h.status()).status).toBe('serving');
});

test('父进程在提交复核或激活授权期间退出，旧代不得关闭原进程或放行新进程', async () => {
  const h = await fixture();
  const paused = await h.command('pause');
  const committing = h.command('commit', paused.generation);
  expect(h.worker.drain?.disconnect()).toBe(false);
  expect(await committing).toEqual({ status: 'rejected' });
  await h.call('/v1/me');
  await h.worker.close();

  const next = await h.open();
  const held = await next.status();
  let resolveCheck!: () => void;
  const gate = new Promise<void>(resolve => { resolveCheck = resolve; });
  const check = vi.spyOn(h.bridge.options, 'check').mockReturnValueOnce(gate);
  const activating = next.command('activate', held.generation);
  expect(check).toHaveBeenCalledOnce();
  expect(next.worker.drain?.disconnect()).toBe(true);
  resolveCheck();
  expect(await activating).toEqual({ status: 'rejected' });
  expect((await next.status()).status).toBe('closing');
  await next.call('/readyz', undefined, undefined, 503);
  await next.call('/v1/me', undefined, undefined, 503);
});

test('旧确认、重复控制和换库均不放行，撤销后仍可服务', async () => {
  const h = await fixture();
  expect((await h.control({ action: 'pause', extra: true })).status).toBe('rejected');
  const first = await h.command('pause');
  expect((await h.command('pause')).status).toBe('rejected');
  expect((await h.command('resume')).status).toBe('serving');
  await h.command('pause');
  expect((await h.command('commit', first.generation)).status).toBe('rejected');
  const file = path.join(h.directory, BOT_SQLITE_FILENAME);
  renameSync(file, file + '.original');
  try {
    copyFileSync(file + '.original', file);
    expect(await h.command('commit')).toEqual({ status: 'busy', reason: 'unavailable' });
  } finally { renameSync(file + '.original', file); }
  expect((await h.status()).status).toBe('serving');
  await h.call('/v1/me');
});
