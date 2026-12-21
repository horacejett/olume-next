// OLUME 修改自 makecindy/cindy v0.1.192（Apache-2.0）。移植 server.mjs 本机健康与停止路由、web-auth.mjs 回环校验。无浏览器、凭据服务和远程入口。
import { createServer } from 'node:http';
import { isAuthorized } from './api-token.mjs';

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

async function readJson(request, limit = CONTROL_MAX_BYTES) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) throw new Error('request too large');
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
}

export function createHostServer(deps) {
  let stopping = false;
  let stopFlight;
  const server = createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://127.0.0.1');
      if (stopping) { send(response, 503, { error: 'host_stopping' }, { connection: 'close' }); return; }
      response.setHeader('referrer-policy', 'no-referrer');
      response.setHeader('x-content-type-options', 'nosniff');
      response.setHeader('x-frame-options', 'DENY');
      if (!isLoopbackRequest(request)) { send(response, 403, { error: 'origin_not_allowed' }); return; }
      const expectedInstance = request.headers['x-cindy-host-instance'];
      if (expectedInstance !== undefined) {
        if (!isAuthorized(request.headers.authorization, deps.token)) { send(response, 401, { error: 'unauthorized' }); return; }
        if (!deps.instanceId || expectedInstance !== deps.instanceId) {
          send(response, 409, { error: 'host_instance_changed' }); return;
        }
      }
      if (request.method === 'GET' && url.pathname === '/health') {
        if (!isAuthorized(request.headers.authorization, deps.token)) {
          send(response, 200, { status: 'ok', service: 'olume-host' });
          return;
        }
        send(response, 200, await deps.probe());
        return;
      }
      if (request.method === 'POST' && url.pathname === '/control/stop') {
        if (!isAuthorized(request.headers.authorization, deps.token)) { send(response, 401, { error: 'unauthorized' }); return; }
        const body = await readJson(request);
        if (!deps.instanceId || body.instanceId !== deps.instanceId || typeof deps.requestStop !== 'function') {
          send(response, 409, { error: 'host_instance_changed' }); return;
        }
        const reason = body?.reason === 'upgrade' || body?.reason === 'uninstall' || body?.reason === 'user'
          ? body.reason
          : undefined;
        const stopOptions = {
          upgrade: body?.upgrade === true || reason === 'upgrade',
          ...(reason ? { reason } : {}),
        };
        response.once('finish', () => deps.requestStop(stopOptions));
        send(response, 202, { stopping: true });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/control/isolated-task') {
        if (!expectedInstance || expectedInstance !== deps.instanceId) {
          send(response, 409, { error: 'host_instance_changed' }); return;
        }
        const body = await readJson(request);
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
    }
  });
  async function stopServer(handoff) {
    stopping = true;
    try { await handoff; }
    finally {
      server.close();
      server.closeAllConnections();
    }
  }
  return Object.assign(server, {
    stopAccepting: handoff => stopFlight ??= stopServer(handoff),
  });
}
