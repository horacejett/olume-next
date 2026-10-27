import { describe, expect, it } from 'vitest';
import { credentialSessionScope } from '../credentialSessionScope';

const issuer = 'https://account.test.invalid';
const sid = 'a8d09909-f248-4b89-ab77-f6ff1d7bf072';
const claims = { iss: issuer, sid, region: 'cn', aud: 'olume-desktop', exp: 1 };
const token = (payload: unknown) =>
  `synthetic.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.synthetic`;

describe('已接受登录 token 的稳定会话范围（仅用于排序，不提供认证）', () => {
  it('refresh 的过期时间变化不改变范围，真实新 sid 或服务改变会分开', () => {
    const scope = credentialSessionScope(token(claims), issuer, 'cn');
    expect(scope).toBe(JSON.stringify([issuer, 'cn', sid]));
    expect(credentialSessionScope(token({ ...claims, exp: 2 }), issuer, 'cn')).toBe(scope);
    expect(
      credentialSessionScope(
        token({ ...claims, sid: 'b8d09909-f248-4b89-ab77-f6ff1d7bf072' }),
        issuer,
        'cn',
      ),
    ).not.toBe(scope);
    const other = 'https://another.test.invalid';
    expect(credentialSessionScope(token({ ...claims, iss: other }), other, 'cn')).not.toBe(scope);
  });
  it.each([
    null,
    '',
    'opaque-token',
    'a.invalid.c',
    token(null),
    token({ ...claims, sid: undefined }),
    token({ ...claims, sid: 'invalid' }),
    token({ ...claims, region: 'global' }),
    token({ ...claims, aud: 'other' }),
    token({ ...claims, iss: 'https://other.test.invalid' }),
    'x'.repeat(32_769),
  ])('不完整或不匹配的声明返回未知范围，不能据此放行旧写入（样本 %#）', (value) => {
    expect(credentialSessionScope(value, issuer, 'cn')).toBeNull();
  });
});
