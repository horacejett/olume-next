import { createInterface } from 'node:readline';
import { ConnectorError, createConnectorService } from './service.js';

const service = createConnectorService();
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
let active = 0;
const write = (body: unknown) => process.stdout.write(`${JSON.stringify(body)}\n`);
lines.on('line', (line) => {
  void (async () => {
    let request: { id?: unknown; method?: unknown; params?: unknown; cindy?: { secrets?: { abstract_api_key?: string } } };
    try { request = JSON.parse(line); }
    catch { write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'INVALID_JSON' } }); return; }
    if (!request || typeof request !== 'object' || !['string', 'number'].includes(typeof request.id)) return;
    if (active >= 8 || line.length > 256 * 1024 || typeof request.method !== 'string') {
      write({ jsonrpc: '2.0', id: request.id, error: { code: -32600, message: 'INVALID_REQUEST' } }); return;
    }
    active++;
    try {
      // cindy 为原宿主按方法/当前账号注入的保留字段；不从业务 params 读取凭据。
      const key = request.method === 'connector/run-abstract' ? request.cindy?.secrets?.abstract_api_key : undefined;
      const result = await service.handle(request.method, request.params ?? {}, key);
      if (Buffer.byteLength(JSON.stringify(result), 'utf8') > 512 * 1024) {
        throw new ConnectorError('RESULT_TOO_LARGE', '结果过大，请缩小查询范围。');
      }
      write({ jsonrpc: '2.0', id: request.id, result });
    } catch (error) {
      write({ jsonrpc: '2.0', id: request.id, error: { code: -32000,
        message: error instanceof ConnectorError ? error.code : 'CONNECTOR_FAILED' } });
    } finally { active--; }
  })();
});
