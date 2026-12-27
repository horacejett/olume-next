// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。移植 server.mjs 本机健康与停止路由、web-auth.mjs 回环校验。无浏览器、凭据服务和远程入口。
import { Buffer } from 'node:buffer';
import { URL } from 'node:url';
import { createServer } from 'node:http';
// v0.1.198 server.mjs:469–497、733–857，独立 Host 仅启用本机受控客户端。
import { HOST_IPC_MANIFEST_PATH, HOST_STARTUP_RESUME_CAPABILITY } from './host-ipc-registry.js';
import { isAuthorized } from './api-token.mjs';
// Copyright 2026 XD Inc. Apache-2.0。移植 v0.1.206 的停止意图仲裁和请求排空。
import { readControlStopIntent } from './agent/hostStopCore.ts';

const SHUTDOWN_REQUEST_GRACE_MS = 5_000;

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
function send(response, status, body, extraHeaders = {}) {
  response.writeHead(status, { ...JSON_HEADERS, ...extraHeaders });
  response.end(JSON.stringify(body));
}

export function isLoopbackRequest(request) {
  try {
    const host = new URL(`http://${request.headers.host}`);
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(host.hostname)) return false;
    if (request.headers.origin && request.headers.origin !== host.origin) return false;
    return true;
  } catch { return false; }
}

export const CONTROL_MAX_BYTES = 1024 * 1024;

// v0.1.198 的桌面委托以 JSON null 表示无参查询。其他路由仍要求对象，尤其是写操作。
const NULL_BODY_SESSION_READS = new Set([
  '/api/sessions/list',
  '/api/sessions/interrupted-pending',
  '/api/sessions/interrupted-candidates',
]);

async function readJson(request, { limit = CONTROL_MAX_BYTES, pathname = '' } = {}) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('request too large');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (body === null && NULL_BODY_SESSION_READS.has(pathname)) return {};
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('请求体应为对象');
  return body;
}

// Copyright 2026 XD Inc. Apache-2.0。移植 v0.1.206 server.mjs 的 v2 SSE 回放、心跳和隐藏帧。
// 这里没有浏览器订阅或全局广播，只允许原实例中已授权的原生客户端。
function serveQueueEvents(request, response, url, deps, isStopping) {
  if (!deps.events || url.searchParams.get('protocol') !== '2') {
    send(response, 404, { error: 'not_found' });
    return;
  }
  function activeOwner() {
    if (isStopping() || !isAuthorized(request.headers.authorization, deps.token)) return false;
    try {
      const owner = deps.readSessionOwnerStamp();
      return !!owner.dataOwnerId && owner.dataOwnerId === request.headers['x-cindy-host-owner'] &&
        String(owner.ownerGeneration) === request.headers['x-cindy-host-owner-generation'];
    } catch { return false; }
  }
  if (!activeOwner()) {
    send(response, 409, { error: 'owner_scope_changed' });
    return;
  }
  request.socket.setNoDelay(true);
  response.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-store, no-transform',
    'x-accel-buffering': 'no',
    connection: 'keep-alive',
    'x-cindy-event-protocol': '2',
  });
  const writeEvent = event => {
    if (response.writableEnded || response.destroyed) return;
    // 沿用 v206 server.mjs 的慢消费者处理。断开后由客户端按游标重连。
    if (response.writableLength > 1024 * 1024) { response.end(); return; }
    const stamp = event.ownerStamp;
    const visible = event.type === 'input_projection' && typeof event.sessionId === 'string' &&
      stamp?.dataOwnerId === request.headers['x-cindy-host-owner'] &&
      String(stamp?.ownerGeneration) === request.headers['x-cindy-host-owner-generation']
      ? { type: event.type, seq: event.seq, sessionId: event.sessionId, ownerStamp: stamp }
      : { type: 'host_event_hidden', seq: event.seq };
    response.write(`id: ${event.seq}\ndata: ${JSON.stringify(visible)}\n\n`);
  };
  response.write(': connected\n\n');
  const since = request.headers['last-event-id'] ?? url.searchParams.get('since');
  const { events, ...cursor } = deps.events.replay({ since, runtime: url.searchParams.get('runtime') });
  response.write(`data: ${JSON.stringify({ type: 'host_stream', phase: 'start', ...cursor })}\n\n`);
  for (const event of events) writeEvent(event);
  if (response.writableEnded) return;
  response.write(`data: ${JSON.stringify({ type: 'host_stream', phase: 'ready', ...cursor })}\n\n`);
  const unsubscribe = deps.events.subscribe(event => {
    if (!activeOwner()) { response.end(); return; }
    writeEvent(event);
  });
  const keepAlive = setInterval(() => {
    if (response.writableEnded || response.destroyed) return;
    if (!activeOwner()) { response.end(); return; }
    response.write(': ping\n\n');
  }, 15_000);
  response.once('close', () => {
    clearInterval(keepAlive);
    unsubscribe();
  });
}

