import { AuthApiError, CindyAuthClient, type AuthClientOptions, type AuthRegion } from '@cindy/auth-client';

/** 账号密码只能发送至与构建区域对应的 OLUME 认证域。 */
export function nativeOlumeAuthOrigin(region: AuthRegion, endpoint: string): string | undefined {
  const origin = region === 'cn' ? 'https://c.olume.cn'
    : region === 'global' ? 'https://c.olume.ai' : undefined;
  return origin && (endpoint === origin || endpoint === origin + '/') ? origin : undefined;
}

/** 桌面登录入口先核对部署配置；不把缺失地址误报为可重试的网络故障。 */
export function createDesktopAuthClient(options: AuthClientOptions): CindyAuthClient {
  const baseUrl = options.baseUrl.trim();
  if (!baseUrl) {
    throw new AuthApiError('UNSUPPORTED_CAPABILITY', 0, 'Account service is not configured.');
  }
  return new CindyAuthClient({ ...options, baseUrl });
}
