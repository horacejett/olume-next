import { z } from 'zod';
import { parseListModelsResponse } from '../packages/model-providers/src/modelAccessValidator.ts';
import { ServiceError, type GatewayAdapter } from '../apps/account-service/src/contracts.ts';
import { createAccountHttpServer } from '../apps/account-service/src/http-server.ts';
import { gatewayImageGuide, IMAGE_EDIT_PATH, IMAGE_GENERATE_PATH } from '../apps/account-service/src/gateway-images.ts';
import { gatewayModelBasename } from '../apps/account-service/src/gateway-model-catalog.ts';

export const modelAuthBridgeUrl = 'http://127.0.0.1:8789/internal/model-authorize';
export const modelGatewayHost = '127.0.0.1';
export const modelGatewayPort = 8790;
const maxBridgeResponseBytes = 64 * 1024;
const bridgeTimeoutMs = 2_000;

const inferencePaths = new Set([
  '/v1/chat/completions', '/v1/responses', '/v1/messages', '/v1/embeddings',
  IMAGE_GENERATE_PATH, IMAGE_EDIT_PATH,
].map(path => '/gateway' + path));
const modelPaths = new Set([
  '/api/model-access/models', '/api/model-access/invocation-guide',
  '/api/model-access/invocation-guides', '/api/olume/balance', '/api/olume/usage',
]);

function routeKind(method: string | undefined, path: string) {
  if (method === 'POST' && inferencePaths.has(path)) return 'inference';
  if (method === 'GET' && modelPaths.has(path)) return 'account';
  if (method === 'GET' && path === '/healthz') return 'health';
  return null;
}

export function validModelAuthBridgeKey(key: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(key) && Buffer.from(key, 'base64url').toString('base64url') === key;
}

const headerValue = z.string().min(1).regex(/^[\x20-\x7e]+$/);
const authorizationSchema = z.object({
  deploymentId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
  sessionId: z.string().min(1).max(512),
  bindingId: z.string().uuid(),
  gateway: z.object({
    id: z.number().int().positive(),
    username: z.string().max(1024),
    displayName: z.string().max(1024),
    cookie: headerValue.max(16_384),
    apiKey: headerValue.max(8192),
  }).strict(),
}).strict();
type ModelAuthorization = z.infer<typeof authorizationSchema>;
type ModelCredentialKind = 'inference' | 'account';
export type ModelGatewayAdapter = Pick<GatewayAdapter, 'infer' | 'models' | 'imageModels' | 'balance' | 'usage'>;

function readToken(request: Request, kind: ModelCredentialKind): string {
  const value = kind === 'inference' && !request.headers.has('authorization')
    ? request.headers.get('x-api-key')
    : /^Bearer ([^\s]+)$/.exec(request.headers.get('authorization') ?? '')?.[1];
  if (!value || value.length > (kind === 'inference' ? 256 : 8192)) {
    throw new ServiceError('UNAUTHORIZED', 401);
  }
  return value;
}

function waitWithSignal<T>(operation: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    void operation.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  let abort: () => void;
  return new Promise<T>((resolve, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    void operation.then(resolve, reject);
  }).finally(() => signal.removeEventListener('abort', abort));
}

async function readBridgeJson(response: Response, signal: AbortSignal): Promise<unknown> {
  const declared = response.headers.get('content-length');
  if ((declared !== null && (!/^\d+$/.test(declared) || Number(declared) > maxBridgeResponseBytes)) ||
      !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '') || !response.body) {
    void response.body?.cancel().catch(() => undefined);
    throw new ServiceError('GATEWAY_UNAVAILABLE', 503);
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await waitWithSignal(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > maxBridgeResponseBytes) throw new ServiceError('GATEWAY_UNAVAILABLE', 503);
      chunks.push(value);
    }
    signal.throwIfAborted();
    complete = true;
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size)));
  } finally {
    if (!complete) void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function createModelAuthorizer(key: string, transport: typeof fetch) {
  if (!validModelAuthBridgeKey(key)) throw new Error('模型授权桥密钥无效');
  return async (kind: ModelCredentialKind, token: string, callerSignal: AbortSignal): Promise<ModelAuthorization> => {
    const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(bridgeTimeoutMs)]);
    try {
      signal.throwIfAborted();
      const pending = transport(modelAuthBridgeUrl, {
        method: 'POST', redirect: 'error', signal,
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind, token }),
      }).then(response => {
        if (signal.aborted) void response.body?.cancel().catch(() => undefined);
        return response;
      });
      const response = await waitWithSignal(pending, signal);
      const payload = await readBridgeJson(response, signal);
      if (response.status !== 200) {
        const code = z.object({ error: z.object({ code: z.string() }) }).safeParse(payload);
        const name = code.success ? code.data.error.code : undefined;
        if (response.status === 503 && name === 'GATEWAY_BINDING_REQUIRED') {
          throw new ServiceError('GATEWAY_BINDING_REQUIRED', 409);
        }
        if (response.status === 503 && name === 'GATEWAY_NOT_CONFIGURED') {
          throw new ServiceError('GATEWAY_NOT_CONFIGURED', 503);
        }
        if (response.status === 401 && name === 'UNAUTHORIZED') throw new ServiceError('UNAUTHORIZED', 401);
        throw new ServiceError('GATEWAY_UNAVAILABLE', 503);
      }
      const result = authorizationSchema.safeParse(payload);
      if (!result.success) throw new ServiceError('GATEWAY_UNAVAILABLE', 503);
      return result.data;
    } catch (error) {
      if (callerSignal.aborted) throw new ServiceError('USER_CANCELLED', 502);
      if (error instanceof ServiceError) throw error;
      throw new ServiceError('GATEWAY_UNAVAILABLE', 503);
    }
  };
}

