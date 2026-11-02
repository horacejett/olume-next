import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { SignJWT, decodeJwt, exportJWK, generateKeyPair, type JWTPayload } from 'jose';
import { createSessions } from '../sessions.ts';
import { createStateStore, emptyState } from '../store.ts';
import { createConnectionTokens, type ConnectionGrant, type ConnectionSigner } from '../connection-tokens.ts';
import { ConnectionTokenProvider } from './upstream-connection/connectionTokenProvider.ts';

// 合成组织只存在内存夹具；不从个人账号推断组织，不读取用户密钥或真实目录。
// 验证发证/验签/当前状态边界，包括签名期间撤权；不把客户端响应形状当作授权证明。
let signer: ConnectionSigner;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256', { modulusLength: 2048 });
  const jwk = { ...await exportJWK(pair.publicKey), kid: 'SYNTHETIC_CONNECTION_KEY', alg: 'RS256', use: 'sig' };
  signer = {
    ready: () => true, readKeys: () => ({ keys: [jwk] }),
    sign: claims => new SignJWT(claims).setProtectedHeader({ alg: 'RS256', kid: jwk.kid, typ: 'JWT' }).sign(pair.privateKey),
  };
});

async function fixture() {
  let clock = Date.UTC(2026, 10, 3);
  const accountId = randomUUID(), orgId = randomUUID(), membershipId = randomUUID();
  const initial = emptyState();
  initial.accounts[accountId] = { status: 'active', statusChangedAt: clock, region: 'cn', loginIdentities: [],
    membership: { id: membershipId, passportId: randomUUID(), kind: 'org', role: 'member',
      displayName: 'SYNTHETIC member', email: null, orgId, orgName: 'SYNTHETIC organization' } };
  const store = createStateStore(initial, () => {});
  const issuer = 'https://account.synthetic.invalid';
  const sessions = createSessions({ store, signingKey: Buffer.alloc(32, 31), issuer, region: 'cn', now: () => clock });
  const pair = await sessions.issue(accountId, 'synthetic-device');
  const authenticated = await sessions.authenticate(pair.accessToken);
  let grant: ConnectionGrant | null = { organizationId: orgId, organizationSlug: 'synthetic-org',
    audience: 'synthetic-org:plugin-a', revision: 'SYNTHETIC_GRANT_1' };
  const authorize = vi.fn(async () => grant);
  const options = { store, sessions, issuer, region: 'cn' as const, signer, authorize, now: () => clock };
  const tokens = createConnectionTokens(options);
  return { tokens, options, store, sessions, pair, accountId, membershipId, orgId, sessionId: authenticated.session.id,
    authorize, setGrant(value: ConnectionGrant | null) { grant = value; }, grant: () => grant,
    advance(seconds: number) { clock += seconds * 1000; } };
}
const audience = 'synthetic-org:plugin-a';

