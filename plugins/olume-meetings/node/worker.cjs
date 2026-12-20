'use strict';
const { createInterface } = require('node:readline');
const { createService } = require('./service.cjs');

const service = createService();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', async (line) => {
  let id;
  try {
    const message = JSON.parse(line);
    id = message.id;
    if (message.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof id)) return;
    const result = await service.request(message.method, message.params, message.cindy?.secrets);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: id ?? null,
        error: { code: -32602, message: '会议服务无法完成请求，请检查录音和磁盘空间。' },
      }) + '\n',
    );
  }
});
lines.once('close', shutdown);
async function shutdown() {
  try { await service.close(); } finally { process.exit(0); }
}
lines.once('error', shutdown);
process.stdout.once('error', shutdown);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, shutdown);
