// 沿用知识库单跳传输和有限读取。超时由会议的每个分片按上传耗时决定。
import { fetchSingleHopWithSsrFGuard } from '../../../../../packages/browser-control-runtime/src/shim/ssrf-runtime.js';
import type { StreamingPostInit } from './contracts.js';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export async function post(url: string, init: StreamingPostInit) {
  const { response, release } = await fetchSingleHopWithSsrFGuard({ url, init, requireHttps: true });
  try {
    if (response.status >= 300 && response.status < 400) throw new Error('UPSTREAM_UNAVAILABLE');
    const body = response.ok ? await readBody(response) : null;
    return new Response(body, { status: response.status, headers: response.headers });
  } finally {
    await release();
  }
}

async function readBody(response: Response): Promise<ArrayBuffer | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) throw new Error('RESPONSE_INVALID');
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return data.buffer;
}
