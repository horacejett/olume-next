import { once } from 'node:events';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServiceError } from '../apps/account-service/src/contracts.ts';
import type { GatewayModel } from '../apps/account-service/src/gateway-model-catalog.ts';
import { createNewApiAdapter } from '../apps/account-service/src/new-api.ts';
import type { ModelAuthorizationRequest } from '../apps/account-service/src/service.ts';
import { startModelAuthBridge } from './model-auth-bridge.ts';
import { readModelGatewayConfig } from './model-gateway-config.ts';
import { createModelGatewayServer, modelAuthBridgeUrl } from './model-gateway.ts';

const bridgeKey = Buffer.alloc(32, 4).toString('base64url');
const gateway = { id: 23, username: 'synthetic', displayName: '合成账户', cookie: 'session=synthetic', apiKey: 'sk-synthetic' };
const grant = {
  deploymentId: 'cn-test',
  sessionId: 'old-session-identity',
  bindingId: 'f4884486-15fb-4917-a335-1e94ce846d5f',
  gateway,
};
const imageModel = 'cn/gemini-3.1-flash-image-preview';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).reverse()) await close();
});

function originOf(server: Server) {
  return 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
}

async function listen(server: Server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  cleanup.push(async () => {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  });
  return originOf(server);
}

async function setup(options: {
  bridgeFetch?: typeof fetch;
  authorize?: (request: ModelAuthorizationRequest) => typeof grant | Promise<typeof grant>;
  upstream?: typeof fetch;
} = {}) {
  const grants: ModelAuthorizationRequest[] = [];
  let bridgeFetch = options.bridgeFetch;
  if (!bridgeFetch) {
    const bridge = await startModelAuthBridge({
      key: bridgeKey,
      port: 0,
      async authorize(input) {
        grants.push(input);
        if (options.authorize) return options.authorize(input);
        if (input.token === 'unbound') throw new ServiceError('GATEWAY_BINDING_REQUIRED', 409);
        if (input.token === 'disabled') throw new ServiceError('GATEWAY_NOT_CONFIGURED', 503);
        if (input.token !== input.kind + '-token') throw new ServiceError('UNAUTHORIZED', 401);
        return grant;
      },
    });
    cleanup.push(bridge.close);
    bridgeFetch = async (url, init) => {
      expect(String(url)).toBe(modelAuthBridgeUrl);
      expect(init?.redirect).toBe('error');
      return fetch(originOf(bridge.server) + new URL(String(url)).pathname, init);
    };
  }
  const upstream = vi.fn<typeof fetch>(options.upstream ?? (async () => new Response(null, { status: 500 })));
  const adapter = createNewApiAdapter({
    baseUrl: 'http://127.0.0.1:4000',
    region: 'cn',
    tokenNamespace: 'olume-test',
    liveModels: true,
    fetch: upstream,
  });
  const server = createModelGatewayServer({
    publicUrl: 'https://c.olume.cn',
    bridgeKey,
    adapters: new Map([['cn-test', adapter]]),
    bridgeFetch,
  });
  const publicUrl = await listen(server);
  return { grants, upstream, request: (path: string, init?: RequestInit) => fetch(publicUrl + path, init) };
}

const accountHeaders = { Authorization: 'Bearer account-token' };
const inferHeaders = { 'x-api-key': 'inference-token', Cookie: 'untrusted-client-cookie', 'Content-Type': 'application/json' };
const infer = (fields: object = {}): RequestInit => ({ method: 'POST', headers: inferHeaders, body: JSON.stringify(fields) });
const ok = (data: unknown) => Response.json({ success: true, data });

async function expectError(response: Response, status: number, code: string) {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: { code, message: code } });
}

