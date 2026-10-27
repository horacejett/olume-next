/**
 * OLUME access token 的 sid 只用于主进程写入串行化，不作为认证依据。
 * token 来自 authManager 已接受的登录结果；真正授权仍由账户服务验签。
 * 不按 token 字符串分组：refresh 保留 sid，重新登录签发新 sid。
 */
export function credentialSessionScope(
  token: string | null,
  authBaseUrl: string,
  realm: string,
): string | null {
  if (!token || token.length > 32_768 || !authBaseUrl) return null;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const claims: unknown = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!claims || typeof claims !== 'object') return null;
    const { sid, iss, region, aud } = claims as Record<string, unknown>;
    if (typeof sid !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(sid))
      return null;
    if (iss !== new URL(authBaseUrl).origin || region !== realm || aud !== 'olume-desktop')
      return null;
    return JSON.stringify([iss, region, sid]);
  } catch {
    return null;
  }
}
