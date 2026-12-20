import { createInterface } from 'node:readline';
import { execute, MAX_UPLOAD_CHUNK } from './operations.js';

const input = createInterface({ input: process.stdin });
// 4,096 个中文字符的凭据密文还需计入 Base64 与请求体开销。
const regularRequestLimit = 32 * 1024;
const uploadRequestLimit = Math.ceil(MAX_UPLOAD_CHUNK / 3) * 4 + regularRequestLimit;
let pending = 0;
input.on('line', async (line) => {
  if (Buffer.byteLength(line, 'utf8') > uploadRequestLimit) return;
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  if (request?.jsonrpc !== '2.0' || typeof request.id !== 'number' && typeof request.id !== 'string') return;
  const { id } = request;
  const reply = (result: unknown) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
  const isUploadChunk = typeof request.method === 'string' && request.method.endsWith('/createChunk');
  if ((!isUploadChunk && Buffer.byteLength(line, 'utf8') > regularRequestLimit) || pending >= 4) {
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