describe('独立模型 worker HTTP 合同', () => {
  it('只放行现有精确路由并隔离账户端点、凭据及未知方法', async () => {
    const app = await setup();
    for (const [path, init] of [
      ['/api/auth/account/native/authorize', infer()],
      ['/api/olume/gateway-binding', { headers: accountHeaders }],
      ['/api/model-access/credentials', { headers: accountHeaders }],
      ['/gateway/v1/chat/completions', { headers: accountHeaders }],
      ['/gateway/v1beta/models/foo:generateContent', infer()],
      ['/gateway/v1/models', infer()],
      ['/gateway/v1/chat/completions/', infer()],
      ['/api/model-access/%6dodels', { headers: accountHeaders }],
      ['/internal/model-authorize', infer()],
    ] as const) {
      await expectError(await app.request(path, init), 404, 'SERVICE_NOT_CONFIGURED');
    }
    expect(await (await app.request('/healthz')).json()).toEqual({ status: 'ok' });
    await expectError(await app.request('/api/olume/usage', { headers: { 'x-api-key': 'inference-token' } }), 401, 'UNAUTHORIZED');
    await expectError(await app.request('/gateway/v1/responses', {
      ...infer(), headers: { ...inferHeaders, Authorization: 'Basic other' },
    }), 401, 'UNAUTHORIZED');
    await expectError(await app.request('/gateway/v1/responses', {
      ...infer(), headers: { ...inferHeaders, Origin: 'https://other.invalid' },
    }), 403, 'ORIGIN_REJECTED');
    expect(app.grants).toEqual([]);
    expect(app.upstream).not.toHaveBeenCalled();
  });

  it('已授权账户刷新 V5 时取得各线路的真实预算，不向聊天清单混入向量模型', async () => {
    const expected = [
      ['deepseek-v4-flash', 1_048_576, 393_216],
      ['deepseek-v4-pro', 1_048_576, 393_216],
      ['deepseek-v4-flash-vision-exp', 1_048_576, 393_216],
      ['qwen3.7-plus', 1_000_000, 131_072],
      ['qwen3.8-max', 1_000_000, 131_072],
      ['qwen3-vl-plus', 262_144, 32_768],
      ['glm-5.2', 1_048_576, 131_072],
      ['kimi-k2.6', 262_144, 16_384],
      ['gpt-6.3-astra', 1_050_000, 128_000],
      ['gpt-6.2-astra', 1_050_000, 128_000],
      ['gpt-6.2-sol', 1_050_000, 128_000],
      ['gpt-6.1-terra', 1_050_000, 128_000],
      ['gpt-5.6-sol', 1_050_000, 128_000],
      ['gpt-5.6-terra', 1_050_000, 128_000],
      ['gpt-5.6-luna', 1_050_000, 128_000],
      ['gpt-5.5', 1_050_000, 128_000],
      ['claude-fable-5', 1_000_000, 128_000],
      ['claude-sonnet-5', 1_000_000, 128_000],
      ['claude-opus-4-8', 1_000_000, 128_000],
      ['gemini-3.6-flash', 1_048_576, 65_536],
      ['gemini-3.7-flash', 1_048_576, 65_536],
    ] as const;
    const app = await setup({ upstream: async () => Response.json({
      data: [...expected.map(([id]) => id), 'text-embedding-v4'].map(id => ({
        id, supported_endpoint_types: ['openai'],
      })),
    }) });
    const response = await app.request('/api/model-access/models?schemaVersion=5', { headers: accountHeaders });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      schemaVersion: 5,
      models: expected.map(([id, contextWindow, maxOutputTokens]) => ({
        id, agents: ['pi'], contextWindow, maxOutputTokens,
      })),
    });
  });

  it('Astra 仅在当前账户获准且协议兼容时出现在官方 Pi，撤权后刷新移除', async () => {
    const id = 'gpt-6.3-astra';
    let data: GatewayModel[] = [];
    const app = await setup({ upstream: async (url) => {
      expect(new URL(String(url)).pathname).toBe('/v1/models');
      return Response.json({ data });
    } });
    const read = async () => {
      const response = await app.request('/api/model-access/models?schemaVersion=5', { headers: accountHeaders });
      expect(response.status).toBe(200);
      return response.json();
    };
    await expect(read()).resolves.toMatchObject({ models: [] });
    data = [{ id, supported_endpoint_types: ['anthropic'] }];
    await expect(read()).resolves.toMatchObject({ models: [] });
    data = [{ id, supported_endpoint_types: ['openai'], context_length: 65536, max_output_tokens: 8192 }];
    await expect(read()).resolves.toMatchObject({ models: [{
      id, name: 'GPT-6.3 Astra', agents: ['pi'], contextWindow: 65536, maxOutputTokens: 8192,
      perAgent: { pi: { wireProtocol: 'openai-completions' } },
    }] });
    data = [];
    await expect(read()).resolves.toMatchObject({ models: [] });
  });

  it('区分登录失效、缺绑定和未配置，原样保留目录、调用说明和余额合同', async () => {
    const app = await setup({ upstream: async (url, init) => {
      const path = new URL(String(url)).pathname;
      const headers = new Headers(init?.headers);
      if (path === '/v1/models') {
        expect(headers.get('Authorization')).toBe('Bearer ' + gateway.apiKey);
        expect(headers.get('Cookie')).toBeNull();
        return Response.json({ data: [{ id: imageModel, supported_endpoint_types: ['gemini'] }] });
      }
      if (path === '/api/user/self') {
        expect(headers.get('Cookie')).toBe(gateway.cookie);
        expect(headers.get('New-Api-User')).toBe(String(gateway.id));
        return ok({ id: gateway.id, quota: 1_250_000, used_quota: 400, request_count: 2 });
      }
      expect(path).toBe('/api/status');
      expect(headers.get('Cookie')).toBeNull();
      return ok({ quota_display_type: 'CNY', quota_per_unit: 500_000, usd_exchange_rate: 7 });
    } });
    for (const [token, status, code] of [
      ['expired', 401, 'UNAUTHORIZED'],
      ['unbound', 409, 'GATEWAY_BINDING_REQUIRED'],
      ['disabled', 503, 'GATEWAY_NOT_CONFIGURED'],
    ] as const) {
      await expectError(await app.request('/api/olume/balance', { headers: { Authorization: 'Bearer ' + token } }), status, code);
    }
    expect(app.upstream).not.toHaveBeenCalled();
    const reads = { headers: accountHeaders };
    await expectError(await app.request('/api/model-access/models?schemaVersion=6', reads), 400, 'UNSUPPORTED_MODEL_SCHEMA');
    expect(await (await app.request('/api/model-access/models?schemaVersion=5', reads)).json())
      .toMatchObject({ schemaVersion: 5, models: [{ id: imageModel, mode: 'image_generation' }] });
    const single = await (await app.request('/api/model-access/invocation-guide?modelId=gemini-3.1-flash-image-preview', reads)).json();
    expect(single.guide.guideId).toBe('openai-images-v1');
    expect(await (await app.request('/api/model-access/invocation-guides', reads)).json()).toEqual({ guides: [{ ...single, modelId: imageModel }] });
    await expectError(await app.request('/api/model-access/invocation-guide?modelId=unknown', reads), 404, 'MEDIA_INVOCATION_GUIDE_NOT_FOUND');
    expect(await (await app.request('/api/olume/balance', reads)).json()).toEqual({ available: 17.5, unit: 'CNY' });
    expect(await (await app.request('/api/olume/usage', reads)).json()).toEqual({ remainingUnits: 1_250_000, usedUnits: 400, requestCount: 2 });
    expect(app.grants.every(({ kind }) => kind === 'account')).toBe(true);
  });

  it('复用四种通用推理路径，保持聊天 SSE，并在客户端断开后取消上游', async () => {
    const chunks = 'data: {"text":"synthetic"}\n\n';
    let cancelled: () => void = () => undefined;
    const ended = new Promise<void>(resolve => { cancelled = resolve; });
    // 真实 loopback 上游让取消测试经过 fetch 的 socket 和响应桥，而非直接取消合成 ReadableStream。
    const provider = await listen(createServer((request, response) => {
      expect(request.headers.authorization).toBe('Bearer ' + gateway.apiKey);
      expect(request.headers.cookie).toBeUndefined();
      response.setHeader('Set-Cookie', 'untrusted-upstream');
      if (request.url === '/v1/chat/completions') {
        response.setHeader('Content-Type', 'text/event-stream');
        response.write(chunks);
        response.once('close', () => cancelled());
      } else {
        response.setHeader('Content-Type', 'application/json');
        response.end(JSON.stringify({ pathname: request.url }));
      }
    }));
    const app = await setup({ upstream: async (url, init) => fetch(provider + new URL(String(url)).pathname, init) });
    for (const path of ['/v1/responses', '/v1/messages', '/v1/embeddings']) {
      const reply = await app.request('/gateway' + path, infer());
      expect(reply.status).toBe(200);
      expect(reply.headers.get('Set-Cookie')).toBeNull();
      expect(await reply.json()).toEqual({ pathname: path });
    }
    const abort = new AbortController();
    const reply = await app.request('/gateway/v1/chat/completions', { ...infer({ stream: true }), signal: abort.signal });
    expect(reply.headers.get('Content-Type')).toBe('text/event-stream');
    const reader = reply.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe(chunks);
    abort.abort();
    await ended;
    expect(app.grants).toEqual(Array.from({ length: 4 }, () => ({ kind: 'inference', token: 'inference-token' })));
  });

  it('模型目录等待完成后重新验证原会话和绑定，拒绝撤权或换绑定再提交', async () => {
    type AuthorizationState = 'original' | 'revoked' | 'changed';
    let authorization: AuthorizationState = 'original';
    let change: AuthorizationState = 'original';
    let submissions = 0;
    const native = '/v1beta/models/' + imageModel + ':generateContent';
    const app = await setup({
      authorize() {
        if (authorization === 'revoked') throw new ServiceError('UNAUTHORIZED', 401);
        if (authorization === 'changed') return { ...grant, bindingId: 'bb53b6e6-f5f5-46e9-8b4b-cbe765c4d207' };
        return grant;
      },
      upstream: async (url, init) => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/models') {
          authorization = change;
          return Response.json({ data: [{ id: imageModel, supported_endpoint_types: ['gemini'] }] });
        }
        expect(path).toBe(native);
        expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + gateway.apiKey);
        submissions += 1;
        return Response.json({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/jpeg', data: '/9j/4AAQSkZJRg==' } }] } }] });
      },
    });
    const create = () => app.request('/gateway/v1/images/generations', infer({ model: imageModel, prompt: '合成测试' }));
    change = 'revoked';
    await expectError(await create(), 401, 'UNAUTHORIZED');
    authorization = 'original';
    change = 'changed';
    await expectError(await create(), 409, 'GATEWAY_BINDING_CHANGED');
    expect(submissions).toBe(0);
    authorization = 'original';
    change = 'original';
    expect(await (await create()).json()).toEqual({ data: [{ b64_json: '/9j/4AAQSkZJRg==' }] });
    const form = new FormData();
    form.set('model', imageModel);
    form.set('prompt', '编辑');
    form.set('image[]', new Blob([Buffer.from('iVBORw0KGgo=', 'base64')], { type: 'image/png' }), 'reference.png');
    const edited = await app.request('/gateway/v1/images/edits', { method: 'POST', headers: { Authorization: 'Bearer inference-token' }, body: form });
    expect(await edited.json()).toEqual({ data: [{ b64_json: '/9j/4AAQSkZJRg==' }] });
    expect(submissions).toBe(2);
  });

  it('拒绝篡改字段、未知部署、过大和超时授权回包', async () => {
    const cancelled = vi.fn();
    const stream = (bytes: number) => new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new Uint8Array(bytes)); },
      cancel: cancelled,
    }), { headers: { 'Content-Type': 'application/json' } });
    const replies = [
      Response.json({ ...grant, origin: 'https://untrusted.invalid' }),
      Response.json({ ...grant, gateway: { ...gateway, extra: 'untrusted' } }),
      Response.json({ ...grant, deploymentId: 'unknown' }),
      Response.json({ error: { code: 'BRIDGE_UNAUTHORIZED' } }, { status: 401 }),
      new Response('oversized', { headers: { 'Content-Type': 'application/json', 'Content-Length': '100000' } }),
      stream(65_537),
      stream(3),
    ];
    const app = await setup({ bridgeFetch: async () => replies.shift()! });
    for (let index = 0; index < 7; index += 1) {
      await expectError(await app.request('/api/olume/usage', { headers: accountHeaders }), 503,
        index === 2 ? 'GATEWAY_NOT_CONFIGURED' : 'GATEWAY_UNAVAILABLE');
    }
    expect(cancelled).toHaveBeenCalledTimes(2);
    expect(app.upstream).not.toHaveBeenCalled();
  });
});