export function createHostServer(deps) {
  let stopping = false;
  let activeRequests = 0;
  let finishRequestDrain;
  let stopFlight;
  const streams = new Set();
  const server = createServer(async (request, response) => {
    activeRequests++;
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (stopping) { send(response, 503, { error: 'host_stopping' }, { connection: 'close' }); return; }
      response.setHeader('referrer-policy', 'no-referrer');
      response.setHeader('x-content-type-options', 'nosniff');
      response.setHeader('x-frame-options', 'DENY');
      if (!isLoopbackRequest(request)) { send(response, 403, { error: 'origin_not_allowed' }); return; }
      // 浏览器不能借旧的隔离控制接口跳过本机客户端检查。
      const stream = request.method === 'GET' && url.pathname === '/events';
      if ((request.method === 'POST' || stream) && (request.headers.origin !== undefined || request.headers.cookie !== undefined ||
          !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(request.socket.remoteAddress))) {
        send(response, 403, { error: 'audience_denied' });
        return;
      }
      const expectedInstance = request.headers['x-cindy-host-instance'];
      if (expectedInstance !== undefined) {
        if (!isAuthorized(request.headers.authorization, deps.token)) { send(response, 401, { error: 'unauthorized' }); return; }
        if (!deps.instanceId || expectedInstance !== deps.instanceId) {
          send(response, 409, { error: 'host_instance_changed' }); return;
        }
      }
      if (stream) {
        if (!isAuthorized(request.headers.authorization, deps.token)) { send(response, 401, { error: 'unauthorized' }); return; }
        if (!expectedInstance) { send(response, 428, { error: 'host_instance_required' }); return; }
        streams.add(response);
        response.once('close', () => streams.delete(response));
        serveQueueEvents(request, response, url, deps, () => stopping);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        if (!isAuthorized(request.headers.authorization, deps.token)) {
          send(response, 200, { status: 'ok', service: 'olume-host' });
          return;
        }
        send(response, 200, await deps.probe());
        return;
      }
      if (request.method === 'POST' && (url.pathname.startsWith('/api/') ||
          url.pathname === '/control/attachment' || url.pathname === HOST_IPC_MANIFEST_PATH)) {
        if (!isAuthorized(request.headers.authorization, deps.token)) { send(response, 401, { error: 'unauthorized' }); return; }
        if (!expectedInstance) { send(response, 428, { error: 'host_instance_required' }); return; }
        if (url.pathname === '/control/attachment') {
          let declared = [];
          try {
            const body = await readJson(request, { limit: 4 * 1024 });
            if (Array.isArray(body.capabilities)) declared = body.capabilities;
          } catch {
            // 上游旧客户端可不发能力。非法声明不能触发自动接续。
          }
          const health = await deps.probe();
          const startupResume = typeof deps.declareStartupResume === 'function';
          if (startupResume && declared.includes(HOST_STARTUP_RESUME_CAPABILITY) && !stopping && !response.destroyed) {
            deps.declareStartupResume();
          }
          send(response, 200, {
            protocol: 1, instanceId: deps.instanceId, pid: health.pid,
            ready: health.runtime?.state === 'ready', remoteReady: false, clientHandoffReady: false,
            capabilities: startupResume ? [HOST_STARTUP_RESUME_CAPABILITY] : [],
          });
          return;
        }
        if (!deps.api) { send(response, 404, { error: 'not_found' }); return; }
        if (url.pathname === HOST_IPC_MANIFEST_PATH) {
          await deps.probe();
          send(response, 200, deps.api.manifest);
          return;
        }
        const controller = new globalThis.AbortController();
        const abort = () => controller.abort();
        const onClose = () => { if (!response.writableEnded) abort(); };
        request.once('aborted', abort);
        response.once('close', onClose);
        try {
          const body = await readJson(request, { pathname: url.pathname });
          if (request.aborted || response.destroyed) return;
          if (stopping) { send(response, 503, { error: 'host_stopping' }, { connection: 'close' }); return; }
          const reply = await deps.api.invoke({
            pathname: url.pathname, headers: request.headers, body, signal: controller.signal,
          });
          if (!response.destroyed && !response.writableEnded) send(response, reply.status, reply.body);
        } finally {
          request.off('aborted', abort);
          response.off('close', onClose);
        }
        return;
      }
      if (request.method === 'POST' && url.pathname === '/control/stop') {
        if (!isAuthorized(request.headers.authorization, deps.token)) { send(response, 401, { error: 'unauthorized' }); return; }
        const body = await readJson(request);
        if (!deps.instanceId || body.instanceId !== deps.instanceId || typeof deps.claimStop !== 'function') {
          send(response, 409, { error: 'host_instance_changed' }); return;
        }
        const intent = readControlStopIntent(body);
        if (!intent.ok) { send(response, 400, { error: intent.error }); return; }
        if (response.destroyed || response.closed) return;
        const claim = deps.claimStop(intent.intent);
        if (claim.status === 'conflict') { send(response, 409, { error: 'stop_intent_conflict' }); return; }
        if (claim.status === 'stopping') { send(response, 503, { error: 'host_stopping' }, { connection: 'close' }); return; }
        response.once('finish', claim.start);
        response.once('close', claim.withdraw);
        send(response, 202, { stopping: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/control/isolated-task') {
        if (!expectedInstance || expectedInstance !== deps.instanceId) {
          send(response, 409, { error: 'host_instance_changed' }); return;
        }
        const body = await readJson(request);
        if (request.aborted || response.destroyed) return;
        if (stopping) { send(response, 503, { error: 'host_stopping' }, { connection: 'close' }); return; }
        if (!['list', 'start', 'collect', 'cancel', 'settings', 'input-hold'].includes(body.type)) {
          send(response, 400, { error: 'invalid_request' }); return;
        }
        send(response, 200, await deps.handle(body));
        return;
      }
      send(response, 404, { error: 'not_found' });
    } catch {
      if (!response.headersSent) send(response, 400, { error: 'invalid_request' });
      else response.destroy();
    } finally {
      activeRequests--;
      if (!activeRequests) finishRequestDrain?.();
    }
  });
  const waitForRequests = () => {
    if (!activeRequests) return true;
    return new Promise(resolve => {
      const finish = drained => {
        clearTimeout(timer);
        finishRequestDrain = undefined;
        resolve(drained);
      };
      const timer = setTimeout(() => finish(activeRequests === 0), SHUTDOWN_REQUEST_GRACE_MS);
      finishRequestDrain = () => finish(true);
    });
  };
  const stopServer = async (nativeHandoff) => {
    stopping = true;
    for (const stream of streams) stream.end();
    let drained = false;
    try {
      if (nativeHandoff) await nativeHandoff;
    } finally {
      server.close();
      drained = await waitForRequests();
    }
    return Object.freeze({ drained });
  };
  return Object.assign(server, {
    stopAccepting: handoff => stopFlight ??= stopServer(handoff),
  });
}
