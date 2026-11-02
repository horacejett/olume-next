import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';
import { createAccountService } from '../src/service.ts';
import { createAccountHttpServer } from '../src/http-server.ts';
import { createSessions } from '../src/sessions.ts';
import { createStateStore, emptyState } from '../src/store.ts';
import { createConnectionTokens, type ConnectionSigner } from '../src/connection-tokens.ts';
import { ConnectionTokenProvider } from '../src/__tests__/upstream-connection/connectionTokenProvider.ts';

// 生产HTTP桥/账户router + 真实HS256会话与RS256派生证；仅随机loopback，无外网/真实身份。
let signer: ConnectionSigner;
beforeAll(async () => {
  const keys = await generateKeyPair('RS256', { modulusLength: 2048 });
  const publicJwk = { ...await exportJWK(keys.publicKey), kid: 'SYNTHETIC_HTTP_KEY', alg: 'RS256', use: 'sig' };
  signer = { ready: () => true, readKeys: () => ({ keys: [publicJwk] }),
    sign: claims => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: publicJwk.kid, typ: 'JWT' }).sign(keys.privateKey) };
});
const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve()); server.closeAllConnections();
  });
});
async function fixture(enabled: boolean) {
  const initial = emptyState(), ownerId = randomUUID(), orgId = randomUUID();
  initial.accounts[ownerId] = { status: 'active', statusChangedAt: 1, region: 'cn', loginIdentities: [],
    membership: { id: randomUUID(), kind: 'org', role: 'member', displayName: 'SYNTHETIC', email: null, orgId, orgName: 'SYNTHETIC' } };
  const store = createStateStore(initial, () => {});
  const publicUrl = 'http://127.0.0.1:8787', signingKey = Buffer.alloc(32, 37), region = 'cn' as const;
  const sessions = createSessions({ store, signingKey, region, issuer: publicUrl });
  const pair = await sessions.issue(ownerId, 'SYNTHETIC_DEVICE');
  const connectionTokens = createConnectionTokens({ store, sessions, issuer: publicUrl, region, signer,
    authorize: async (_identity, audience) => audience === 'synthetic:plugin-a'
      ? { organizationId: orgId, organizationSlug: 'synthetic', audience, revision: 'SYNTHETIC_REVISION' } : null });
  const unavailable = async (): Promise<never> => { throw new Error('禁止访问模型网关'); };
  const service = createAccountService({ store, signingKey, region, publicUrl,
    gateway: { login: unavailable, models: unavailable, usage: unavailable, infer: unavailable },
    ...(enabled ? { connectionTokens } : {}) });
  const server = createAccountHttpServer({ publicUrl, handle: service }); servers.push(server);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const address = server.address(); if (!address || typeof address === 'string') throw Error('未分配端口');
  const url = `http://127.0.0.1:${address.port}/api/auth/connections/token`;
  const request = (body: unknown = { audience: 'synthetic:plugin-a' }, extra: Record<string, string> = {}) => fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${pair.accessToken}`, ...extra }, body: JSON.stringify(body),
  });
  const logout = () => fetch(url.replace('/connections/token', '/logout'), {
    method: 'POST', headers: { Authorization: `Bearer ${pair.accessToken}` },
  });
  return { request, logout, sessions, pair, store, ownerId, connectionTokens };
}

describe('Connection发证净补丁的生产HTTP接线', () => {
  it('默认关闭返回503；不认证的调用仍先拒绝401', async () => {
    const h = await fixture(false);
    expect((await h.request()).status).toBe(503);
    expect((await h.request(undefined, { Authorization: 'Bearer SYNTHETIC_BAD' })).status).toBe(401);
  });
  it('原provider经真实HTTP消费签发结果；退出后派生token失效', async () => {
    const h = await fixture(true);
    const provider = new ConnectionTokenProvider({ issue: async audience => {
      const response = await h.request({ audience });
      expect(response.status).toBe(200); expect(response.headers.get('cache-control')).toBe('no-store');
      return response.json();
    } });
    const token = await provider.getToken({ membershipId: 'synthetic-member-cache-key', audience: 'synthetic:plugin-a' });
    await expect(h.connectionTokens.verify(token, 'synthetic:plugin-a')).resolves.toMatchObject({ ownerId: h.ownerId });
    expect((await h.logout()).status).toBe(200);
    await expect(h.connectionTokens.verify(token, 'synthetic:plugin-a')).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
    expect((await h.request()).status).toBe(401);
  });
  it('组织授权、origin、正文限额与严格字段均由真实router拒绝', async () => {
    const h = await fixture(true);
    expect((await h.request({ audience: 'synthetic:plugin-b' })).status).toBe(403);
    expect((await h.request({ audience: 'synthetic:plugin-a', ownerId: h.ownerId })).status).toBe(400);
    expect((await h.request(undefined, { Origin: 'https://other.synthetic.invalid' })).status).toBe(403);
    expect((await h.request({ audience: 'x'.repeat(4096) })).status).toBe(413);
    await h.store.transaction(state => { state.accounts[h.ownerId]!.membership.kind = 'personal'; });
    // 已签org上下文先失效；换取当前personal会话后仍不能申请组织Connection。
    expect((await h.request()).status).toBe(401);
    h.pair.accessToken = (await h.sessions.issue(h.ownerId, 'SYNTHETIC_DEVICE')).accessToken;
    expect((await h.request()).status).toBe(403);
  });
});