describe('默认关闭的组织Connection JWT候选', () => {
  it('只在当前组织、已批准audience和独立签名器均就绪时签发；响应可供原provider消费', async () => {
    const h = await fixture();
    const result = await h.tokens.issue(h.pair.accessToken, { audience });
    expect(Object.keys(result).sort()).toEqual(['audience', 'expiresIn', 'token']);
    expect(result).toMatchObject({ audience, expiresIn: 300 });
    const claims = decodeJwt(result.token);
    expect(claims.sub).toBe(h.membershipId);
    expect(JSON.stringify(claims)).not.toContain(h.accountId);
    const identity = await h.tokens.verify(result.token, audience);
    expect(identity).toMatchObject({ ownerId: h.accountId, membershipId: h.membershipId,
      organizationId: h.orgId, organizationSlug: 'synthetic-org', audience, sessionId: h.sessionId });
    await expect(h.sessions.authenticate(result.token)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('真实签发结果由固定上游provider缓存和单飞，clearAll后重新申请并受当前撤权约束', async () => {
    const h = await fixture();
    const issue = vi.fn((audience: string) => h.tokens.issue(h.pair.accessToken, { audience }));
    const provider = new ConnectionTokenProvider({ issue });
    const input = { membershipId: h.membershipId, audience };
    const [first, second] = await Promise.all([provider.getToken(input), provider.getToken(input)]);
    expect(first).toBe(second); expect(issue).toHaveBeenCalledTimes(1);
    h.setGrant(null); provider.clearAll();
    await expect(provider.getToken(input)).rejects.toMatchObject({ code: 'CONNECTION_FORBIDDEN' });
    expect(issue).toHaveBeenCalledTimes(2);
  });

  it.each(['signer', 'authorization-source'] as const)('没有%s时保持关闭，不能靠默认值发证', async missing => {
    const h = await fixture();
    const tokens = createConnectionTokens({ ...h.options, ...(missing === 'signer' ? { signer: undefined } : { authorize: undefined }) });
    await expect(tokens.issue(h.pair.accessToken, { audience })).rejects.toMatchObject({ code: 'CONNECTION_AUTHORITY_UNAVAILABLE' });
  });

  it.each(['personal', 'disabled', 'wrong-region', 'revoked-session'] as const)('%s不能取得组织身份', async state => {
    const h = await fixture();
    await h.store.transaction(data => {
      const account = data.accounts[h.accountId]!;
      if (state === 'personal') account.membership.kind = 'personal';
      if (state === 'disabled') account.status = 'disabled';
      if (state === 'wrong-region') account.region = 'global';
      if (state === 'revoked-session') delete data.sessions[h.sessionId];
    });
    await expect(h.tokens.issue(h.pair.accessToken, { audience })).rejects.toBeDefined();
    expect(h.authorize).not.toHaveBeenCalled();
  });

  it.each(['missing', 'other-org', 'other-audience', 'wrong-prefix'] as const)('%s授权拒绝，不从body或grant伪造会员归属', async change => {
    const h = await fixture();
    const grant = h.grant()!;
    h.setGrant(change === 'missing' ? null : { ...grant,
      ...(change === 'other-org' ? { organizationId: randomUUID() } : {}),
      ...(change === 'other-audience' ? { audience: 'synthetic-org:plugin-b' } : {}),
      ...(change === 'wrong-prefix' ? { organizationSlug: 'other-org' } : {}) });
    await expect(h.tokens.issue(h.pair.accessToken, { audience })).rejects.toMatchObject({ code: 'CONNECTION_FORBIDDEN' });
  });

  it('拒绝自报owner、组织及超长或通配audience', async () => {
    const h = await fixture();
    for (const input of [{ audience, ownerId: h.accountId }, { audience, organizationId: h.orgId },
      { audience: 'synthetic-org:*' }, { audience: 'x'.repeat(65) }]) {
      await expect(h.tokens.issue(h.pair.accessToken, input)).rejects.toMatchObject({ code: 'INVALID_PARAMS' });
    }
  });

  it.each(['session', 'account-generation', 'membership', 'role', 'grant-revision', 'grant-removed'] as const)('%s改变后旧JWT立即不能通过在线消费验证', async change => {
    const h = await fixture();
    const result = await h.tokens.issue(h.pair.accessToken, { audience });
    await h.store.transaction(data => {
      if (change === 'session') delete data.sessions[h.sessionId];
      if (change === 'account-generation') data.accounts[h.accountId]!.statusChangedAt++;
      if (change === 'membership') data.accounts[h.accountId]!.membership.id = randomUUID();
      if (change === 'role') data.accounts[h.accountId]!.membership.role = 'admin';
    });
    if (change === 'grant-revision') h.setGrant({ ...h.grant()!, revision: 'SYNTHETIC_GRANT_2' });
    if (change === 'grant-removed') h.setGrant(null);
    await expect(h.tokens.verify(result.token, audience)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
  });

  it('签名期间撤权或取消都不交付JWT', async () => {
    const h = await fixture();
    const controller = new AbortController();
    const tokens = createConnectionTokens({ ...h.options, signer: { ...signer, async sign(claims: JWTPayload) {
      const result = await signer.sign(claims); h.setGrant(null); controller.abort(); return result;
    } } });
    await expect(tokens.issue(h.pair.accessToken, { audience }, controller.signal)).rejects.toMatchObject({ code: 'USER_CANCELLED' });
    const revoked = createConnectionTokens({ ...h.options, signer: { ...signer, async sign(claims: JWTPayload) {
      const result = await signer.sign(claims); h.setGrant(null); return result;
    } } });
    h.setGrant({ organizationId: h.orgId, organizationSlug: 'synthetic-org', audience, revision: 'SYNTHETIC_GRANT_1' });
    await expect(revoked.issue(h.pair.accessToken, { audience })).rejects.toMatchObject({ code: 'CONNECTION_FORBIDDEN' });
  });

  it('错误audience、过期、Access JWT与篡改签名都不能成为Connection授权', async () => {
    const h = await fixture();
    const result = await h.tokens.issue(h.pair.accessToken, { audience });
    await expect(h.tokens.verify(result.token, 'synthetic-org:plugin-b')).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
    await expect(h.tokens.verify(h.pair.accessToken, audience)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
    const pieces = result.token.split('.'); pieces[2] = (pieces[2]![0] === 'A' ? 'B' : 'A') + pieces[2]!.slice(1);
    await expect(h.tokens.verify(pieces.join('.'), audience)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
    h.advance(300);
    await expect(h.tokens.verify(result.token, audience)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
  });

  it('重建服务沿当前持久会话核对；清空会话的恢复不能复活JWT', async () => {
    const h = await fixture();
    const result = await h.tokens.issue(h.pair.accessToken, { audience });
    const recovered = createStateStore(structuredClone(h.store.read()), () => {});
    const recreated = createConnectionTokens({ ...h.options, store: recovered });
    await expect(recreated.verify(result.token, audience)).resolves.toMatchObject({ membershipId: h.membershipId });
    await recovered.transaction(state => { state.sessions = {}; });
    await expect(recreated.verify(result.token, audience)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
  });

  it('临近Access JWT到期时限制派生JWT寿命，不延长父会话授权', async () => {
    const h = await fixture(); h.advance(3590);
    const result = await h.tokens.issue(h.pair.accessToken, { audience });
    expect(result.expiresIn).toBe(10);
    h.advance(10);
    await expect(h.tokens.verify(result.token, audience)).rejects.toMatchObject({ code: 'INVALID_CONNECTION_TOKEN' });
  });

  it('签名期间父会话期限缩短时不交付超出新期限的JWT', async () => {
    const h = await fixture();
    const tokens = createConnectionTokens({ ...h.options, signer: { ...signer, async sign(claims: JWTPayload) {
      const result = await signer.sign(claims);
      await h.store.transaction(state => { state.sessions[h.sessionId]!.expiresAt = h.options.now() + 1000; });
      return result;
    } } });
    await expect(tokens.issue(h.pair.accessToken, { audience })).rejects.toMatchObject({ code: 'CONNECTION_FORBIDDEN' });
  });

  it.each(['bad-signer', 'unavailable-signer', 'unavailable-source', 'wrong-signed-subject'] as const)('%s拒绝交付且不泄漏内部异常', async failure => {
    const h = await fixture();
    const tokens = createConnectionTokens({ ...h.options,
      authorize: async () => { if (failure === 'unavailable-source') throw new Error('SYNTHETIC_SECRET'); return h.grant(); },
      signer: { ...signer, ready: () => { if (failure === 'unavailable-signer') throw new Error('SYNTHETIC_SECRET'); return true; }, sign: async claims => {
        if (failure === 'bad-signer') throw new Error('SYNTHETIC_SECRET');
        return signer.sign({ ...claims, ...(failure === 'wrong-signed-subject' ? { sub: randomUUID() } : {}) });
      } } });
    const rejected = tokens.issue(h.pair.accessToken, { audience });
    await expect(rejected).rejects.toMatchObject({ code: 'CONNECTION_AUTHORITY_UNAVAILABLE' });
    await expect(rejected).rejects.not.toThrow('SYNTHETIC_SECRET');
  });
});
