import { getRequestListener } from '@hono/node-server';
import { createServer } from 'node:http';
import { lockWorkspace } from './storage.js';
import type { Runtime, RuntimeOptions, StartRuntime } from './platform.js';

// 浏览器回调和第三方 SDK 复用上游 HTTP 入口。管理接口永远不从回环地址注入凭据。
export async function withGateway(options: RuntimeOptions, create: StartRuntime): Promise<Runtime> {
  const release = await lockWorkspace(options.dataDir);
  let runtime: Runtime | undefined;
  let origin: string;
  const server = createServer({ headersTimeout: 5000, keepAliveTimeout: 1000 }, getRequestListener(async request => {
    const url = new URL(request.url);
    const route = url.pathname;
    if (!runtime || url.origin !== origin || request.headers.get('host') !== url.host ||
        (request.headers.has('origin') && request.headers.get('origin') !== origin)) {
      return new Response(null, { status: 403 });
    }
    const callback = request.method === 'GET' && (route === '/oauth/callback' ||
      route.startsWith('/oauth/callback/') || route === '/oauth/saas/complete');
    const publicRead = request.method === 'GET' && route.startsWith('/api/files/');
    const external = route.startsWith('/v1/') || route === '/mcp' || route.startsWith('/mcp/');
    if (!callback && !publicRead && !external) return new Response(null, { status: 404 });
    if (external && !request.headers.has('authorization')) return new Response(null, { status: 401 });
    // Hono 的惰性请求不具备 Undici 私有状态。用标准字段构造原生请求，
    // 保留上游取消信号和流式请求体，避免 clone() 为上传内容额外缓存一整份。
    const init = {
      method: request.method, headers: request.headers, signal: request.signal,
      body: request.body, duplex: 'half',
    };
    return runtime.fetch(new Request(url, init));
  }, { overrideGlobalObjects: false }));
  server.maxConnections = 32;
  const listen = (port: number) => new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const close = async () => {
    server.close();
    server.closeAllConnections();
    try { await runtime?.close(); } finally { await release(); }
  };
  try {
    try { await listen(44973); } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      await listen(0);
    }
    const address = server.address();
    if (!address || typeof address === 'string') throw Error('连接器本机接口未就绪');
    server.unref();
    origin = 'http://127.0.0.1:' + address.port;
    const started = await create({ ...options, publicOrigin: origin });
    runtime = started;
    return { origin, fetch: request => started.fetch(request), close };
  } catch (error) {
    await close();
    throw error;
  }
}
