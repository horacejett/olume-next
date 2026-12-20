import { constants as bufferConstants } from 'node:buffer';
import { lookup } from 'node:dns/promises';
import type { LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { assertHostnameAllowedWithPolicy, createPinnedDispatcher } from '../../../packages/browser-control-runtime/src/_generated/leaf/src/infra/net/ssrf.js';
import { fetchSingleHopWithSsrFGuard, type GuardedFetchOptions } from '../../../packages/browser-control-runtime/src/shim/ssrf-runtime.js';

const HTTP_TIMEOUT_MS = 10_000;
// 批量原件以 Base64 跨进程传输，实际编码必须能放入一个运行时字符串。
export const MAX_DOCUMENT_BYTES = Math.floor(bufferConstants.MAX_STRING_LENGTH / 4) * 3;
const MAX_ATTACHMENT_BYTES = 100 * 1024 * 1024;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

// 仅交给支持网页导入的服务抓取。禁止携带账号密码、使用本地协议或指向私有地址。
export function webImportUrl(value: string): string {
  try {
    const url = new URL(value);
    if (value.length > 4096 || /[\u0000-\u001f\u007f]/u.test(value) || !['https:', 'http:'].includes(url.protocol)
      || url.username || url.password || !url.hostname.includes('.') || url.port) throw new Error();
    assertHostnameAllowedWithPolicy(url.hostname);
    return url.href;
  } catch {
    throw new Error('invalidWebUrl');
  }
}

export function approvedEndpoint(value: string, privateOrigin?: string, publicOrigin?: string): URL {
  if (typeof value !== 'string') throw new Error('invalidConnection');
  const url = new URL(value);
  if (url.username || url.password || url.search || url.hash || value.length > 1024) {
    throw new Error('invalidConnection');
  }
  const host = url.hostname.replace(/^\[|\]$/gu, '');
  if (publicOrigin !== undefined) {
    // 只放开已确认的协议和端口，公网绝不继承局域网 DNS 豁免。
    const custom = url.protocol === 'http:' || (url.protocol === 'https:' && Boolean(url.port));
    if (privateOrigin !== undefined || url.origin !== publicOrigin || !custom || (!host.includes('.') && !isIP(host))) {
      throw new Error('invalidConnection');
    }
    assertHostnameAllowedWithPolicy(host);
  } else if (privateOrigin) {
    if (url.origin !== privateOrigin || !['http:', 'https:'].includes(url.protocol)) throw new Error('invalidConnection');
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
interface ProviderFetchOptions {
  write?: boolean;
  readAttachment?: boolean;
  attachmentLimit?: number;
  readArchive?: boolean;
  local?: boolean;
  publicOrigin?: string;
  deadlineMs?: number;
}

// RAGFlow v1.1.0 的 ListIngestionTasks 必须 ShouldBindJSON。仅该查询在 Fetch 建立请求后
// 交给同一已固定 DNS 的 Undici dispatcher 携带 JSON，继续使用原有的单跳、取消和响应预算。
function taskQuery(url: string, init: RequestInit): Pick<GuardedFetchOptions, 'init' | 'dispatcherFactory'> {
  const target = new URL(url);
  const headers = new Headers(init.headers);
  if ([...headers.keys()].some(name => name !== 'content-type' && name !== 'authorization') ||
      !target.pathname.endsWith('/api/v1/datasets/ingestion/tasks') || target.search ||
      headers.get('content-type') !== 'application/json' || !headers.get('authorization')?.startsWith('Bearer ') ||
      typeof init.body !== 'string' || !/^\{(?:"dataset_id":"[a-zA-Z0-9_-]+")?\}$/u.test(init.body)) throw new Error('invalidRequest');
  const body = Buffer.from(init.body);
  headers.set('cache-control', 'no-store');
  return {
    init: { ...init, headers, body: undefined },
    dispatcherFactory: ({ pinned, policy }) => createPinnedDispatcher(pinned, undefined, policy)
      .compose(dispatch => (request, handler) => dispatch({ ...request, body, idempotent: false }, handler)),
  };
}

export function providerFetch(origin: string, options: ProviderFetchOptions = {}): typeof fetch {
  if (options.publicOrigin !== undefined) {
    if (options.local) throw new Error('invalidConnection');
    approvedEndpoint(origin, undefined, options.publicOrigin);
  }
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
      url, ...(init?.method === 'GET' && init.body != null ? taskQuery(url, init) : { init }),
      signal: init?.signal ? AbortSignal.any([deadline, init.signal]) : deadline,
      requireHttps: !options.local && !options.publicOrigin?.startsWith('http://'),
      ...localPolicy, timeoutMs: options.write ? 90_000 : HTTP_TIMEOUT_MS,
    });
    try {
      if (response.status >= 300 && response.status < 400) throw new Error('redirectNotAllowed');
      const download = options.readAttachment && init?.method === 'GET' && !init.headers;
      // 只给整库管理的同源原件下载增加响应预算，认证信息不会跟随跳转。
      const archive = options.readArchive && response.ok && (
        init?.method === 'GET' && /\/api\/v1\/(?:documents\/[\w-]+\/(?:preview|thumbnail|images\/[\w.-]+)|knowledge-bases\/[\w-]+\/files|knowledge\/[\w-]+\/(?:preview|download))$/u.test(new URL(url).pathname) ||
        init?.method === 'POST' && /\/datasets\/[\w-]+\/documents\/download-zip$/u.test(new URL(url).pathname) ||
        init?.method === 'GET' && /\/(?:datasets\/[\w-]+\/documents|api\/v1\/files)\/[\w-]+$/u.test(new URL(url).pathname) ||
        init?.method === 'POST' && /\/api\/v1\/knowledge-bases\/[\w-]+\/knowledge\/batch-download$/u.test(new URL(url).pathname)
      );
      const attachmentLimit = Math.min(options.attachmentLimit ?? MAX_ATTACHMENT_BYTES, MAX_ATTACHMENT_BYTES);
      const bytes = await readBody(response, archive ? MAX_DOCUMENT_BYTES : download ? attachmentLimit : MAX_RESPONSE_BYTES);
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

async function readBody(response: Response, limit: number): Promise<ArrayBuffer | null> {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new Error('responseTooLarge');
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
