import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { fetchSingleHopWithSsrFGuard } from '../../../packages/browser-control-runtime/src/shim/ssrf-runtime.js';

const HTTP_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

export function approvedEndpoint(value: string, privateOrigin?: string): URL {
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || value.length > 1024) {
    throw new Error('invalidConnection');
  }
  if (privateOrigin) {
    if (url.origin !== privateOrigin || !['http:', 'https:'].includes(url.protocol)) throw new Error('invalidConnection');
    const host = url.hostname.replace(/^\[|\]$/gu, '');
    if (isIP(host) && !isPermittedLocalAddress(host)) throw new Error('invalidPrivateAddress');
  } else if (url.protocol !== 'https:' || url.port || !url.hostname.includes('.')) {
    throw new Error('invalidConnection');
  }
  return url;
}

/** This opt-in lane deliberately excludes link-local and cloud metadata destinations. */
export function isPermittedLocalAddress(value: string): boolean {
  const family = isIP(value);
  if (family === 6) return value === '::1' || /^f[cd][0-9a-f]{2}:/iu.test(value);
  if (family !== 4) return false;
  const [a, b] = value.split('.').map(Number);
  return a === 10 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || value === '127.0.0.1';
}

export async function approvedLocalAddresses(
  hostname: string,
  resolve: (host: string) => Promise<LookupAddress[]> = host => lookup(host, { all: true }),
) {
  const addresses = await resolve(hostname);
  if (!addresses.length || !addresses.every(({ address }) => isPermittedLocalAddress(address))) {
    throw new Error('invalidPrivateAddress');
  }
  return addresses;
}

/** Exact origin plus pinned public DNS or explicitly approved local DNS, without redirects. */
export function providerFetch(origin: string, options: { write?: boolean; local?: boolean; deadlineMs?: number } = {}): typeof fetch {
  const host = new URL(origin).hostname.replace(/^\[|\]$/gu, '');
  // The pinned DNS guard always calls lookup with all: true.
  const lookupLocal = (hostname: string) => approvedLocalAddresses(hostname);
  const localPolicy = options.local ? {
    policy: { allowedHostnames: [host], hostnameAllowlist: [host] },
    lookupFn: lookupLocal as unknown as typeof lookup,
  } : {};
  const deadline = AbortSignal.timeout(options.deadlineMs ?? (options.write ? 100_000 : 24_000));
  return async (input, init) => {
    const url = approvedRequest(input, origin);
    // MCP only uses the preconfigured POST endpoint. A separate indefinite GET stream is optional.
    if (init?.method === 'GET' && init?.headers &&
      new Headers(init.headers).get('accept') === 'text/event-stream') {
      return new Response(null, { status: 405 });
    }
    // Serialize with the same Fetch implementation that constructed the form.
    // The pinned dispatcher accepts the stream without re-encoding the FormData.
    if (init?.body instanceof FormData) {
      const multipart = new Response(init.body);
      const headers = new Headers(init.headers);
      const type = multipart.headers.get('content-type');
      if (!multipart.body || !type) throw new Error('invalidMultipart');
      headers.set('content-type', type);
      const streamingInit = { ...init, headers, body: multipart.body, duplex: 'half' };
      init = streamingInit;
    }
    const { response, release } = await fetchSingleHopWithSsrFGuard({
      url, init, signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline, requireHttps: !options.local, ...localPolicy, timeoutMs: options.write ? 90_000 : HTTP_TIMEOUT_MS,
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
