import { AuthApiError, CindyAuthClient, type AuthClientOptions } from '@cindy/auth-client';

/** 桌面登录入口先核对部署配置；不把缺失地址误报为可重试的网络故障。 */
export function createDesktopAuthClient(options: AuthClientOptions): CindyAuthClient {
  const baseUrl = options.baseUrl.trim();
  if (!baseUrl) {
    throw new AuthApiError('UNSUPPORTED_CAPABILITY', 0, 'Account service is not configured.');
  }
  return new CindyAuthClient({ ...options, baseUrl });
}