function json(value: unknown, status = 200, retryAfter?: number): Response {
  return Response.json(value, {
    status,
    headers: { 'Cache-Control': 'no-store', ...(retryAfter === undefined ? {} : { 'Retry-After': String(retryAfter) }) },
  });
}

function failure(error: unknown): Response {
  const value = error instanceof ServiceError ? error : new ServiceError('SERVICE_UNAVAILABLE', 503);
  return json({ error: { code: value.code, message: value.code } }, value.status, value.retryAfter);
}

export function createModelGatewayServer(options: {
  publicUrl: string;
  bridgeKey: string;
  adapters: ReadonlyMap<string, ModelGatewayAdapter>;
  bridgeFetch?: typeof fetch;
  shutdownSignal?: AbortSignal;
}) {
  const authorize = createModelAuthorizer(options.bridgeKey, options.bridgeFetch ?? fetch);
  const origin = new URL(options.publicUrl).origin;
  return createAccountHttpServer({
    publicUrl: options.publicUrl,
    shutdownSignal: options.shutdownSignal,
    async beforeHandle(incoming, outgoing) {
      const path = (incoming.url ?? '/').split('?', 1)[0];
      if (routeKind(incoming.method, path)) return false;
      outgoing.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
      outgoing.end('{"error":{"code":"SERVICE_NOT_CONFIGURED","message":"SERVICE_NOT_CONFIGURED"}}', () => incoming.destroy());
      return true;
    },
    async handle(request) {
      const url = new URL(request.url);
      const kind = routeKind(request.method, url.pathname);
      if (kind === 'health') return json({ status: 'ok' });
      if (!kind) return failure(new ServiceError('SERVICE_NOT_CONFIGURED', 404));
      try {
        if (kind === 'inference' && request.headers.has('origin') && request.headers.get('origin') !== origin) {
          throw new ServiceError('ORIGIN_REJECTED', 403);
        }
        const token = readToken(request, kind);
        const current = () => authorize(kind, token, request.signal);
        const { deploymentId, sessionId, bindingId, gateway } = await current();
        const adapter = options.adapters.get(deploymentId);
        if (!adapter) throw new ServiceError('GATEWAY_NOT_CONFIGURED', 503);
        const assertCurrent = async () => {
          const latest = await current();
          if (latest.deploymentId !== deploymentId || latest.sessionId !== sessionId || latest.bindingId !== bindingId ||
              latest.gateway.apiKey !== gateway.apiKey) {
            throw new ServiceError('GATEWAY_BINDING_CHANGED', 409);
          }
        };
        if (kind === 'inference') {
          return await adapter.infer(gateway, request, url.pathname.slice('/gateway'.length), assertCurrent);
        }
        if (url.pathname === '/api/model-access/models') {
          if (url.searchParams.get('schemaVersion') !== '5') throw new ServiceError('UNSUPPORTED_MODEL_SCHEMA');
          const catalog = await adapter.models(gateway, request.signal);
          if (!parseListModelsResponse(catalog).ok) throw new ServiceError('GATEWAY_CONTRACT_CHANGED', 502);
          return json(catalog);
        }
        if (url.pathname === '/api/olume/usage') return json(await adapter.usage(gateway, request.signal));
        if (url.pathname === '/api/olume/balance') {
          if (!adapter.balance) throw new ServiceError('SERVICE_NOT_CONFIGURED', 404);
          return json(await adapter.balance(gateway, request.signal));
        }
        if (!adapter.imageModels) throw new ServiceError('SERVICE_NOT_CONFIGURED', 404);
        const one = url.pathname === '/api/model-access/invocation-guide';
        const modelId = url.searchParams.get('modelId');
        if (one && (!modelId || modelId.length > 256)) throw new ServiceError('INVALID_REQUEST');
        const models = await adapter.imageModels(gateway, request.signal);
        await assertCurrent();
        if (!one) return json({ guides: models.slice(0, 256).map(model => ({ ...gatewayImageGuide(model), modelId: model.id })) });
        const model = models.find(model => gatewayModelBasename(model.id) === modelId);
        if (!model) throw new ServiceError('MEDIA_INVOCATION_GUIDE_NOT_FOUND', 404);
        return json(gatewayImageGuide(model));
      } catch (error) { return failure(error); }
    },
  });
}
