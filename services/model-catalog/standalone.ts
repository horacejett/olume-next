import { createServer } from 'node:http';
import { createPublicModelCatalog, PUBLIC_CATALOG_PATH } from './index.ts';

// 仅监听回环地址。就绪检查用带完整能力参数的 HEAD，同时核对实际快照的 ETag。
const port = process.env.OLUME_PUBLIC_CATALOG_PORT ?? '8796';
const mode = process.env.OLUME_PUBLIC_CATALOG_V206 ?? '1';
if (!/^\d+$/.test(port) || Number(port) > 65535 || !['1', '0', 'rollback'].includes(mode)) {
  throw new Error('公共模型目录端口或发布模式无效');
}

const catalog = createPublicModelCatalog();
const server = createServer((request, response) => {
  if (request.url?.split('?', 1)[0] === PUBLIC_CATALOG_PATH && catalog.handleHttp(request, response)) return;
  response.writeHead(404, { 'Cache-Control': 'no-store' }).end();
});

server.on('error', () => {
  console.error('公共模型目录监听失败，请检查端口。');
  process.exitCode = 1;
});
server.listen(Number(port), '127.0.0.1', () => {
  const address = server.address();
  if (address && typeof address !== 'string') console.info(`公共模型目录已启动 http://127.0.0.1:${address.port}`);
});

function stop() {
  server.close();
  setTimeout(() => server.closeAllConnections(), 10_000).unref();
}
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