it('独立配置只接受 OLUME 公开地址和固定的国内国际模型上游', () => {
  const dir = mkdtempSync(join(tmpdir(), 'olume-model-config-'));
  const keyFile = join(dir, 'bridge.key');
  writeFileSync(keyFile, bridgeKey + '\n', { mode: 0o600 });
  const env = {
    OLUME_MODEL_GATEWAY_PUBLIC_URL: 'https://c.olume.cn/',
    OLUME_MODEL_GATEWAY_CN_DEPLOYMENT_ID: 'cn-test',
    OLUME_MODEL_AUTH_BRIDGE_KEY_FILE: keyFile,
    OLUME_SIGNING_SECRET: 'unused',
    OLUME_GATEWAY_URL: 'https://untrusted.invalid',
  };
  try {
    expect(readModelGatewayConfig(env)).toEqual({
      publicUrl: 'https://c.olume.cn', bridgeKey, listenPort: 8790,
      deployments: [{ id: 'cn-test', region: 'cn', origin: 'https://api.olume.cn' }],
    });
    expect(readModelGatewayConfig({ ...env, OLUME_MODEL_GATEWAY_SLOT: 'primary' }).listenPort).toBe(8790);
    expect(readModelGatewayConfig({ ...env, OLUME_MODEL_GATEWAY_SLOT: 'standby' }).listenPort).toBe(8795);
    for (const slot of ['', '8795', '0.0.0.0:8795', 'standby ']) {
      expect(() => readModelGatewayConfig({ ...env, OLUME_MODEL_GATEWAY_SLOT: slot })).toThrow();
    }
    expect(readModelGatewayConfig({ ...env, OLUME_MODEL_GATEWAY_ENABLE_INTERNATIONAL: '1' }).deployments).toEqual([
      { id: 'cn-test', region: 'cn', origin: 'https://api.olume.cn' },
      { id: 'olume-international', region: 'global', origin: 'https://api.olume.ai' },
    ]);
    for (const publicUrl of ['http://c.olume.cn', 'https://c.olume.cn/trailing', 'https://c.olume.cn?x=1', 'https://c.olume.cn.fake']) {
      expect(() => readModelGatewayConfig({ ...env, OLUME_MODEL_GATEWAY_PUBLIC_URL: publicUrl })).toThrow();
    }
    expect(() => readModelGatewayConfig({ ...env, OLUME_MODEL_GATEWAY_CN_DEPLOYMENT_ID: 'olume-international' })).toThrow();
    expect(() => readModelGatewayConfig({ ...env, OLUME_MODEL_AUTH_BRIDGE_KEY_FILE: 'relative-to-workspace' })).toThrow();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
