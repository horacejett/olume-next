import { createInterface } from 'node:readline';
import { execute } from './operations.js';

const input = createInterface({ input: process.stdin });
let pending = 0;
input.on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  if (request?.jsonrpc !== '2.0' || typeof request.id !== 'number' && typeof request.id !== 'string') return;
  const { id } = request;
  const reply = (result: unknown) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  if (line.length > 16_384 || pending >= 4) {
    reply({ ok: false, error: 'invalidRequest' });
    return;
  }
  pending++;
  try {
    reply(await execute(request));
  } catch {
    reply({ ok: false, error: 'operationFailed' });
  } finally {
    pending--;
  }
});
