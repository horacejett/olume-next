import { fetchSingleHopWithSsrFGuard } from '../../../packages/browser-control-runtime/src/shim/ssrf-runtime.js';

const HTTP_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function approvedEndpoint(value: string): URL {
  const url = new URL(value);
  if (
    url.protocol !== 'https:' || url.username || url.password || url.port ||
    url.search || url.hash || !url.hostname.includes('.') || value.length > 1024
  ) throw new Error('invalidConnection');
  return url;
}

/** Exact origin plus pinned public DNS, with bounded response bytes and no redirects. */
export function providerFetch(origin: string): typeof fetch {
  const deadline = AbortSignal.timeout(24_000);
  return async (input, init) => {
    const url = approvedRequest(input, origin);
    // MCP only uses the preconfigured POST endpoint. A separate indefinite GET stream is optional.
    if (init?.method === 'GET' && init?.headers &&
      new Headers(init.headers).get('accept') === 'text/event-stream') {
      return new Response(null, { status: 405 });
    }
    const { response, release } = await fetchSingleHopWithSsrFGuard({
      url, init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline, requireHttps: true, timeoutMs: HTTP_TIMEOUT_MS,
    });
    try {
      if (response.status >= 300 && response.status < 400) throw new Error('redirectNotAllowed');
      const bytes = await readBody(response);
      return new Response(bytes, { status: response.status, headers: response.headers });
    } finally {
      await release();
    }
  };
}

function approvedRequest(input: RequestInfo | URL, origin: string): string {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.origin !== origin || url.username || url.password || url.hash) {
    throw new Error('invalidConnection');
  }
  return url.href;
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
      if (size > MAX_RESPONSE_BYTES) throw new Error('responseTooLarge');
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
