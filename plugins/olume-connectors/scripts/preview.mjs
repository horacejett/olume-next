// 本地组件预览：真实页面和目录，主题与插件管道是显式替身；不是 Electron 安装验收。
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { createConnectorService } from '../src/service.ts';
const root = fileURLToPath(new URL('../', import.meta.url));
const service = createConnectorService();
const files = new Map([['/view.css', 'text/css'], ['/view.js', 'text/javascript'], ['/main.js', 'text/javascript']]);
const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (url.pathname === '/catalog') {
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify(await service.handle('connector/providers', {}))); return;
  }
  if (files.has(url.pathname)) {
    response.setHeader('content-type', files.get(url.pathname));
    response.end(await readFile(root + url.pathname.slice(1))); return;
  }
  if (url.pathname !== '/') { response.writeHead(404).end(); return; }
  const dark = url.searchParams.get('theme') === 'dark';
  const tokens = dark
    ? '--text-primary:#fafafa;--text-secondary:#a1a1aa;--surface:#18181b;--surface-elevated:#27272a;--border-default:#3f3f46;--focus-ring:#a78bfa'
    : '--text-primary:#18181b;--text-secondary:#71717a;--surface:#fafafa;--surface-elevated:#fff;--border-default:#e4e4e7;--focus-ring:#7c3aed';
  const bootstrap = `<style>:root{${tokens}}</style><script>window.cindy={onHostMessage(){},send(){},node:{async request(){const r=await fetch('/catalog');return {ok:true,result:await r.json()}}}};</script><script src="/main.js"></script>`;
  const html = (await readFile(root + 'main-view.html', 'utf8')).replace('</head>', `${bootstrap}</head>`);
  response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(html);
});
server.listen(0, '127.0.0.1', () => console.log(`http://127.0.0.1:${server.address().port}`));
process.on('SIGTERM', () => server.close());
