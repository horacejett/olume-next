'use strict';
const { createInterface } = require('node:readline');
const { createService } = require('./service.cjs');

const service = createService({
  notify(method, params) {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n');
  },
});
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', async (line) => {
  let id;
  try {
    const message = JSON.parse(line);
    id = message.id;
    if (message.jsonrpc !== '2.0' || !['string', 'number'].includes(typeof id)) return;
    const result = await service.request(message.method, message.params);
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  } catch {
    process.stdout.write(
      JSON.stringify({
        jsonrpc: '2.0',
        id: id ?? null,
        error: { code: -32602, message: '请检查指令格式和长度。' },
      }) + '\n',
    );
  }
});
lines.once('close', service.close);
function shutdown() {
  service.close();
  process.exit(0);
}
lines.once('error', shutdown);
process.stdout.once('error', shutdown);
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, shutdown);
