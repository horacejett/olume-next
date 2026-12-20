import { createDecipheriv, createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { ConnectorError } from './service.js';
import type { StartedRuntime } from './platform.js';

interface ConsoleRequest {
  path: string;
  method: string;
  body?: string;
  locale?: string;
  contentType?: string;
  headers?: Record<string, string>;
}

interface Session {
  key: Buffer;
  expires: number;
  seen: Set<string>;
  replies: Map<string, { bytes: Buffer; expires: number }>;
}

type Fields = Record<string, unknown>;
const partSize = 300 * 1024;
const invalid = () => new ConnectorError('INVALID_REQUEST', '控制台请求无效。');

async function forward(start: StartedRuntime, input: ConsoleRequest, signal: AbortSignal) {
  const origin = start.runtime.origin ?? 'http://127.0.0.1:44973';
  const url = new URL(input.path, origin);
  const reference = input.method === 'GET' && url.pathname === '/openapi.json';
  const run = url.pathname.startsWith('/v1/actions/');
  if (url.origin !== origin || url.username || url.password || !input.path.startsWith('/') ||
     (!url.pathname.startsWith('/api/') && !run && !reference) ||
     !['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(input.method)) throw invalid();
  const headers = new Headers({
    authorization: 'Bearer ' + (run ? start.runtimeToken : start.adminToken),
    'accept-language': input.locale || 'zh-CN',
    'content-type': input.contentType || 'application/json',
  });
  for (const [name, value] of Object.entries(input.headers ?? {})) {
    if (name === 'accept' || name.startsWith('x-oo-')) headers.set(name, value);
  }
  // 只调用同一进程中的官方路由，不转发地址，不把管理令牌返回页面。
  const response = await start.runtime.fetch(new Request(url, { method: input.method, body: input.body, headers, signal }));
  const body = await response.text();
  return { status: response.status, retryAfter: response.headers.get('retry-after'), body };
}

export function createConsole() {
  const sessions = new Map<string, Session>();
  const pending = new Map<string, AbortController>();

  function open(id: unknown, key: unknown, origin?: string) {
    for (const [name, session] of sessions) if (session.expires <= Date.now()) sessions.delete(name);
    if (typeof id !== 'string' || typeof key !== 'string' || !/^[0-9a-f]{64}$/.test(key) || sessions.size >= 16) {
      throw invalid();
    }
    sessions.set(id, { key: Buffer.from(key, 'hex'), expires: Date.now() + 1800000, seen: new Set(), replies: new Map() });
    return { origin: origin ?? 'http://127.0.0.1:44973' };
  }

  async function handle(start: StartedRuntime, request: Fields) {
    const { session: name, id, ciphertext, cursor, cancel } = request;
    if (typeof name !== 'string' || typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id)) throw invalid();
    const session = sessions.get(name);
    if (!session || session.expires <= Date.now()) throw new ConnectorError('SESSION_EXPIRED', '控制台会话已过期。');
    if (cancel === true) {
      pending.get(name + id)?.abort();
      return {};
    }
    const { key, replies, seen } = session;
    for (const [token, reply] of replies) if (reply.expires <= Date.now()) replies.delete(token);
    let bytes: Buffer;
    if (typeof cursor === 'string') {
      const reply = replies.get(cursor);
      if (!reply) throw invalid();
      replies.delete(cursor);
      bytes = reply.bytes;
    } else {
      if (typeof ciphertext !== 'string' || seen.has(id) || seen.size > 10000) throw invalid();
      const input = Buffer.from(ciphertext, 'base64');
      const decipher = createDecipheriv('aes-256-gcm', key, input.subarray(0, 12));
      decipher.setAAD(Buffer.from('request:' + id));
      decipher.setAuthTag(input.subarray(-16));
      const plain = Buffer.concat([decipher.update(input.subarray(12, -16)), decipher.final()]);
      const payload = JSON.parse(plain.toString('utf8')) as ConsoleRequest;
      seen.add(id);
      const controller = new AbortController();
      pending.set(name + id, controller);
      try {
        const response = await forward(start, payload, AbortSignal.any([controller.signal, AbortSignal.timeout(100000)]));
        const iv = randomBytes(12);
        const cipher = createCipheriv('aes-256-gcm', key, iv);
        cipher.setAAD(Buffer.from('response:' + id));
        const data = gzipSync(JSON.stringify(response), { level: 3 });
        bytes = Buffer.concat([iv, cipher.update(data), cipher.final(), cipher.getAuthTag()]);
      } finally { pending.delete(name + id); }
    }
    // 宿主 RPC 有单帧上限。只切分已加密的结果，读取后立即销毁。
    const next = bytes.length > partSize ? randomUUID() : undefined;
    if (next) {
      if (replies.size >= 16) throw invalid();
      replies.set(next, { bytes: bytes.subarray(partSize), expires: Date.now() + 60000 });
    }
    return { bytes: bytes.subarray(0, partSize).toString('base64'), next };
  }

  return { open, handle, close() {
    sessions.clear();
    for (const controller of pending.values()) controller.abort();
    pending.clear();
  } };
}
